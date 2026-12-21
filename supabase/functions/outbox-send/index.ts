// Verschickt fällige Nachrichten aus der Warteschlange (outbox) an Gäste. Läuft jede Minute per pg_cron.
// Aufruf nur mit ?token=<webhook_token aus app_config>.
import { smoobu } from "./smoobu.ts";
import { admin } from "./lib.ts";

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "webhook_token").maybeSingle();
  if (!cfg?.value || u.searchParams.get("token") !== cfg.value) return new Response("forbidden", { status: 403 });
  const now = new Date().toISOString();
  const { data: due } = await admin.from("outbox").select("id,booking_id,body").is("sent_at", null).lte("send_at", now)
    .gte("send_at", new Date(Date.now() - 2 * 864e5).toISOString()).order("send_at").limit(20);
  let n = 0;
  for (const m of due ?? []) {
    // erst als gesendet markieren (nur wenn noch offen), damit nichts doppelt rausgeht
    const { data: claimed } = await admin.from("outbox").update({ sent_at: new Date().toISOString() }).eq("id", m.id).is("sent_at", null).select("id");
    if (!claimed?.length) continue;
    try { await smoobu("POST", `/api/reservations/${m.booking_id}/messages/send-message-to-guest`, undefined, { messageBody: m.body }); n++; }
    catch (e) { await admin.from("outbox").update({ error: String((e as Error).message).slice(0, 300) }).eq("id", m.id); }
  }
  return Response.json({ ok: true, sent: n });
});
