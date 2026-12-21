// WhatsApp-Assistent für den Inhaber: Daniel schreibt der KoDi-Nummer, die KI erledigt Aufgaben im Cockpit.
// GET  = Webhook-Prüfung durch Meta (hub.verify_token = app_config wa_verify_token).
// POST = Nachrichten von Meta, geprüft per X-Hub-Signature-256 (Secret WHATSAPP_APP_SECRET).
// POST ?token=<webhook_token>&notify=reply_reminder = Erinnerung an Daniel senden (aus reply-reminder).
// GET  ?token=<webhook_token>&setup=1 = Messaging-Konto für Webhooks der App abonnieren; &create_template=1 = Vorlage einreichen.
// Befehle werden nur von den Inhabern in app_config wa_owners (JSON [{name,phone}], sonst wa_owner_phone) angenommen. Was einer erledigt, erfährt der andere per WhatsApp. Vor jedem Versand an Gäste fragt der Assistent nach.
import { smoobu } from "./smoobu.ts";
import { admin, config, notify, claudeJson } from "./lib.ts";

const G = "https://graph.facebook.com/v25.0";
const enc = new TextEncoder();
const short = (n?: string) => String(n ?? "").split("/").pop()!.trim();
const de = (d?: string) => String(d ?? "").slice(5, 10).split("-").reverse().join(".") + ".";
const YES = /^\s*(ok(ay)?|ja|jo|jep|passt|senden|schick( es| so)?( ab)?|mach( das)?|go|👍|✅)\W*$/i;
const NO = /^\s*(nein|nee|stop|stopp|abbrechen|lass( es)?|❌)\W*$/i;

// Wohnungen (Smoobu-IDs) und Kanäle für eigene Buchungen / Sperren
const APTS: Record<string, string> = { "3173892": "la forêt No 1 (Jürgenohl)", "3173942": "le soleil No 2 (Marktstraße)", "3173937": "la barrèt No 3 (Schilderstraße)" };
const CH_DIRECT = 6118767, CH_BLOCKED = 6118757;
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const berlinToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

// Belegte Zeiträume in der Wohnung, die sich mit dem Wunschzeitraum überschneiden
async function overlaps(apt: number, arr: string, dep: string) {
  const r = await smoobu("GET", "/api/reservations", { apartmentId: String(apt), from: new Date(Date.parse(arr) - 60 * 864e5).toISOString().slice(0, 10), to: dep, excludeBlocked: "false", pageSize: "100" });
  return (r?.bookings ?? []).filter((b: any) => b.arrival < dep && b.departure > arr && b.type !== "cancellation");
}

// Freie Nächte je Wohnung im Zeitraum (from bis to, beide einschließlich) als Bereiche "a:b" bzw. Einzeltage
async function freeNights(apt: number, from: string, to: string) {
  const busy = await overlaps(apt, from, addDays(to, 1));
  const out: string[] = []; let start = "", prev = "", count = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const free = !busy.some((b: any) => b.arrival <= d && b.departure > d);
    if (free) { count++; if (!start) start = d; prev = d; }
    if ((!free || d === to) && start) { out.push(start === prev ? start : `${start}:${prev}`); start = ""; }
  }
  return { ranges: out, count };
}
const rangeDe = (r: string) => r.includes(":") ? `${de(r.split(":")[0])}–${de(r.split(":")[1])}` : de(r);

// Überblick über das Portal für Fragen (Belegung, Freiräume, Reinigungsplan, Hinweise)
const STREET: Record<string, string> = { "3173892": "Jürgenohl (la forêt)", "3173942": "Marktstraße (le soleil)", "3173937": "Schilderstraße (la barrèt)" };
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
async function snapshot() {
  const today = berlinToday(), from = addDays(today, -400), end = addDays(today, 365);
  const all: any[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await smoobu("GET", "/api/reservations", { departureFrom: from, arrivalTo: end, pageSize: "100", page: String(page) });
    all.push(...(r?.bookings ?? []));
    if (page >= Number(r?.page_count ?? 1)) break;
  }
  const bookings = all.filter((b) => b.type !== "cancellation").sort((a, b) => a.arrival.localeCompare(b.arrival));
  const real = bookings.filter((b) => !b["is-blocked-booking"]);
  const [{ data: asg }, { data: cl }, { data: notes }, { data: cfgRows }, { data: ars }, { data: tpls }, { data: extras }] = await Promise.all([
    admin.from("cleaning_assignments").select("booking_id,cleaner_id,start_time").in("booking_id", bookings.filter((b) => b.departure >= addDays(today, -30)).map((b) => b.id)),
    admin.from("cleaners").select("id,name,phone,active"),
    admin.from("booking_notes").select("booking_id,note").gte("departure", addDays(today, -30)),
    admin.from("app_config").select("key,value").in("key", ["smoobu_monthly", "cleaning_cost"]),
    admin.from("auto_replies").select("name,active,bodies"),
    admin.from("msg_templates").select("name,trigger,day_offset,send_hour,active"),
    admin.from("cleaning_extras").select("cleaning_date,amount,reason,apartment,created_by").gte("cleaning_date", from),
  ]);
  const cv = (k: string) => Number((cfgRows ?? []).find((r) => r.key === k)?.value ?? 0) || 0;
  const cname = new Map((cl ?? []).map((c) => [c.id, c.name]));
  const asgBy = new Map((asg ?? []).map((a) => [Number(a.booking_id), a]));
  const noteBy = new Map((notes ?? []).map((n) => [Number(n.booking_id), n.note]));
  const n = (a: string, d: string) => Math.round((Date.parse(d) - Date.parse(a)) / 864e5);
  // Detail-Belegung: 30 Tage zurück bis 180 Tage voraus
  const belegung = bookings.filter((b) => b.departure >= addDays(today, -30) && b.arrival <= addDays(today, 180)).map((b) => ({
    id: b.id, wohnung: STREET[String(b.apartment?.id)] ?? b.apartment?.name, an: b.arrival, ab: b.departure, naechte: n(b.arrival, b.departure),
    ...(b["is-blocked-booking"] ? { gesperrt: true } : { gast: b["guest-name"], erw: b.adults ?? 0, kinder: b.children ?? 0, kanal: b.channel?.name, preis: b.price ?? null, provision: b["commission-included"] ?? null, bezahlt: b["prepayment-paid"] ?? null, gebucht_am: String(b["created-at"] ?? "").slice(0, 10), checkin: b["check-in"] || "16:00", checkout: b["check-out"] || "10:00", tel: b.phone || null, email: b.email || null }),
    ...(noteBy.get(Number(b.id)) ? { hinweis: noteBy.get(Number(b.id)) } : {}),
    ...(asgBy.get(Number(b.id)) ? { reinigung: `${cname.get(asgBy.get(Number(b.id))!.cleaner_id) ?? "?"} ${asgBy.get(Number(b.id))!.start_time ?? ""}`.trim() } : {}),
  }));
  // Ältere Buchungen kompakt
  const frueher = real.filter((b) => b.departure < addDays(today, -30)).map((b) => `${b.arrival}/${b.departure} ${STREET[String(b.apartment?.id)]?.split(" ")[0]} ${b["guest-name"] ?? ""} ${b.channel?.name ?? ""} ${b.price ?? ""}€`);
  // Monatszahlen (Umsatz nach Abreisemonat wie im Cockpit, Auslastung nach Nächten im Monat)
  const months: Record<string, any> = {};
  const mk = (m: string) => (months[m] ??= { buchungen: 0, umsatz: 0, provision: 0, reinigungen: 0, naechte: { } as Record<string, number>, kanaele: {} as Record<string, number> });
  for (const b of real) {
    const m = mk(b.departure.slice(0, 7));
    m.buchungen++; m.umsatz += Number(b.price) || 0; m.provision += Number(b["commission-included"]) || 0; m.reinigungen++;
    const ch = b.channel?.name ?? "?"; m.kanaele[ch] = (m.kanaele[ch] ?? 0) + 1;
    for (let d = b.arrival; d < b.departure; d = addDays(d, 1)) { const x = mk(d.slice(0, 7)); const s = STREET[String(b.apartment?.id)]?.split(" ")[0] ?? "?"; x.naechte[s] = (x.naechte[s] ?? 0) + 1; }
  }
  const exBy: Record<string, number> = {};
  for (const e of extras ?? []) exBy[String(e.cleaning_date).slice(0, 7)] = (exBy[String(e.cleaning_date).slice(0, 7)] ?? 0) + Number(e.amount);
  const monatszahlen = Object.keys(months).sort().map((k) => {
    const m = months[k], ex = exBy[k] ?? 0, days = new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0).getDate(), tot = Object.values(m.naechte as Record<string, number>).reduce((a, b) => a + b, 0);
    const netto = m.umsatz - m.provision, ergebnis = netto - m.reinigungen * cv("cleaning_cost") - ex - cv("smoobu_monthly");
    return { monat: k, buchungen_abreise: m.buchungen, umsatz: Math.round(m.umsatz), provision: Math.round(m.provision), nach_provision: Math.round(netto), reinigungskosten: m.reinigungen * cv("cleaning_cost"), reinigung_mehraufwand: Math.round(ex * 100) / 100, smoobu: cv("smoobu_monthly"), ergebnis: Math.round(ergebnis), naechte_belegt: m.naechte, auslastung_prozent: Math.round((tot / (days * 3)) * 100), kanaele: m.kanaele };
  });
  // Freie Zeiträume je Wohnung bis 365 Tage voraus
  const frei: Record<string, string[]> = {};
  for (const id of Object.keys(STREET)) {
    const occ = bookings.filter((b) => String(b.apartment?.id) === id && b.departure > today).map((b) => [b.arrival, b.departure]).sort();
    let cur = today; const gaps: string[] = [];
    for (const [a, d] of occ) { if (a > cur) gaps.push(`${cur} bis ${a} (${n(cur, a)} N.)`); if (d > cur) cur = d; }
    if (cur < end) gaps.push(`ab ${cur} frei (bis mind. ${end})`);
    frei[STREET[id]] = gaps;
  }
  // Reinigungsplan: jede Abreise der nächsten 30 Tage
  const reinigung = real.filter((b) => b.departure >= today && b.departure <= addDays(today, 30)).map((b) => {
    const a = asgBy.get(Number(b.id));
    const next = real.find((x) => x.apartment?.id === b.apartment?.id && x.arrival >= b.departure);
    return { booking_id: b.id, tag: b.departure, wohnung: STREET[String(b.apartment?.id)], abreise_gast: b["guest-name"], putzkraft: a ? cname.get(a.cleaner_id) ?? "?" : "offen (niemand eingeteilt)", uhrzeit: a?.start_time ?? null,
      naechste_anreise: next ? `${next.arrival} ${next["guest-name"] ?? ""} (${(next.adults ?? 0) + (next.children ?? 0)} Pers.)` : "keine in Sicht" };
  });
  const infotexte = (ars ?? []).map((r) => ({ thema: r.name, aktiv: r.active, texte: Object.fromEntries(Object.entries(r.bodies ?? {}).map(([k, v]) => [STREET[k] ?? k, String(v).slice(0, 600)])) }));
  const vorlagen = (tpls ?? []).map((t) => `${t.name}: ${t.trigger}${t.day_offset ? ` ${t.day_offset > 0 ? "+" : ""}${t.day_offset} Tage` : ""}${t.send_hour != null ? ` ${t.send_hour} Uhr` : ""}${t.active ? "" : " (inaktiv)"}`);
  return {
    heute: today,
    fakten: { wohnungen: "3 Ferienwohnungen 'Wohlfühl Oase' in Goslar: Jürgenohl = la forêt No 1, Marktstraße = le soleil No 2, Schilderstraße = la barrèt No 3", checkin: "ab 16:00", checkout: "bis 10:00", reinigung_kosten_pro_abreise: cv("cleaning_cost"), smoobu_kosten_monat: cv("smoobu_monthly"), putzfirma: "Bestfriends Goslar", parken: "Schilderstraße 10 €/Nacht (100 € bei verlorenem Parkticket), Jürgenohl privater Parkplatz 5 €/Nacht, Marktstraße Karte/Route; Zahlung PayPal kodi.living24@gmail.com oder bar", portal: "https://kodi-ferienwohnungen.github.io/cockpit/" },
    team: (cl ?? []).filter((c) => c.active).map((c) => ({ id: c.id, name: c.name, tel: c.phone })),
    belegung, frueher, monatszahlen, frei, reinigung, infotexte, automatische_nachrichten: vorlagen,
    reinigung_mehraufwand: (extras ?? []).map((e) => `${e.cleaning_date} ${e.apartment ?? ""}: ${e.amount} € (${e.reason}, von ${e.created_by ?? "?"})`),
  };
}

// Berechtigte Personen (Inhaber / Geschäftspartner)
type Owner = { name: string; phone: string };
function owners(c: Record<string, string>): Owner[] {
  try { const l = JSON.parse(c.wa_owners ?? "[]"); if (Array.isArray(l) && l.length) return l.filter((o) => o?.phone).map((o) => ({ name: String(o.name ?? ""), phone: String(o.phone).replace(/\D/g, "") })); } catch { /* ignore */ }
  return c.wa_owner_phone ? [{ name: "Daniel", phone: c.wa_owner_phone }] : [];
}
const TEAM_TPL = { name: "team_info", text: "Hallo {{1}}, kurze Info aus dem KoDi Cockpit: {{2}} Viele Grüße, dein KoDi Assistent", example: ["Daniel", "Serkan hat der Familie Meier geantwortet, dass ein später Check-out bis 12 Uhr klappt."] };

// Info an einen Inhaber (frei, wenn er in den letzten 23 h geschrieben hat, sonst per Vorlage team_info)
async function infoTo(o: Owner, text: string) {
  const c = await config();
  const { data: last } = await admin.from("wa_bot_log").select("created_at").eq("phone", o.phone).eq("direction", "in").order("id", { ascending: false }).limit(1).maybeSingle();
  if (last && Date.now() - Date.parse(last.created_at) < 23 * 3600e3) { await sendText(o.phone, `ℹ️ ${text}`); return { to: o.phone, free: true }; }
  const r = await graph(`${c.wa_phone_id}/messages`, { messaging_product: "whatsapp", to: o.phone, type: "template", template: { name: TEAM_TPL.name, language: { code: "de" },
    components: [{ type: "body", parameters: [o.name || "du", text.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, " ").slice(0, 900)].map((t) => ({ type: "text", text: t })) }] } });
  if (r.status >= 300) console.error("team info", JSON.stringify(r.body).slice(0, 300));
  return { to: o.phone, status: r.status };
}

// Anderen Inhabern Bescheid geben, was einer erledigt hat
async function teamInfo(actor: Owner, text: string) {
  const c = await config();
  await admin.from("wa_bot_log").insert({ phone: actor.phone, direction: "action", body: `${actor.name}: ${text}`.slice(0, 2000) });
  for (const o of owners(c).filter((x) => x.phone !== actor.phone)) await infoTo(o, `${actor.name}: ${text}`);
}

const TPL = {
  name: "antwort_erinnerung",
  text: "Hallo {{1}}, {{2}} ({{3}}) wartet seit über {{4}} Stunden auf eine Antwort: \"{{5}}\" Schreib mir hier einfach, was ich antworten soll, oder schreib Vorschlag. Dein KoDi Assistent",
  example: ["Daniel", "Anna Müller", "le soleil No 2", "2", "Können wir am Sonntag bis 12 Uhr bleiben?"],
};

async function graph(path: string, body?: unknown) {
  const r = await fetch(`${G}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${Deno.env.get("WHATSAPP_TOKEN")}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function sendText(to: string, text: string) {
  const c = await config();
  const r = await graph(`${c.wa_phone_id}/messages`, { messaging_product: "whatsapp", to, type: "text", text: { body: text.slice(0, 4000) } });
  await admin.from("wa_bot_log").insert({ phone: to, direction: "out", body: text.slice(0, 2000) });
  if (r.status >= 300) console.error("wa send", JSON.stringify(r.body).slice(0, 300));
  return r;
}

async function validSignature(raw: string, sig: string | null) {
  const secret = Deno.env.get("WHATSAPP_APP_SECRET");
  if (!secret || !sig?.startsWith("sha256=")) return false;
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(raw)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const a = sig.slice(7);
  return a.length === mac.length && [...a].reduce((d, ch, i) => d | (ch.charCodeAt(0) ^ mac.charCodeAt(i)), 0) === 0;
}

// Offene Gäste-Unterhaltungen (letzte Nachricht vom Gast) der letzten 3 Tage
async function openChats() {
  const { data } = await admin.from("guest_messages").select("booking_id,created_at").gte("created_at", new Date(Date.now() - 72 * 3600e3).toISOString()).order("created_at", { ascending: false });
  const ids = [...new Set((data ?? []).map((x) => Number(x.booking_id)))].slice(0, 6);
  const out = await Promise.all(ids.map(async (id) => {
    try {
      const [m, b] = await Promise.all([smoobu("GET", `/api/reservations/${id}/messages`, { onlyRelatedToGuest: "false" }), smoobu("GET", `/api/reservations/${id}`)]);
      const msgs = m?.messages ?? [], last = msgs[msgs.length - 1];
      if (!last || last.type !== 1) return null;
      const lastGuest = msgs.filter((x: any) => x.type === 1).slice(-3).map((x: any) => String(x.message ?? "").slice(0, 400)).join(" | ");
      return { booking_id: id, gast: b?.["guest-name"], wohnung: short(b?.apartment?.name), anreise: b?.arrival, abreise: b?.departure, letzte_gastnachrichten: lastGuest };
    } catch { return null; }
  }));
  return out.filter(Boolean) as Record<string, any>[];
}

async function suggestion(bookingId: number, hint = "") {
  const [m, b] = await Promise.all([smoobu("GET", `/api/reservations/${bookingId}/messages`, { onlyRelatedToGuest: "false" }), smoobu("GET", `/api/reservations/${bookingId}`)]);
  const conv = (m?.messages ?? []).slice(-12).map((x: any) => `${x.type === 2 ? "Gastgeber" : "Gast"}: ${String(x.message ?? "").slice(0, 1500)}`).join("\n\n");
  const r = await claudeJson<{ reply: string }>(
    "Du bist der freundliche Gastgeber der Ferienwohnungen 'Wohlfühl Oase' in Goslar (Harz). Schreibe eine kurze, herzliche Antwort auf die letzte Gastnachricht, in der Sprache des Gastes, per Du oder Sie wie der Gast, lockerer Ton mit passendem Emoji. " +
      "Erfinde keine Fakten (Codes, Preise, Adressen, Zusagen zu Zeiten). Wenn eine Info fehlt, schreibe, dass du dich kümmerst und dich meldest. Keine Signatur mit Namen." +
      (hint ? ` Der Gastgeber möchte inhaltlich: ${hint}` : ""),
    `Buchung: ${b?.apartment?.name ?? ""}, ${b?.arrival} bis ${b?.departure}, Check-in ${b?.["check-in"] || "16:00"}, Check-out ${b?.["check-out"] || "10:00"}.\n\nVerlauf:\n${conv}`,
    { type: "object", properties: { reply: { type: "string" } }, required: ["reply"], additionalProperties: false }, "medium");
  return { text: r?.reply ?? "", guest: b?.["guest-name"] ?? "Gast", apt: short(b?.apartment?.name) };
}

// Bestätigte Aktion ausführen
async function execute(p: Record<string, any>, actor: Owner) {
  const res = await run(p);
  if (res.startsWith("Erledigt")) await teamInfo(actor, res.replace(/^Erledigt ✅ /, "").replace("ist raus.", `ist raus: "${String(p.text ?? "").slice(0, 300)}"`)).catch((e) => console.error("teamInfo", (e as Error).message));
  return res;
}

// Letzte Nachricht im Gäste-Chat (für den Doppelt-Schutz)
async function lastMsg(bookingId: number) {
  const m = await smoobu("GET", `/api/reservations/${bookingId}/messages`, { onlyRelatedToGuest: "false" });
  const msgs = m?.messages ?? [];
  return { last: msgs[msgs.length - 1] ?? null, maxId: Math.max(0, ...msgs.map((x: any) => Number(x.id) || 0)) };
}

async function run(p: Record<string, any>) {
  if (p.type === "send_guest") {
    const now = await lastMsg(p.booking_id);
    if (p.seen_max_id && now.last?.type === 2 && Number(now.last.id) > p.seen_max_id) return `Nicht verschickt ❌ ${p.guest} hat inzwischen schon eine Antwort bekommen: "${String(now.last.message ?? "").slice(0, 200)}"`;
    await smoobu("POST", `/api/reservations/${p.booking_id}/messages/send-message-to-guest`, undefined, { messageBody: p.text });
    await admin.from("reply_watch").update({ done: true }).eq("booking_id", p.booking_id).eq("done", false);
    return `Erledigt ✅ Nachricht an ${p.guest} ist raus.`;
  }
  if (p.type === "time_answer") {
    const { data: ev } = await admin.from("events").select("*").eq("id", p.event_id).maybeSingle();
    if (!ev) return "Die Anfrage habe ich nicht mehr gefunden.";
    const out = ev.time_type === "checkout", t = String(p.time || ev.requested_time || "").padStart(5, "0");
    if (p.accept) await smoobu("PUT", `/api/reservations/${ev.booking_id}`, undefined, { [out ? "departureTime" : "arrivalTime"]: t });
    await admin.from("events").update({ status: p.accept ? "accepted" : "declined", requested_time: p.accept ? t : ev.requested_time, answer_note: "per WhatsApp vom Inhaber", answered_at: new Date().toISOString(), guest_informed_at: new Date().toISOString() }).eq("id", ev.id);
    await smoobu("POST", `/api/reservations/${ev.booking_id}/messages/send-message-to-guest`, undefined, { messageBody: p.text });
    await notify(["cleaning", "owner"], `${out ? "Check-out" : "Check-in"} ${p.accept ? "bestätigt" : "abgelehnt"}: ${ev.apartment}`, p.accept ? `Neue Zeit ${t} (vom Inhaber bestätigt).` : "Vom Inhaber abgelehnt.", "./#reinigung");
    return `Erledigt ✅ ${p.accept ? `${out ? "Check-out" : "Check-in"} ${t} ist eingetragen, ` : ""}Gast ist informiert und die Reinigung hat Bescheid.`;
  }
  if (p.type === "book") {
    const busy = await overlaps(Number(p.apartment_id), p.arrival, p.departure);
    if (busy.length) return `Nicht eingetragen ❌ ${APTS[p.apartment_id]} ist inzwischen belegt (${busy.map((b: any) => `${b["guest-name"] ?? "Buchung"} ${de(b.arrival)}–${de(b.departure)}`).join(", ")}).`;
    const block = p.kind === "block";
    const body: Record<string, unknown> = {
      arrivalDate: p.arrival, departureDate: p.departure, apartmentId: Number(p.apartment_id), channelId: block ? CH_BLOCKED : CH_DIRECT,
      firstName: block ? "Gesperrt" : p.first_name || "", lastName: block ? "Eigennutzung" : p.last_name || "Gast", notice: String(p.notice ?? "").slice(0, 2000),
    };
    if (!block) {
      body.adults = p.adults || 1; if (p.children) body.children = p.children; body.language = "de";
      if (p.price_per_night >= 0) { body.price = Math.round(p.price_per_night * nights(p) * 100) / 100; body.priceStatus = 0; }
    }
    const r = await smoobu("POST", "/api/reservations", {}, body);
    return `Erledigt ✅ ${block ? "Gesperrt" : "Eingetragen"}: ${APTS[p.apartment_id]}, ${de(p.arrival)}–${de(p.departure)}${block ? "" : ` für ${[p.first_name, p.last_name].filter(Boolean).join(" ")}`}. Airbnb und Booking sind damit blockiert.${r?.id ? ` (Buchung ${r.id})` : ""}`;
  }
  if (p.type === "price") {
    for (const a of p.items) {
      const op: Record<string, unknown> = { dates: a.ranges, daily_price: p.price };
      if (p.min_stay > 0) op.min_length_of_stay = p.min_stay;
      await smoobu("POST", "/api/rates", {}, { apartments: [Number(a.apt)], operations: [op] });
    }
    return `Erledigt ✅ Preis ${eur(p.price)} pro Nacht${p.min_stay > 0 ? `, mindestens ${p.min_stay} Nächte` : ""} gesetzt (${de(p.from)}–${de(p.to)}, ${p.only_free ? "nur freie Nächte" : "alle Nächte"}): ${p.items.map((a: any) => `${STREET[a.apt].split(" ")[0]} ${a.count} N.`).join(", ")}. Airbnb und Booking übernehmen das automatisch.`;
  }
  return "Nichts zu tun.";
}

const nights = (p: Record<string, any>) => Math.round((Date.parse(p.departure) - Date.parse(p.arrival)) / 864e5);
const eur = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + " €";
const preview = (p: Record<string, any>) => p.type === "price"
  ? `Ich setze *${eur(p.price)} pro Nacht*${p.min_stay > 0 ? `, Mindestaufenthalt ${p.min_stay} Nächte` : ""} für ${p.only_free ? "alle freien Nächte" : "alle Nächte"} vom ${de(p.from)} bis ${de(p.to)}:\n` +
    p.items.map((a: any) => `🏠 ${STREET[a.apt]}: ${a.count} Nächte${a.ranges.length <= 6 ? ` (${a.ranges.map(rangeDe).join(", ")})` : ""}`).join("\n") +
    `\n\nDas gilt sofort auch auf Airbnb und Booking. Bestehende Buchungen ändern sich nicht. Passt das? Antworte mit *ok*.`
  : p.type === "book"
  ? `Ich trage ein:\n🏠 ${APTS[p.apartment_id]}\n📅 ${de(p.arrival)} bis ${de(p.departure)} (${nights(p)} ${nights(p) === 1 ? "Nacht" : "Nächte"})\n` +
    (p.kind === "block" ? "🔒 Sperre (Eigennutzung)" : `👤 ${[p.first_name, p.last_name].filter(Boolean).join(" ")}, ${p.adults || 1} Erwachsene${p.children ? `, ${p.children} Kinder` : ""}` +
      `\n💶 ${p.price_per_night === 0 ? "kostenlos" : `${eur(p.price_per_night)} pro Nacht, gesamt ${eur(p.price_per_night * nights(p))}`}`) +
    `${p.notice ? `\n📝 ${p.notice}` : ""}\n\nDamit ist der Zeitraum auch auf Airbnb und Booking blockiert. Passt das? Antworte mit *ok*.`
  : `${p.warn ? `⚠️ ${p.warn}\n\n` : ""}${p.type === "time_answer" ? (p.accept ? `Ich bestätige ${p.label} ${p.time} Uhr für ${p.guest} (${p.apt}) und schreibe:` : `Ich lehne ${p.label} für ${p.guest} (${p.apt}) ab und schreibe:`) : `Ich schicke an ${p.guest} (${p.apt}):`}\n\n${p.text}\n\nPasst das? Antworte mit *ok*, oder schreib, was ich ändern soll.`;

type Plan = { action: "send_guest" | "suggest" | "time_answer" | "book" | "price" | "confirm" | "cancel" | "info"; booking_id: string; event_id: string; accept: boolean; time: string; text: string; hint: string; reply: string;
  apartment_id: string; arrival: string; departure: string; kind: "booking" | "block"; first_name: string; last_name: string; adults: number; children: number; price_per_night: number;
  apartment_ids: string[]; from_date: string; to_date: string; price: number; min_stay: number; only_free: boolean };

async function handle(me: Owner, text: string) {
  const from = me.phone, from_ = me.phone;
  const c = await config();
  const { data: st } = await admin.from("wa_bot_state").select("*").eq("phone", from).maybeSingle();
  const pending = st?.pending as Record<string, any> | null;
  const save = (o: Record<string, unknown>) => admin.from("wa_bot_state").upsert({ phone: from, updated_at: new Date().toISOString(), pending: st?.pending ?? null, context_booking: st?.context_booking ?? null, ...o });
  try {
    if (pending && pending.type !== "book_draft" && YES.test(text)) { await save({ pending: null }); return await sendText(from, await execute(pending, me)); }
    if (pending && NO.test(text)) { await save({ pending: null }); return await sendText(from, "Okay, abgebrochen. Es wurde nichts verschickt oder eingetragen."); }

    const [chats, evs, hist, snap, team] = await Promise.all([
      openChats(),
      admin.from("events").select("id,booking_id,apartment,time_type,requested_time,guest_message,arrival,departure,status").eq("kind", "time_request").or("status.is.null,status.eq.open").gte("created_at", new Date(Date.now() - 14 * 864e5).toISOString()).then((r) => r.data ?? []),
      admin.from("wa_bot_log").select("direction,body").eq("phone", from).order("id", { ascending: false }).limit(8).then((r) => (r.data ?? []).reverse()),
      snapshot().catch((e) => ({ fehler: String((e as Error).message).slice(0, 200) })),
      admin.from("wa_bot_log").select("body,created_at").eq("direction", "action").order("id", { ascending: false }).limit(10).then((r) => r.data ?? []),
    ]);
    const plan = await claudeJson<Plan>(
      "Du bist der WhatsApp-Assistent von Daniel, dem Gastgeber der Ferienwohnungen KoDi / Wohlfühl Oase in Goslar. Daniel gibt dir kurze Befehle. Wähle genau eine Aktion:\n" +
        "- send_guest: Daniel sagt, was einem Gast geantwortet werden soll. Formuliere den fertigen Text an den Gast (Sprache und Du/Sie wie der Gast, herzlich, locker, passendes Emoji, keine Signatur, nichts erfinden) in text.\n" +
        "- suggest: Daniel will einen Vorschlag der KI für einen Gast (z. B. 'Vorschlag', 'antworte du'). Optionaler Inhalt in hint.\n" +
        "- time_answer: Daniel bestätigt oder lehnt eine offene Check-in/Check-out-Anfrage ab. event_id, accept, time (HH:MM), und text = Nachricht an den Gast.\n" +
        "- book: Daniel will den Kalender einer Wohnung blocken, also eine eigene Buchung eintragen (z. B. 'am 28.12. für 3 Nächte Familie Meier mit 2 Kindern in die Marktstraße') oder eine Sperre ohne Gast (kind block, z. B. Eigennutzung, Renovierung). apartment_id ist eine der Wohnungen " + JSON.stringify(APTS) + ". arrival und departure als YYYY-MM-DD; departure ist der Abreisetag. Nennt Daniel nur einen Tag, ist es 1 Nacht. Liegt ein Datum ohne Jahr in der Vergangenheit, nimm das nächste Jahr. Familie X ohne Vornamen: last_name X, first_name leer. adults/children als Zahlen (Familie ohne Angabe: adults 2; sonst unbekannt = 0). price_per_night in Euro pro Nacht (Gesamtpreis durch Nächte teilen; 'kostenlos'/'umsonst' = 0; nicht genannt = -1). Ist schon ein Buchungs-Entwurf offen (type book_draft) und Daniel liefert fehlende Angaben nach, gib wieder book mit allen Angaben aus dem Entwurf plus den neuen zurück. text: kurze Notiz zur Buchung (z. B. Hund, Bekannte), sonst leer. Fehlt die Wohnung oder der Zeitraum, nimm info und frag nach.\n" +
        "- price: Daniel will Preise im Kalender setzen (z. B. 'im Januar alle freien Tage 79 Euro', 'Marktstraße 24.-26.1. 99 € mindestens 2 Nächte'). apartment_ids: Liste der Wohnungs-IDs, leer = alle drei. from_date und to_date (YYYY-MM-DD) = erste und letzte Nacht, beide einschließlich ('im Januar' = 01.01. bis 31.01.; Monat ohne Jahr: der nächste kommende). price = Euro pro Nacht. min_stay = Mindestaufenthalt in Nächten, 0 = nicht ändern. only_free: true, außer Daniel will ausdrücklich alle Tage. Fehlt der Preis (price 0) oder der Zeitraum, nimm info und frag nach.\n" +
        "- confirm / cancel: Daniel bestätigt oder verwirft die vorgeschlagene Aktion.\n" +
        "- info: alles andere: jede Frage zum Portal (Belegung, was ist frei, Kalender, Auslastung, Umsatz, Ergebnis, Provisionen, Kanäle, Vergleiche zwischen Monaten oder Wohnungen, Durchschnittspreis pro Nacht, Dienstplan/Reinigungsplan, wer putzt wann, Team, Gäste und ihre Kontaktdaten, Hinweise, Infotexte wie WLAN oder Parken, automatische Nachrichten, offene Nachrichten oder Anfragen) und Unklarheiten. Rechne selbst, wenn nötig (Summen, Durchschnitte, Prozente), und nenne kurz die Grundlage. Antworte in reply auf Deutsch ausschließlich mit den Daten aus dem Portal-Überblick unten, nichts erfinden; fehlt etwas, sag es ehrlich. Umsatz zählt nach Abreisemonat wie im Cockpit. Format für WhatsApp: kurz, übersichtlich, *fett* für Überschriften, eine Zeile pro Eintrag, Datum als TT.MM., Wohnungen mit Straßennamen, passende Emojis sparsam. Kalender oder Dienstplan ohne Zeitraum: die nächsten 14 Tage. Höchstens etwa 2500 Zeichen.\n" +
        "booking_id muss aus den offenen Unterhaltungen oder dem Kontext stammen. Ist unklar, welcher Gast gemeint ist, nimm info und frag nach. Wenn eine vorgeschlagene Aktion offen ist und Daniel Änderungen wünscht, erzeuge dieselbe Aktion neu mit geändertem Text.",
      `Heute ist ${berlinToday()}. Es schreibt gerade: ${me.name} (alle Anweisungen an 'Daniel' gelten für diese Person). Berechtigt sind: ${owners(c).map((o) => o.name).join(", ")}.\nZuletzt vom Team erledigt (auch vom Partner, beachte das, um nichts doppelt zu machen): ${JSON.stringify(team)}\nOffene Gäste-Unterhaltungen: ${JSON.stringify(chats)}\nOffene Zeit-Anfragen: ${JSON.stringify(evs)}\nZuletzt erwähnte Buchung: ${st?.context_booking ?? "keine"}\nVorgeschlagene, noch nicht bestätigte Aktion: ${JSON.stringify(pending)}\nPortal-Überblick (Buchungen ca. 13 Monate zurück und 12 voraus, Monatszahlen, freie Zeiträume, Reinigungsplan 30 Tage, Team, Infotexte): ${JSON.stringify(snap)}\nBisheriger Chat: ${JSON.stringify(hist)}\n\nNeue Nachricht von Daniel: ${text}`,
      {
        type: "object", additionalProperties: false,
        properties: {
          action: { type: "string", enum: ["send_guest", "suggest", "time_answer", "book", "price", "confirm", "cancel", "info"] },
          apartment_ids: { type: "array", items: { type: "string" } }, from_date: { type: "string" }, to_date: { type: "string" }, price: { type: "number" }, min_stay: { type: "integer" }, only_free: { type: "boolean" },
          apartment_id: { type: "string" }, arrival: { type: "string" }, departure: { type: "string" }, kind: { type: "string", enum: ["booking", "block"] },
          first_name: { type: "string" }, last_name: { type: "string" }, adults: { type: "integer" }, children: { type: "integer" }, price_per_night: { type: "number" },
          booking_id: { type: "string" }, event_id: { type: "string" }, accept: { type: "boolean" }, time: { type: "string" },
          text: { type: "string" }, hint: { type: "string" }, reply: { type: "string" },
        },
        required: ["action", "booking_id", "event_id", "accept", "time", "text", "hint", "reply", "apartment_id", "arrival", "departure", "kind", "first_name", "last_name", "adults", "children", "price_per_night", "apartment_ids", "from_date", "to_date", "price", "min_stay", "only_free"],
      }, "medium");
    if (!plan) return await sendText(from, "Die KI ist gerade nicht erreichbar. Bitte im Cockpit antworten: https://kodi-ferienwohnungen.github.io/cockpit/");

    if (plan.action === "confirm") {
      if (!pending || pending.type === "book_draft") return await sendText(from, pending ? "Mir fehlen für die Buchung noch Angaben, siehe oben." : "Es gibt gerade nichts zu bestätigen.");
      await save({ pending: null }); return await sendText(from, await execute(pending, me));
    }
    if (plan.action === "cancel") { await save({ pending: null }); return await sendText(from, "Okay, abgebrochen. Es wurde nichts verschickt oder eingetragen."); }
    if (plan.action === "info") return await sendText(from, plan.reply || "Wie kann ich helfen?");

    if (plan.action === "price") {
      const ids = (plan.apartment_ids ?? []).filter((x) => APTS[x]);
      const apts = ids.length ? ids : Object.keys(APTS);
      const from = plan.from_date < berlinToday() ? berlinToday() : plan.from_date, to = plan.to_date;
      if (!isDate(plan.from_date) || !isDate(to) || to < from) return await sendText(from_, "Für welchen Zeitraum genau?");
      if (Date.parse(to) - Date.parse(from) > 400 * 864e5) return await sendText(from_, "Bitte höchstens etwa ein Jahr auf einmal.");
      if (!(plan.price >= 10 && plan.price <= 5000)) return await sendText(from_, "Welcher Preis pro Nacht? (zwischen 10 und 5000 €)");
      const items = [];
      for (const apt of apts) {
        const f = plan.only_free ? await freeNights(Number(apt), from, to) : { ranges: [from === to ? from : `${from}:${to}`], count: Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1 };
        if (f.count) items.push({ apt, ranges: f.ranges, count: f.count });
      }
      if (!items.length) return await sendText(from_, `Im Zeitraum ${de(from)}–${de(to)} ist nichts mehr frei, da gibt es keinen Preis zu setzen.`);
      const p = { type: "price", items, from, to, price: Math.round(plan.price * 100) / 100, min_stay: Math.max(0, Math.min(30, plan.min_stay || 0)), only_free: plan.only_free };
      await save({ pending: p }); return await sendText(from_, preview(p));
    }
    if (plan.action === "book") {
      if (!APTS[plan.apartment_id]) return await sendText(from, "Für welche Wohnung? Jürgenohl, Marktstraße oder Schilderstraße?");
      if (!isDate(plan.arrival) || !isDate(plan.departure) || plan.departure <= plan.arrival) return await sendText(from, "Von wann bis wann genau?");
      if (plan.arrival < berlinToday()) return await sendText(from, "Das Datum liegt in der Vergangenheit. Welcher Zeitraum ist gemeint?");
      const apt = Number(plan.apartment_id);
      const busy = await overlaps(apt, plan.arrival, plan.departure);
      if (busy.length) return await sendText(from, `${APTS[plan.apartment_id]} ist in dem Zeitraum schon belegt: ${busy.map((b: any) => `${b["guest-name"] ?? "Buchung"} ${de(b.arrival)}–${de(b.departure)}`).join(", ")}. Soll ich einen anderen Zeitraum oder eine andere Wohnung nehmen?`);
      const block = plan.kind === "block";
      const p = { type: "book", apartment_id: plan.apartment_id, arrival: plan.arrival, departure: plan.departure, kind: plan.kind,
        first_name: plan.first_name.trim(), last_name: plan.last_name.trim(), adults: Math.max(1, Math.min(10, plan.adults || 2)), children: Math.max(0, Math.min(10, plan.children || 0)), notice: plan.text.trim().slice(0, 300), price_per_night: plan.price_per_night };
      if (!block) {
        const missing: string[] = [];
        if (!p.last_name) missing.push("auf welchen Namen");
        if (!plan.adults) missing.push("wie viele Erwachsene (und Kinder)");
        if (!(plan.price_per_night >= 0)) missing.push("wie viel pro Nacht (oder kostenlos)");
        if (missing.length) {
          await save({ pending: { ...p, adults: plan.adults, type: "book_draft" } });
          return await sendText(from, `Fast fertig für ${APTS[p.apartment_id]}, ${de(p.arrival)}–${de(p.departure)}. Mir fehlt noch: ${missing.join(", ")}?`);
        }
      }
      await save({ pending: p }); return await sendText(from, preview(p));
    }
    const bid = Number(plan.booking_id || (plan.action === "time_answer" ? 0 : st?.context_booking));
    if (plan.action === "time_answer") {
      const ev = evs.find((e: any) => String(e.id) === plan.event_id);
      if (!ev) { const { data: done } = await admin.from("events").select("status,answer_note,answered_at").eq("id", plan.event_id || 0).maybeSingle(); if (done?.status && done.status !== "open") return await sendText(from, `Die Anfrage ist schon erledigt (${done.status === "accepted" ? "bestätigt" : "abgelehnt"}, ${done.answer_note ?? ""}).`); }
      if (!ev) return await sendText(from, "Welche Anfrage meinst du? Ich finde gerade keine offene Zeit-Anfrage dazu.");
      const b = await smoobu("GET", `/api/reservations/${ev.booking_id}`);
      const p = { type: "time_answer", event_id: ev.id, booking_id: ev.booking_id, accept: plan.accept, time: plan.time || ev.requested_time, text: plan.text, guest: b?.["guest-name"] ?? "Gast", apt: ev.apartment, label: ev.time_type === "checkout" ? "Check-out" : "Check-in" };
      if (p.accept && !/^\d{1,2}:\d{2}$/.test(String(p.time ?? ""))) return await sendText(from, "Welche Uhrzeit soll ich eintragen?");
      await save({ pending: p, context_booking: ev.booking_id }); return await sendText(from, preview(p));
    }
    if (!bid) return await sendText(from, plan.reply || "Welchen Gast meinst du?");
    let p: Record<string, any>;
    if (plan.action === "suggest") {
      const s = await suggestion(bid, plan.hint);
      if (!s.text) return await sendText(from, "Mir fällt gerade kein guter Vorschlag ein. Sag mir kurz, was ich schreiben soll.");
      p = { type: "send_guest", booking_id: bid, text: s.text, guest: s.guest, apt: s.apt };
    } else {
      const b = await smoobu("GET", `/api/reservations/${bid}`);
      if (!b?.id) return await sendText(from, "Die Buchung habe ich nicht gefunden.");
      p = { type: "send_guest", booking_id: bid, text: plan.text, guest: b["guest-name"] ?? "Gast", apt: short(b.apartment?.name) };
    }
    if (!String(p.text ?? "").trim()) return await sendText(from, "Was soll ich dem Gast schreiben?");
    const lm = await lastMsg(bid);
    p.seen_max_id = lm.maxId;
    if (lm.last?.type === 2) p.warn = `Achtung: ${p.guest} hat schon eine Antwort bekommen (${String(lm.last.createdAt ?? "").slice(8, 10)}.${String(lm.last.createdAt ?? "").slice(5, 7)}. ${String(lm.last.createdAt ?? "").slice(11, 16)}): "${String(lm.last.message ?? "").slice(0, 200)}"`;
    await save({ pending: p, context_booking: bid });
    return await sendText(from, preview(p));
  } catch (e) {
    console.error("bot", (e as Error).message);
    return await sendText(from, `Da ist etwas schiefgegangen (${String((e as Error).message).slice(0, 120)}). Es wurde nichts verschickt.`);
  }
}

// ---------- Reinigungskräfte (nur Infos aus dem Reinigungs-Portal: keine Preise, Umsätze, Kontaktdaten) ----------
type Cleaner = { id: number; name: string; phone: string };
const normPhone = (p: string) => { const d = String(p ?? "").replace(/\D/g, ""); return d.startsWith("00") ? d.slice(2) : d.startsWith("0") ? "49" + d.slice(1) : d; };
async function cleanerOf(c: Record<string, string>, phone: string): Promise<Cleaner | null> {
  const ids = String(c.wa_bot_cleaner_ids ?? "").split(",").map((x) => Number(x.trim())).filter(Boolean);
  if (!ids.length) return null;
  const { data } = await admin.from("cleaners").select("id,name,phone").eq("active", true).in("id", ids);
  const hit = (data ?? []).find((x) => x.phone && normPhone(x.phone) === phone);
  return hit ? { id: hit.id, name: hit.name, phone } : null;
}
// Abrechnungszeitraum der Putzfirma (Daniel 21.12.2026): Abrechnung 2 Tage vor Monatsende, also vom Tag nach dem letzten Stichtag bis zum Stichtag
const monthEnd = (ym: string) => { const y = Number(ym.slice(0, 4)), mo = Number(ym.slice(5, 7)); return addDays(mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`, -1); };
const cutoff = (ym: string) => addDays(monthEnd(ym), -2);
const nextYm = (ym: string) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
// Abrechnung, in deren Zeitraum der Tag fällt
const periodYm = (d: string) => d > cutoff(ymOf(d)) ? nextYm(ymOf(d)) : ymOf(d);
// Reinigungs-Abrechnung eines Zeitraums (jede Abreise = eine Reinigung, plus Mehraufwand)
async function cleaningMonth(ym: string) {
  const first = addDays(cutoff(prevYm(ym)), 1), last = cutoff(ym);
  const all: any[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await smoobu("GET", "/api/reservations", { departureFrom: first, departureTo: last, pageSize: "100", page: String(page) });
    all.push(...(r?.bookings ?? []));
    if (page >= Number(r?.page_count ?? 1)) break;
  }
  const list = all.filter((b) => b.type !== "cancellation" && !b["is-blocked-booking"] && b.departure >= first && b.departure <= last).sort((a, b) => a.departure.localeCompare(b.departure));
  const [{ data: asg }, { data: cl }, { data: ex }, { data: cc }] = await Promise.all([
    admin.from("cleaning_assignments").select("booking_id,cleaner_id").in("booking_id", list.map((b) => b.id).concat([0])),
    admin.from("cleaners").select("id,name"),
    admin.from("cleaning_extras").select("id,booking_id,apartment,cleaning_date,amount,reason,created_by").gte("cleaning_date", first).lte("cleaning_date", last).order("cleaning_date"),
    admin.from("app_config").select("value").eq("key", "cleaning_cost").maybeSingle(),
  ]);
  const price = Number(cc?.value ?? 0) || 0, cname = new Map((cl ?? []).map((c) => [c.id, c.name]));
  const by: Record<string, number> = {};
  for (const b of list) { const a = (asg ?? []).find((x) => Number(x.booking_id) === Number(b.id)); const n = a?.cleaner_id ? cname.get(a.cleaner_id) ?? "?" : "nicht eingeteilt"; by[n] = (by[n] ?? 0) + 1; }
  const extraSum = (ex ?? []).reduce((t, e) => t + Number(e.amount), 0);
  return { monat: ym, zeitraum: `${de(first)}–${de(last)}`, von: first, bis: last, anzahl: list.length, preis_je_reinigung: price, grundbetrag: list.length * price, mehraufwand: (ex ?? []).map((e) => ({ tag: e.cleaning_date, wohnung: e.apartment, betrag: Number(e.amount), grund: e.reason, von: e.created_by })), mehraufwand_summe: extraSum, gesamt: list.length * price + extraSum, je_kraft: by };
}
const ymOf = (d: string) => d.slice(0, 7);
const prevYm = (ym: string) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
const monthName = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
function monthText(m: Awaited<ReturnType<typeof cleaningMonth>>) {
  return `*Reinigungen ${monthName(m.monat)}* (${m.zeitraum})\n🧹 ${m.anzahl} Reinigungen × ${eur(m.preis_je_reinigung)} = ${eur(m.grundbetrag)}\n` +
    (m.mehraufwand.length ? `➕ Mehraufwand ${eur(m.mehraufwand_summe)}:\n${m.mehraufwand.map((e) => `• ${de(e.tag)} ${String(e.wohnung ?? "").split(" ")[0]}: ${eur(e.betrag)} (${e.grund})`).join("\n")}\n` : "➕ Kein Mehraufwand\n") +
    `*Gesamt: ${eur(m.gesamt)}*` + (Object.keys(m.je_kraft).some((k) => k !== "nicht eingeteilt") ? `\n👥 ${Object.entries(m.je_kraft).map(([k, v]) => `${k} ${v}`).join(", ")}` : "");
}

async function cleanerSnapshot() {
  const s: any = await snapshot();
  const today = berlinToday();
  const [cur, prev] = await Promise.all([cleaningMonth(periodYm(today)), cleaningMonth(prevYm(periodYm(today)))]).catch(() => [null, null]);
  return {
    abrechnung: { hinweis: "Abgerechnet wird 2 Tage vor Monatsende; ein Zeitraum geht vom Tag nach dem letzten Stichtag bis zum Stichtag.", laufender_zeitraum: cur, letzter_zeitraum: prev },
    letzte_reinigungen: (s.belegung ?? []).filter((b: any) => !b.gesperrt && b.ab < today && b.ab >= addDays(today, -30)).map((b: any) => ({ booking_id: b.id, tag: b.ab, wohnung: b.wohnung, gast: b.gast })),
    heute: s.heute,
    wohnungen: "Jürgenohl, Marktstraße, Schilderstraße (Goslar). Check-in ab 16:00, Check-out bis 10:00.",
    belegung: (s.belegung ?? []).map((b: any) => b.gesperrt ? { wohnung: b.wohnung, an: b.an, ab: b.ab, gesperrt: true }
      : { wohnung: b.wohnung, an: b.an, ab: b.ab, naechte: b.naechte, gast: b.gast, erw: b.erw, kinder: b.kinder, checkin: b.checkin, checkout: b.checkout, ...(b.hinweis ? { hinweis: b.hinweis } : {}), ...(b.reinigung ? { reinigung: b.reinigung } : {}) }),
    reinigung: s.reinigung, frei: s.frei,
    team: (s.team ?? []).map((t: any) => ({ id: t.id, name: t.name })),
  };
}
const guestTextFor = (ev: any, accept: boolean, t: string) => {
  const out = ev.time_type === "checkout", d = de(out ? ev.departure : ev.arrival);
  return accept
    ? (out ? `Gute Nachricht 😊 Du kannst am ${d} gern bis ${t} Uhr bleiben. Wir wünschen dir noch eine schöne Zeit!` : `Gute Nachricht 😊 Du kannst am ${d} schon ab ${t} Uhr einchecken. Wir freuen uns auf dich!`)
    : (out ? `Leider klappt ein späterer Check-out diesmal nicht, weil die Wohnung direkt danach gereinigt wird 🙏 Check-out ist wie gewohnt bis 10:00 Uhr. Danke für dein Verständnis!` : `Leider klappt ein früherer Check-in diesmal nicht, weil die Wohnung vorher noch gereinigt wird 🙏 Check-in ist wie gewohnt ab 16:00 Uhr möglich. Wir freuen uns auf dich!`);
};
// Reinigungskraft beantwortet eine Zeit-Anfrage (wie im Cockpit: Smoobu-Zeit, Gast nach 10 Min. informieren, Push an Inhaber)
async function cleanerAnswer(p: Record<string, any>, cl: Cleaner) {
  const { data: ev } = await admin.from("events").select("*").eq("id", p.event_id).maybeSingle();
  if (!ev) return "Die Anfrage habe ich nicht mehr gefunden.";
  if (ev.status && ev.status !== "open") return `Die Anfrage ist schon erledigt (${ev.status === "accepted" ? "bestätigt" : "abgelehnt"}).`;
  const out = ev.time_type === "checkout", t = String(p.time || ev.requested_time || "").padStart(5, "0"), label = out ? "Check-out" : "Check-in";
  if (p.accept) await smoobu("PUT", `/api/reservations/${ev.booking_id}`, undefined, { [out ? "departureTime" : "arrivalTime"]: t });
  await admin.from("events").update({ status: p.accept ? "accepted" : "declined", requested_time: p.accept ? t : ev.requested_time, answer_note: `per WhatsApp von ${cl.name}`, answered_at: new Date().toISOString() }).eq("id", ev.id);
  const { error: qe } = await admin.from("outbox").insert({ booking_id: ev.booking_id, body: guestTextFor(ev, p.accept, t), source: `time_answer:${ev.id}`, send_at: new Date(Date.now() + 10 * 60e3).toISOString() });
  if (!qe) await admin.from("events").update({ guest_informed_at: new Date().toISOString() }).eq("id", ev.id);
  await admin.from("wa_bot_log").insert({ phone: cl.phone, direction: "action", body: `${cl.name}: ${label} ${ev.apartment} ${p.accept ? `${t} bestätigt` : "abgelehnt"}` });
  await notify(["owner"], `${label} ${p.accept ? "bestätigt" : "abgelehnt"}: ${ev.apartment}`, `${cl.name} per WhatsApp${p.accept ? `, neue Zeit ${t}` : ""}.${qe ? " Bitte dem Gast antworten." : " Der Gast bekommt in 10 Minuten automatisch eine Antwort."}`, "./#posteingang");
  return `Erledigt ✅ ${label} ${ev.apartment} ${p.accept ? `um ${t} Uhr bestätigt und eingetragen` : "abgelehnt"}. Der Gast bekommt in 10 Minuten automatisch Bescheid.`;
}
// Einteilung ändern (wie im Cockpit: cleaning_assignments je abreisender Buchung)
type Change = { booking_id: number; wohnung: string; tag: string; old_name: string; old_time: string | null; cleaner_id: number; name: string; start_time: string | null };
const changeLine = (x: Change) => `🧹 ${String(x.wohnung).split(" ")[0]} ${de(x.tag)}: ${x.old_name === x.name ? x.name : `${x.old_name} → ${x.name}`}${(x.old_time ?? "") === (x.start_time ?? "") ? (x.start_time ? `, ${x.start_time} Uhr` : "") : `, ${x.old_time ?? "ohne Zeit"} → ${x.start_time ?? "ohne Zeit"}`}`;
async function applyAssign(p: Record<string, any>, cl: Cleaner) {
  for (const x of p.changes as Change[]) {
    const { data: cur } = await admin.from("cleaning_assignments").select("*").eq("booking_id", x.booking_id).maybeSingle();
    await admin.from("cleaning_assignments").upsert({ ...(cur ?? {}), booking_id: x.booking_id, cleaner_id: x.cleaner_id || null, start_time: x.start_time, updated_at: new Date().toISOString() });
  }
  await admin.from("wa_bot_log").insert({ phone: cl.phone, direction: "action", body: `${cl.name}: Einteilung geändert: ${(p.changes as Change[]).map(changeLine).join("; ")}`.slice(0, 2000) });
  return `Erledigt ✅ Einteilung geändert:\n${(p.changes as Change[]).map(changeLine).join("\n")}\n\nDie Putzkalender der Kräfte aktualisieren sich automatisch.`;
}

async function applyExtra(p: Record<string, any>, cl: Cleaner) {
  const { error } = await admin.from("cleaning_extras").insert({ booking_id: p.booking_id, apartment: p.wohnung, cleaning_date: p.tag, amount: p.amount, reason: p.reason, created_by: cl.name });
  if (error) return `Das hat nicht geklappt (${error.message.slice(0, 100)}).`;
  await admin.from("wa_bot_log").insert({ phone: cl.phone, direction: "action", body: `${cl.name}: Mehraufwand ${eur(p.amount)} für ${p.wohnung} ${de(p.tag)} (${p.reason})` });
  await notify(["owner"], `Mehraufwand Reinigung: ${String(p.wohnung).split(" ")[0]}`, `${cl.name}: ${eur(p.amount)} am ${de(p.tag)} (${p.reason})`, "./#umsatz");
  return `Erledigt ✅ Mehraufwand ${eur(p.amount)} für ${String(p.wohnung).split(" ")[0]} am ${de(p.tag)} eingetragen (${p.reason}). Er erscheint in der Monatsabrechnung.`;
}

async function handleCleaner(cl: Cleaner, text: string) {
  const from = cl.phone;
  const { data: st } = await admin.from("wa_bot_state").select("*").eq("phone", from).maybeSingle();
  const pending = st?.pending as Record<string, any> | null;
  const save = (o: Record<string, unknown>) => admin.from("wa_bot_state").upsert({ phone: from, updated_at: new Date().toISOString(), pending: st?.pending ?? null, context_booking: null, ...o });
  try {
    if (pending?.type === "clean_answer" && YES.test(text)) { await save({ pending: null }); return await sendText(from, await cleanerAnswer(pending, cl)); }
    if (pending?.type === "assign" && YES.test(text)) { await save({ pending: null }); return await sendText(from, await applyAssign(pending, cl)); }
    if (pending?.type === "extra" && YES.test(text)) { await save({ pending: null }); return await sendText(from, await applyExtra(pending, cl)); }
    if (pending && NO.test(text)) { await save({ pending: null }); return await sendText(from, "Okay, abgebrochen. Es wurde nichts geändert."); }
    const [evs, hist, snap] = await Promise.all([
      admin.from("events").select("id,apartment,time_type,requested_time,guest_message,arrival,departure,status").eq("kind", "time_request").or("status.is.null,status.eq.open").gte("created_at", new Date(Date.now() - 14 * 864e5).toISOString()).then((r) => r.data ?? []),
      admin.from("wa_bot_log").select("direction,body").eq("phone", from).order("id", { ascending: false }).limit(8).then((r) => (r.data ?? []).reverse()),
      cleanerSnapshot().catch((e) => ({ fehler: String((e as Error).message).slice(0, 200) })),
    ]);
    const plan = await claudeJson<{ action: "info" | "time_answer" | "assign" | "extra" | "confirm" | "cancel"; event_id: string; accept: boolean; time: string; reply: string; amount: number; reason: string; booking_id: string; changes: { booking_id: string; cleaner_id: number; start_time: string }[] }>(
      `Du bist der WhatsApp-Assistent der Reinigungsfirma für die Ferienwohnungen KoDi in Goslar. Es schreibt ${cl.name} von der Reinigung. Wähle eine Aktion:\n` +
        "- info: Fragen zu Belegung, Kalender, wer wann anreist/abreist, Gästeanzahl, Reinigungsplan, wer putzt wann, Hinweise zu Gästen, freie Zeiträume. Antworte in reply kurz auf Deutsch, nur mit den Daten unten, Datum als TT.MM., Wohnungen mit Straßennamen, *fett* für Überschriften, höchstens etwa 2000 Zeichen. Ohne Zeitraum: die nächsten 14 Tage. " +
        "Preise, Umsätze, Provisionen, Buchungskanäle, Telefonnummern und E-Mails von Gästen hast du nicht und gibst du nie heraus; sag freundlich, dass das nur die Inhaber sehen. Gäste anschreiben, Buchungen oder Preise ändern geht hier nicht; verweise auf Daniel.\n" +
        "- time_answer: Bestätigen oder Ablehnen einer offenen Check-in/Check-out-Anfrage (event_id, accept, time HH:MM).\n" +
        "- assign: Reinigungskräfte einteilen, tauschen, austragen oder die Uhrzeit einer Reinigung ändern. changes = Liste je betroffener Reinigung aus dem Reinigungsplan: booking_id (aus reinigung), cleaner_id (id aus team; 0 = niemand; -1 = unverändert), start_time (HH:MM; leer = unverändert; 'keine' = Uhrzeit entfernen). Tauschen = zwei Einträge. Ist unklar, welche Reinigung oder Person gemeint ist, nimm info und frag nach.\n" +
        "- extra: Mehraufwand (Zusatzkosten) für eine Reinigung eintragen, z. B. 'Marktstraße gestern 25 Euro extra, Hund, alles voller Haare'. booking_id aus reinigung oder letzte_reinigungen, amount in Euro, reason = kurzer Grund. Fehlt Betrag oder Grund, nimm info und frag nach.\n" +
        "Fragen zur Abrechnung (Anzahl Reinigungen, Mehraufwand, Summe) beantwortest du mit info aus abrechnung und nennst den Zeitraum dazu (abgerechnet wird 2 Tage vor Monatsende).\n- confirm / cancel: Bestätigen oder Verwerfen der vorgeschlagenen Aktion.",
      `Offene Zeit-Anfragen: ${JSON.stringify(evs)}\nVorgeschlagene, noch nicht bestätigte Aktion: ${JSON.stringify(pending)}\nÜberblick: ${JSON.stringify(snap)}\nBisheriger Chat: ${JSON.stringify(hist)}\n\nNeue Nachricht von ${cl.name}: ${text}`,
      { type: "object", additionalProperties: false, properties: { action: { type: "string", enum: ["info", "time_answer", "assign", "extra", "confirm", "cancel"] }, event_id: { type: "string" }, accept: { type: "boolean" }, time: { type: "string" }, reply: { type: "string" }, amount: { type: "number" }, reason: { type: "string" }, booking_id: { type: "string" },
        changes: { type: "array", items: { type: "object", additionalProperties: false, properties: { booking_id: { type: "string" }, cleaner_id: { type: "integer" }, start_time: { type: "string" } }, required: ["booking_id", "cleaner_id", "start_time"] } } }, required: ["action", "event_id", "accept", "time", "reply", "amount", "reason", "booking_id", "changes"] }, "medium");
    if (!plan) return await sendText(from, "Die KI ist gerade nicht erreichbar. Bitte im Cockpit nachsehen: https://kodi-ferienwohnungen.github.io/cockpit/");
    if (plan.action === "confirm") {
      if (pending?.type === "assign") { await save({ pending: null }); return await sendText(from, await applyAssign(pending, cl)); }
      if (pending?.type === "extra") { await save({ pending: null }); return await sendText(from, await applyExtra(pending, cl)); }
      if (pending?.type !== "clean_answer") return await sendText(from, "Es gibt gerade nichts zu bestätigen.");
      await save({ pending: null }); return await sendText(from, await cleanerAnswer(pending, cl));
    }
    if (plan.action === "extra") {
      const s: any = snap;
      const r: any = [...(s.letzte_reinigungen ?? []), ...(s.reinigung ?? [])].find((x: any) => String(x.booking_id) === String(plan.booking_id));
      if (!r) return await sendText(from, "Für welche Reinigung genau (Wohnung und Tag)?");
      if (!(plan.amount > 0 && plan.amount <= 1000)) return await sendText(from, "Wie viel Euro Mehraufwand?");
      if (!plan.reason.trim()) return await sendText(from, "Was war der Grund für den Mehraufwand?");
      const p = { type: "extra", booking_id: Number(plan.booking_id), wohnung: r.wohnung, tag: r.tag, amount: Math.round(plan.amount * 100) / 100, reason: plan.reason.trim().slice(0, 200) };
      await save({ pending: p });
      return await sendText(from, `Ich trage Mehraufwand ein:\n🧹 ${String(r.wohnung).split(" ")[0]}, Reinigung am ${de(r.tag)}\n💶 ${eur(p.amount)}\n📝 ${p.reason}\n\nPasst das? Antworte mit *ok*.`);
    }
    if (plan.action === "assign") {
      const s: any = snap;
      const plan2 = new Map((s.reinigung ?? []).map((r: any) => [String(r.booking_id), r]));
      const team = new Map((s.team ?? []).map((t: any) => [Number(t.id), t.name]));
      const changes: Change[] = [];
      for (const ch of plan.changes ?? []) {
        const r: any = plan2.get(String(ch.booking_id));
        if (!r) return await sendText(from, "Welche Reinigung meinst du genau? Ich finde sie im Plan der nächsten 30 Tage nicht.");
        if (ch.cleaner_id > 0 && !team.has(ch.cleaner_id)) return await sendText(from, "Wen genau soll ich eintragen?");
        const t = String(ch.start_time ?? "").trim();
        if (t && t !== "keine" && !/^\d{1,2}:\d{2}$/.test(t)) return await sendText(from, "Welche Uhrzeit genau? (z. B. 10:30)");
        const oldName = String(r.putzkraft).startsWith("offen") ? "niemand" : r.putzkraft;
        const { data: cur } = await admin.from("cleaning_assignments").select("cleaner_id,start_time").eq("booking_id", Number(ch.booking_id)).maybeSingle();
        const cid = ch.cleaner_id === -1 ? Number(cur?.cleaner_id ?? 0) : ch.cleaner_id;
        changes.push({ booking_id: Number(ch.booking_id), wohnung: r.wohnung, tag: r.tag, old_name: oldName, old_time: r.uhrzeit ?? null, cleaner_id: cid, name: cid ? String(team.get(cid) ?? "?") : "niemand",
          start_time: t === "keine" ? null : t ? t.padStart(5, "0") : (cur?.start_time ?? null) });
      }
      if (!changes.length) return await sendText(from, plan.reply || "Was genau soll ich ändern?");
      await save({ pending: { type: "assign", changes } });
      return await sendText(from, `Ich ändere die Einteilung:\n${changes.map(changeLine).join("\n")}\n\nPasst das? Antworte mit *ok*.`);
    }
    if (plan.action === "cancel") { await save({ pending: null }); return await sendText(from, "Okay, abgebrochen. Es wurde nichts geändert."); }
    if (plan.action === "time_answer") {
      const ev: any = evs.find((e: any) => String(e.id) === plan.event_id);
      if (!ev) return await sendText(from, "Welche Anfrage meinst du? Ich finde gerade keine offene Zeit-Anfrage dazu.");
      const time = plan.time || ev.requested_time || "";
      if (plan.accept && !/^\d{1,2}:\d{2}$/.test(time)) return await sendText(from, "Welche Uhrzeit soll ich eintragen?");
      const label = ev.time_type === "checkout" ? "Check-out" : "Check-in";
      const p = { type: "clean_answer", event_id: ev.id, accept: plan.accept, time };
      await save({ pending: p });
      return await sendText(from, `${plan.accept ? `Ich bestätige ${label} ${time} Uhr` : `Ich lehne ${label}`} für ${ev.apartment} am ${de(ev.time_type === "checkout" ? ev.departure : ev.arrival)}${plan.accept ? "" : " ab"}. Der Gast bekommt automatisch Bescheid. Passt das? Antworte mit *ok*.`);
    }
    return await sendText(from, plan.reply || "Wie kann ich helfen?");
  } catch (e) {
    console.error("cleaner bot", (e as Error).message);
    return await sendText(from, "Da ist etwas schiefgegangen. Es wurde nichts geändert.");
  }
}

Deno.serve(async (req) => {
  const c = await config();
  const u = new URL(req.url);
  // Webhook-Prüfung durch Meta
  if (req.method === "GET" && u.searchParams.get("hub.mode") === "subscribe") {
    return u.searchParams.get("hub.verify_token") === c.wa_verify_token ? new Response(u.searchParams.get("hub.challenge") ?? "") : new Response("nein", { status: 403 });
  }
  // Interne Aufrufe mit Token
  if (u.searchParams.get("token")) {
    if (u.searchParams.get("token") !== c.webhook_token) return new Response("forbidden", { status: 403 });
    if (u.searchParams.get("setup") === "1") return Response.json(await graph(`${c.wa_waba_id}/subscribed_apps`, {}));
    if (u.searchParams.get("create_template") === "team_info") {
      return Response.json(await graph(`${c.wa_waba_id}/message_templates`, { name: TEAM_TPL.name, language: "de", category: "UTILITY", components: [{ type: "BODY", text: TEAM_TPL.text, example: { body_text: [TEAM_TPL.example] } }] }));
    }
    if (u.searchParams.get("template_status") === "team_info") return Response.json(await graph(`${c.wa_waba_id}/message_templates?name=${TEAM_TPL.name}`));
    if (u.searchParams.get("create_template") === "1") {
      return Response.json(await graph(`${c.wa_waba_id}/message_templates`, { name: TPL.name, language: "de", category: "UTILITY", components: [{ type: "BODY", text: TPL.text, example: { body_text: [TPL.example] } }] }));
    }
    if (u.searchParams.get("snapshot") === "1") return Response.json(await snapshot());
    if (u.searchParams.get("snapshot") === "cleaner") return Response.json(await cleanerSnapshot());
    // Nur lesen: Belegung prüfen (?check=1&apt=&arr=&dep=)
    if (u.searchParams.get("check") === "1") return Response.json(await overlaps(Number(u.searchParams.get("apt")), u.searchParams.get("arr")!, u.searchParams.get("dep")!).then((l) => l.map((b: any) => ({ id: b.id, guest: b["guest-name"], arrival: b.arrival, departure: b.departure, type: b.type }))));
    // Nur lesen: freie Nächte (?free=1&apt=&from=&to=)
    if (u.searchParams.get("free") === "1") return Response.json(await freeNights(Number(u.searchParams.get("apt")), u.searchParams.get("from")!, u.searchParams.get("to")!));
    if (u.searchParams.get("template_status") === "1") return Response.json(await graph(`${c.wa_waba_id}/message_templates?name=${TPL.name}`));
    // Monatsabrechnung der Reinigung (?cleaning_month=YYYY-MM, ohne Wert = zuletzt abgeschlossener Zeitraum; =auto schickt nur am Stichtag; &send=1 schickt sie an die Reinigungskräfte)
    if (u.searchParams.has("cleaning_month")) {
      const q = u.searchParams.get("cleaning_month") ?? "", today = berlinToday();
      if (q === "auto" && today !== cutoff(ymOf(today))) return Response.json({ skip: true, stichtag: cutoff(ymOf(today)) });
      const ym = /^\d{4}-\d{2}$/.test(q) ? q : q === "auto" ? ymOf(today) : prevYm(periodYm(today));
      const m = await cleaningMonth(ym);
      if (u.searchParams.get("send") !== "1") return Response.json({ ...m, text: monthText(m) });
      const ids = String(c.wa_bot_cleaner_ids ?? "").split(",").map((x) => Number(x.trim())).filter(Boolean);
      const { data: cls } = ids.length ? await admin.from("cleaners").select("name,phone").eq("active", true).in("id", ids) : { data: [] };
      const out = [];
      for (const x of cls ?? []) if (x.phone) out.push(await infoTo({ name: x.name, phone: normPhone(x.phone) }, monthText(m)));
      return Response.json(out);
    }
    // Uhrzeit-Anfrage wurde von der Reinigung lange nicht bestätigt (aus reply-reminder)
    if (u.searchParams.get("notify") === "time_escalate" && req.method === "POST") {
      const { text } = await req.json();
      const out = [];
      for (const o of owners(c)) out.push(await infoTo(o, String(text)));
      return Response.json(out);
    }
    if (u.searchParams.get("notify") === "reply_reminder" && req.method === "POST") {
      const { booking_id, guest, apartment, hours, message } = await req.json();
      const out = [];
      for (const o of owners(c)) {
      const to = o.phone;
      const r = await graph(`${c.wa_phone_id}/messages`, { messaging_product: "whatsapp", to, type: "template", template: { name: TPL.name, language: { code: "de" },
        components: [{ type: "body", parameters: [o.name || "du", guest || "Ein Gast", short(apartment) || "-", String(hours || 2), String(message || "-").replace(/[\r\n\t]+/g, " ").slice(0, 300)].map((text) => ({ type: "text", text })) }] } });
      if (r.status < 300) await admin.from("wa_bot_state").upsert({ phone: to, context_booking: Number(booking_id) || null, updated_at: new Date().toISOString() });
      out.push(r);
      }
      return Response.json(out);
    }
    return new Response("?", { status: 400 });
  }
  // Nachrichten von Meta
  if (req.method !== "POST") return new Response("ok");
  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
  let p: any; try { p = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  const msgs = (p.entry ?? []).flatMap((e: any) => (e.changes ?? []).flatMap((ch: any) => ch.value?.messages ?? []));
  const work = (async () => {
    for (const m of msgs) {
      const { error: dup } = await admin.from("wa_bot_log").insert({ wamid: m.id, phone: m.from, direction: "in", body: m.text?.body ?? `[${m.type}]` });
      if (dup) continue;
      const me = owners(c).find((o) => o.phone === m.from);
      const cl = me ? null : await cleanerOf(c, m.from);
      if (!me && !cl) continue; // nur Inhaber und freigegebene Reinigungskräfte
      if (m.type !== "text") { await sendText(m.from, "Ich verstehe bisher nur Textnachrichten."); continue; }
      if (me) await handle(me, String(m.text?.body ?? "")); else await handleCleaner(cl!, String(m.text?.body ?? ""));
    }
  })();
  // @ts-ignore EdgeRuntime gibt es in Supabase Edge Functions
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
  return new Response("ok");
});
