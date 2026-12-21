// Einmalig nachsenden: Antwort an den Gast zu einer bereits beantworteten Zeit-Anfrage.
// Aufruf nur mit ?token=<webhook_token aus app_config>&event=<id>. Sendet pro Anfrage höchstens einmal.
import { smoobu } from "./smoobu.ts";
import { admin } from "./lib.ts";

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const { data: cfg } = await admin.from("app_config").select("value").eq("key", "webhook_token").maybeSingle();
  if (!cfg?.value || u.searchParams.get("token") !== cfg.value) return new Response("forbidden", { status: 403 });
  const id = Number(u.searchParams.get("event"));
  const { data: ev } = await admin.from("events").select("*").eq("id", id).eq("kind", "time_request").maybeSingle();
  if (!ev || !["accepted", "declined"].includes(ev.status)) return Response.json({ error: "Anfrage nicht gefunden oder noch offen" }, { status: 404 });
  if (ev.guest_informed_at) return Response.json({ error: "Gast wurde schon informiert", at: ev.guest_informed_at }, { status: 409 });
  const accept = ev.status === "accepted", out = ev.time_type === "checkout", tt = String(ev.requested_time ?? "").padStart(5, "0");
  const d = String((out ? ev.departure : ev.arrival) ?? "").split("-").reverse().join(".");
  const text = accept
    ? (out ? `Gute Nachricht 😊 Du kannst am ${d} gern bis ${tt} Uhr bleiben. Wir wünschen dir noch eine schöne Zeit!` : `Gute Nachricht 😊 Du kannst am ${d} schon ab ${tt} Uhr einchecken. Wir freuen uns auf dich!`)
    : (out ? `Leider klappt ein späterer Check-out diesmal nicht, weil die Wohnung direkt danach gereinigt wird 🙏 Check-out ist wie gewohnt bis 10:00 Uhr. Danke für dein Verständnis!` : `Leider klappt ein früherer Check-in diesmal nicht, weil die Wohnung vorher noch gereinigt wird 🙏 Check-in ist wie gewohnt ab 16:00 Uhr möglich. Wir freuen uns auf dich!`);
  await admin.from("events").update({ guest_informed_at: new Date().toISOString() }).eq("id", id);
  await smoobu("POST", `/api/reservations/${ev.booking_id}/messages/send-message-to-guest`, undefined, { messageBody: text });
  return Response.json({ ok: true, text });
});
