// WhatsApp-Assistent für den Inhaber: Daniel schreibt der KoDi-Nummer, die KI erledigt Aufgaben im Cockpit.
// GET  = Webhook-Prüfung durch Meta (hub.verify_token = app_config wa_verify_token).
// POST = Nachrichten von Meta, geprüft per X-Hub-Signature-256 (Secret WHATSAPP_APP_SECRET).
// POST ?token=<webhook_token>&notify=reply_reminder = Erinnerung an Daniel senden (aus reply-reminder).
// GET  ?token=<webhook_token>&setup=1 = Messaging-Konto für Webhooks der App abonnieren; &create_template=1 = Vorlage einreichen.
// Befehle werden nur von app_config wa_owner_phone angenommen. Vor jedem Versand an Gäste fragt der Assistent nach.
import { smoobu } from "./smoobu.ts";
import { admin, config, notify, claudeJson } from "./lib.ts";

const G = "https://graph.facebook.com/v25.0";
const enc = new TextEncoder();
const short = (n?: string) => String(n ?? "").split("/").pop()!.trim();
const de = (d?: string) => String(d ?? "").slice(5, 10).split("-").reverse().join(".") + ".";
const YES = /^\s*(ok(ay)?|ja|jo|jep|passt|senden|schick( es| so)?( ab)?|mach( das)?|go|👍|✅)\W*$/i;
const NO = /^\s*(nein|nee|stop|stopp|abbrechen|lass( es)?|❌)\W*$/i;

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
async function execute(p: Record<string, any>) {
  if (p.type === "send_guest") {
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
  return "Nichts zu tun.";
}

const preview = (p: Record<string, any>) =>
  `${p.type === "time_answer" ? (p.accept ? `Ich bestätige ${p.label} ${p.time} Uhr für ${p.guest} (${p.apt}) und schreibe:` : `Ich lehne ${p.label} für ${p.guest} (${p.apt}) ab und schreibe:`) : `Ich schicke an ${p.guest} (${p.apt}):`}\n\n${p.text}\n\nPasst das? Antworte mit *ok*, oder schreib, was ich ändern soll.`;

type Plan = { action: "send_guest" | "suggest" | "time_answer" | "confirm" | "cancel" | "info"; booking_id: string; event_id: string; accept: boolean; time: string; text: string; hint: string; reply: string };

async function handle(from: string, text: string) {
  const c = await config();
  const { data: st } = await admin.from("wa_bot_state").select("*").eq("phone", from).maybeSingle();
  const pending = st?.pending as Record<string, any> | null;
  const save = (o: Record<string, unknown>) => admin.from("wa_bot_state").upsert({ phone: from, updated_at: new Date().toISOString(), pending: st?.pending ?? null, context_booking: st?.context_booking ?? null, ...o });
  try {
    if (pending && YES.test(text)) { await save({ pending: null }); return await sendText(from, await execute(pending)); }
    if (pending && NO.test(text)) { await save({ pending: null }); return await sendText(from, "Okay, abgebrochen. Es wurde nichts verschickt."); }

    const [chats, evs, hist] = await Promise.all([
      openChats(),
      admin.from("events").select("id,booking_id,apartment,time_type,requested_time,guest_message,arrival,departure,status").eq("kind", "time_request").or("status.is.null,status.eq.open").gte("created_at", new Date(Date.now() - 14 * 864e5).toISOString()).then((r) => r.data ?? []),
      admin.from("wa_bot_log").select("direction,body").eq("phone", from).order("id", { ascending: false }).limit(8).then((r) => (r.data ?? []).reverse()),
    ]);
    const plan = await claudeJson<Plan>(
      "Du bist der WhatsApp-Assistent von Daniel, dem Gastgeber der Ferienwohnungen KoDi / Wohlfühl Oase in Goslar. Daniel gibt dir kurze Befehle. Wähle genau eine Aktion:\n" +
        "- send_guest: Daniel sagt, was einem Gast geantwortet werden soll. Formuliere den fertigen Text an den Gast (Sprache und Du/Sie wie der Gast, herzlich, locker, passendes Emoji, keine Signatur, nichts erfinden) in text.\n" +
        "- suggest: Daniel will einen Vorschlag der KI für einen Gast (z. B. 'Vorschlag', 'antworte du'). Optionaler Inhalt in hint.\n" +
        "- time_answer: Daniel bestätigt oder lehnt eine offene Check-in/Check-out-Anfrage ab. event_id, accept, time (HH:MM), und text = Nachricht an den Gast.\n" +
        "- confirm / cancel: Daniel bestätigt oder verwirft die vorgeschlagene Aktion.\n" +
        "- info: alles andere (Fragen zu offenen Nachrichten oder Anfragen, Unklarheiten). Antworte in reply kurz auf Deutsch.\n" +
        "booking_id muss aus den offenen Unterhaltungen oder dem Kontext stammen. Ist unklar, welcher Gast gemeint ist, nimm info und frag nach. Wenn eine vorgeschlagene Aktion offen ist und Daniel Änderungen wünscht, erzeuge dieselbe Aktion neu mit geändertem Text.",
      `Offene Gäste-Unterhaltungen: ${JSON.stringify(chats)}\nOffene Zeit-Anfragen: ${JSON.stringify(evs)}\nZuletzt erwähnte Buchung: ${st?.context_booking ?? "keine"}\nVorgeschlagene, noch nicht bestätigte Aktion: ${JSON.stringify(pending)}\nBisheriger Chat: ${JSON.stringify(hist)}\n\nNeue Nachricht von Daniel: ${text}`,
      {
        type: "object", additionalProperties: false,
        properties: {
          action: { type: "string", enum: ["send_guest", "suggest", "time_answer", "confirm", "cancel", "info"] },
          booking_id: { type: "string" }, event_id: { type: "string" }, accept: { type: "boolean" }, time: { type: "string" },
          text: { type: "string" }, hint: { type: "string" }, reply: { type: "string" },
        },
        required: ["action", "booking_id", "event_id", "accept", "time", "text", "hint", "reply"],
      }, "medium");
    if (!plan) return await sendText(from, "Die KI ist gerade nicht erreichbar. Bitte im Cockpit antworten: https://kodi-ferienwohnungen.github.io/cockpit/");

    if (plan.action === "confirm") {
      if (!pending) return await sendText(from, "Es gibt gerade nichts zu bestätigen.");
      await save({ pending: null }); return await sendText(from, await execute(pending));
    }
    if (plan.action === "cancel") { await save({ pending: null }); return await sendText(from, "Okay, abgebrochen. Es wurde nichts verschickt."); }
    if (plan.action === "info") return await sendText(from, plan.reply || "Wie kann ich helfen?");

    const bid = Number(plan.booking_id || (plan.action === "time_answer" ? 0 : st?.context_booking));
    if (plan.action === "time_answer") {
      const ev = evs.find((e: any) => String(e.id) === plan.event_id);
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
    await save({ pending: p, context_booking: bid });
    return await sendText(from, preview(p));
  } catch (e) {
    console.error("bot", (e as Error).message);
    return await sendText(from, `Da ist etwas schiefgegangen (${String((e as Error).message).slice(0, 120)}). Es wurde nichts verschickt.`);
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
    if (u.searchParams.get("create_template") === "1") {
      return Response.json(await graph(`${c.wa_waba_id}/message_templates`, { name: TPL.name, language: "de", category: "UTILITY", components: [{ type: "BODY", text: TPL.text, example: { body_text: [TPL.example] } }] }));
    }
    if (u.searchParams.get("template_status") === "1") return Response.json(await graph(`${c.wa_waba_id}/message_templates?name=${TPL.name}`));
    if (u.searchParams.get("notify") === "reply_reminder" && req.method === "POST") {
      const { booking_id, guest, apartment, hours, message } = await req.json();
      const to = c.wa_owner_phone;
      const r = await graph(`${c.wa_phone_id}/messages`, { messaging_product: "whatsapp", to, type: "template", template: { name: TPL.name, language: { code: "de" },
        components: [{ type: "body", parameters: ["Daniel", guest || "Ein Gast", short(apartment) || "-", String(hours || 2), String(message || "-").replace(/[\r\n\t]+/g, " ").slice(0, 300)].map((text) => ({ type: "text", text })) }] } });
      if (r.status < 300) await admin.from("wa_bot_state").upsert({ phone: to, context_booking: Number(booking_id) || null, updated_at: new Date().toISOString() });
      return Response.json(r);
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
      if (m.from !== c.wa_owner_phone) continue; // nur der Inhaber darf Befehle geben
      if (m.type !== "text") { await sendText(m.from, "Ich verstehe bisher nur Textnachrichten."); continue; }
      await handle(m.from, String(m.text?.body ?? ""));
    }
  })();
  // @ts-ignore EdgeRuntime gibt es in Supabase Edge Functions
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
  return new Response("ok");
});
