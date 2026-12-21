// WhatsApp-Erinnerung an die Reinigungskräfte: am Vortag ab 18:00 (Berlin) eine Nachricht je zugeteilter Reinigung.
// Aufruf per pg_cron: ?token=<webhook_token>; &dry=1 zeigt nur, was gesendet würde; &to=49...&test=1 schickt eine Testnachricht.
// Braucht Supabase-Secret WHATSAPP_TOKEN und app_config wa_phone_id (Telefonnummer-ID von Meta).
import { smoobu } from "./smoobu.ts";
import { admin } from "./lib.ts";

const STREET: [RegExp, string][] = [[/for[eêè]t/i, "Jürgenohl"], [/soleil/i, "Marktstraße"], [/barr[eèé]t/i, "Schilderstraße"]];
const short = (n?: string) => STREET.find(([r]) => r.test(String(n ?? "")))?.[1] ?? String(n ?? "").split("/").pop()!.trim();
const berlin = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
};
const addDay = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const deDate = (d: string) => `${WD[new Date(d + "T12:00:00Z").getUTCDay()]}, ${d.slice(8, 10)}.${d.slice(5, 7)}.`;
const clean = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
export const phone = (p?: string) => {
  let d = String(p ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1); else if (d.startsWith("00")) d = d.slice(2); else if (d.startsWith("0")) d = "49" + d.slice(1);
  return /^\d{10,15}$/.test(d) ? d : "";
};

const TEMPLATES: Record<string, { text: string; example: string[] }> = {
  reinigung_erinnerung: {
    text: "Hallo {{1}}, kurze Erinnerung an deine Reinigung morgen ({{2}}): {{3}} ab {{4}} Uhr. {{5}} Danke dir! Dein KoDi Team",
    example: ["Diana", "Di, 22.12.", "Schilderstraße", "10:30", "Neue Gäste kommen am selben Tag ab 16:00."],
  },
  zeit_anfrage: {
    text: "Hallo {{1}}, es gibt eine neue Anfrage: Die Gäste in der Wohnung {{2}} möchten den {{3}} am {{4}} ändern, gewünschte Uhrzeit: {{5}}. Bitte im KoDi Cockpit bestätigen oder ablehnen: https://kodi-ferienwohnungen.github.io/cockpit/#reinigung Danke dir! Dein KoDi Team",
    example: ["Serkan", "Marktstraße", "Check-out", "Mi, 23.12.", "12:00 Uhr"],
  },
};

async function cfg(key: string) { return (await admin.from("app_config").select("value").eq("key", key).maybeSingle()).data?.value as string | undefined; }

async function sendWa(to: string, params: string[], template?: string) {
  const token = Deno.env.get("WHATSAPP_TOKEN"), pid = await cfg("wa_phone_id");
  if (!token || !pid) return { ok: false, error: "WHATSAPP_TOKEN oder wa_phone_id fehlt" };
  const r = await fetch(`https://graph.facebook.com/v25.0/${pid}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template: {
      name: template || (await cfg("wa_template")) || "reinigung_erinnerung", language: { code: (await cfg("wa_lang")) || "de" },
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text: clean(text) || "-" })) }] } }),
  });
  const j = await r.json().catch(() => ({}));
  return r.ok ? { ok: true, id: j?.messages?.[0]?.id } : { ok: false, error: JSON.stringify(j?.error ?? j).slice(0, 500) };
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  if (!u.searchParams.get("token") || u.searchParams.get("token") !== (await cfg("webhook_token"))) return new Response("forbidden", { status: 403 });
  const dry = u.searchParams.get("dry") === "1";
  const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });

  // Einmalig: Vorlage bei Meta anlegen (zur Prüfung einreichen). create_template=1 (Erinnerung) oder =zeit_anfrage
  const ct = u.searchParams.get("create_template");
  if (ct && TEMPLATES[ct === "1" ? "reinigung_erinnerung" : ct]) {
    const name = ct === "1" ? "reinigung_erinnerung" : ct, t = TEMPLATES[name];
    const token = Deno.env.get("WHATSAPP_TOKEN"), waba = await cfg("wa_waba_id");
    if (!token || !waba) return json({ ok: false, error: "WHATSAPP_TOKEN oder wa_waba_id fehlt" });
    const r = await fetch(`https://graph.facebook.com/v25.0/${waba}/message_templates`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, language: "de", category: "UTILITY", components: [{ type: "BODY", text: t.text, example: { body_text: [t.example] } }] }),
    });
    return json({ status: r.status, body: await r.json().catch(() => null) });
  }
  if (u.searchParams.get("template_status")) {
    const v = u.searchParams.get("template_status")!, name = v === "1" ? "reinigung_erinnerung" : v;
    const token = Deno.env.get("WHATSAPP_TOKEN"), waba = await cfg("wa_waba_id");
    const r = await fetch(`https://graph.facebook.com/v25.0/${waba}/message_templates?name=${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${token}` } });
    return json({ status: r.status, body: await r.json().catch(() => null) });
  }
  // Neue Zeit-Anfrage eines Gastes: WhatsApp an die hinterlegten Reinigungskräfte (app_config wa_request_cleaner_ids, z. B. "6")
  // Aufruf aus smoobu-webhook: &notify=time_request&apt=<Wohnungsname>&type=checkin|checkout&date=YYYY-MM-DD&time=HH:MM
  if (u.searchParams.get("notify") === "time_request") {
    const ids = String((await cfg("wa_request_cleaner_ids")) ?? "").split(",").map((x) => Number(x.trim())).filter(Boolean);
    if (!ids.length) return json({ ok: true, sent: 0, note: "keine Empfänger" });
    const { data: cl } = await admin.from("cleaners").select("id,name,phone,active").in("id", ids);
    const type = u.searchParams.get("type") === "checkin" ? "Check-in" : "Check-out";
    const d = u.searchParams.get("date") ?? "", t = u.searchParams.get("time") ?? "";
    const out: unknown[] = [];
    for (const c of cl ?? []) {
      const to = phone(c.phone);
      if (!c.active || !to) continue;
      const params = [c.name.split(" ")[0], short(u.searchParams.get("apt") ?? ""), type, /^\d{4}-\d{2}-\d{2}$/.test(d) ? deDate(d) : "-", /^\d{1,2}:\d{2}$/.test(t) ? `${t} Uhr` : "noch offen"];
      out.push({ cleaner: c.name, ...(dry ? { params } : await sendWa(to, params, "zeit_anfrage")) });
    }
    return json({ ok: true, messages: out });
  }
  // Diagnose: lesender Graph-Aufruf, z. B. &graph=me oder &graph=<id>/phone_numbers
  const gp = u.searchParams.get("graph");
  if (gp && /^[\w\/]+$/.test(gp)) {
    const token = Deno.env.get("WHATSAPP_TOKEN");
    const f = u.searchParams.get("fields");
    const r = await fetch(`https://graph.facebook.com/v25.0/${gp}${f ? `?fields=${encodeURIComponent(f)}` : ""}`, { headers: { Authorization: `Bearer ${token}` } });
    return json({ status: r.status, body: await r.json().catch(() => null) });
  }
  // Schnelltest mit Metas Standardvorlage hello_world (en_US)
  if (u.searchParams.get("hello") === "1") {
    const token = Deno.env.get("WHATSAPP_TOKEN"), pid = await cfg("wa_phone_id"), to = phone(u.searchParams.get("to") ?? "");
    const r = await fetch(`https://graph.facebook.com/v25.0/${pid}/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template: { name: "hello_world", language: { code: "en_US" } } }),
    });
    return json({ status: r.status, body: await r.json().catch(() => null) });
  }
  if (u.searchParams.get("test") === "1") {
    const to = phone(u.searchParams.get("to") ?? "");
    if (!to) return json({ ok: false, error: "to fehlt" });
    return json(await sendWa(to, ["Test", deDate(addDay(berlin().date, 1)), "Marktstraße", "10:00", "Das ist eine Testnachricht aus dem KoDi Cockpit."]));
  }

  const now = berlin();
  if (!dry && now.hour < 18) return json({ ok: true, skipped: "vor 18 Uhr" });
  const tomorrow = addDay(now.date, 1);

  const { data: asg } = await admin.from("cleaning_assignments").select("booking_id,cleaner_id,start_time,note");
  if (!asg?.length) return json({ ok: true, sent: 0 });
  const { data: cl } = await admin.from("cleaners").select("id,name,phone,active");
  const cm = new Map((cl ?? []).map((c) => [c.id, c]));
  const r = await smoobu("GET", "/api/reservations", { departureFrom: tomorrow, departureTo: tomorrow, pageSize: "100" });
  const r2 = await smoobu("GET", "/api/reservations", { arrivalFrom: tomorrow, arrivalTo: tomorrow, pageSize: "100" });
  const ok = (b: any) => !b["is-blocked-booking"] && b.type !== "cancellation";
  const deps = (r?.bookings ?? []).filter((b: any) => ok(b) && b.departure === tomorrow);
  const arrs = (r2?.bookings ?? []).filter(ok);
  const { data: notes } = await admin.from("booking_notes").select("booking_id,note").gte("departure", now.date);
  const nm = new Map((notes ?? []).map((n) => [Number(n.booking_id), n.note]));
  const { data: done } = await admin.from("wa_sent").select("booking_id,cleaner_id").eq("ok", true);
  const sentSet = new Set((done ?? []).map((d) => `${d.booking_id}:${d.cleaner_id}`));

  const out: unknown[] = [];
  for (const b of deps) {
    for (const a of asg.filter((x) => Number(x.booking_id) === Number(b.id))) {
      const c = cm.get(a.cleaner_id);
      if (!c?.active || sentSet.has(`${b.id}:${c.id}`)) continue;
      const to = phone(c.phone);
      const next = arrs.find((n: any) => n.apartment?.id === b.apartment?.id);
      const info = [
        next ? `Neue Gäste kommen am selben Tag ab ${next["check-in"] || "16:00"} (${(next.adults ?? 0) + (next.children ?? 0)} ${(next.adults ?? 0) + (next.children ?? 0) === 1 ? "Person" : "Personen"}).` : "",
        a.note || "",
        nm.get(Number(b.id)) ? `Hinweis: ${nm.get(Number(b.id))}` : "",
        next && nm.get(Number(next.id)) ? `Hinweis neue Gäste: ${nm.get(Number(next.id))}` : "",
      ].filter(Boolean).join(" ") || "Keine besonderen Hinweise.";
      const params = [c.name.split(" ")[0], deDate(tomorrow), short(b.apartment?.name), (a.start_time || "10:00").slice(0, 5), info];
      if (dry || !to) { out.push({ cleaner: c.name, to: to || "keine gültige Nummer", params }); continue; }
      const res = await sendWa(to, params);
      await admin.from("wa_sent").upsert({ booking_id: b.id, cleaner_id: c.id, sent_at: new Date().toISOString(), ok: res.ok, error: res.ok ? null : res.error });
      out.push({ cleaner: c.name, ...res });
    }
  }
  return json({ ok: true, dry, tomorrow, messages: out });
});
