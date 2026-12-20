// Versendet die aktiven automatischen Nachrichten an Gäste (über Smoobu). Läuft alle 10 Minuten per pg_cron.
// Geschützt mit ?token=<app_config.webhook_token>. Mit &dry=1 wird nur angezeigt, was fällig wäre.
import { smoobu } from "./smoobu.ts";
import { admin } from "./lib.ts";
import { schedule, fill, type Tpl } from "./auto.ts";

const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const { data: c } = await admin.from("app_config").select("value").eq("key", "webhook_token").maybeSingle();
  if (!u.searchParams.get("token") || u.searchParams.get("token") !== c?.value) return new Response("nein", { status: 403 });
  const dry = u.searchParams.get("dry") === "1";

  const { data: tpls } = await admin.from("msg_templates").select("*").eq("active", true);
  if (!tpls?.length) return Response.json({ due: 0 });
  const bookings: Record<string, any>[] = [];
  for (let page = 1; page < 20; page++) {
    const r = await smoobu("GET", "/api/reservations", { departureFrom: day(-3), arrivalTo: day(400), pageSize: "100", page: String(page) });
    bookings.push(...(r?.bookings ?? []));
    if (page >= (r?.page_count ?? 1)) break;
  }
  const now = new Date();
  // Verpasste Nachrichten werden höchstens 36 Stunden nachgeholt, und nie vor dem Einschalten der Vorlage
  const items = schedule(tpls as Tpl[], bookings, new Date(now.getTime() - 36 * 3600e3), now)
    .filter((i) => !i.tpl.activated_at || i.due >= new Date(i.tpl.activated_at));
  const { data: sent } = await admin.from("msg_sent").select("template_id,booking_id");
  const done = new Set((sent ?? []).map((s) => `${s.template_id}:${s.booking_id}`));
  const todo = items.filter((i) => !done.has(`${i.tpl.id}:${i.b.id}`));
  if (dry) return Response.json({ due: todo.map((i) => ({ tpl: i.tpl.name, booking: i.b.id, due: i.due })) });

  const res = [];
  for (const i of todo) {
    // Erst eintragen (verhindert doppelten Versand), dann senden
    const { error } = await admin.from("msg_sent").insert({ template_id: i.tpl.id, booking_id: i.b.id });
    if (error) continue;
    try {
      const body: Record<string, string> = { messageBody: fill(i.tpl.body, i.b).trim() };
      if (i.tpl.subject) body.subject = fill(i.tpl.subject, i.b);
      await smoobu("POST", `/api/reservations/${i.b.id}/messages/send-message-to-guest`, undefined, body);
      res.push({ tpl: i.tpl.name, booking: i.b.id, ok: true });
    } catch (e) {
      await admin.from("msg_sent").update({ ok: false, error: String((e as Error).message).slice(0, 300) }).eq("template_id", i.tpl.id).eq("booking_id", i.b.id);
      res.push({ tpl: i.tpl.name, booking: i.b.id, ok: false });
    }
  }
  return Response.json({ sent: res });
});
