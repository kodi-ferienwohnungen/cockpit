// Erinnert den Inhaber per Push, wenn eine Gastnachricht seit 2 Stunden unbeantwortet ist.
// Läuft alle 10 Minuten per pg_cron. Geschützt mit ?token=<app_config.webhook_token>.
import { smoobu } from "./smoobu.ts";
import { admin, config, notify } from "./lib.ts";

const HOURS = 2;

Deno.serve(async (req) => {
  const c = await config();
  if (new URL(req.url).searchParams.get("token") !== c.webhook_token) return new Response("nein", { status: 403 });
  const now = Date.now();
  const { data: open } = await admin.from("reply_watch").select("*").eq("done", false)
    .lt("received_at", new Date(now - HOURS * 3600e3).toISOString()).gt("received_at", new Date(now - 48 * 3600e3).toISOString())
    .order("received_at");
  const byBooking = new Map<number, any[]>();
  for (const w of open ?? []) byBooking.set(Number(w.booking_id), [...(byBooking.get(Number(w.booking_id)) ?? []), w]);
  const out = [];
  for (const [bookingId, list] of byBooking) {
    const ids = list.map((w) => Number(w.message_id));
    try {
      const r = await smoobu("GET", `/api/reservations/${bookingId}/messages`, { onlyRelatedToGuest: "false" });
      // Beantwortet, wenn nach der ältesten offenen Gastnachricht eine Nachricht von uns kam
      const answered = (r?.messages ?? []).some((x: any) => x.type === 2 && Number(x.id) > Math.min(...ids));
      if (!answered) {
        const w = list[0], h = Math.floor((now - new Date(w.received_at).getTime()) / 3600e3);
        await notify(["owner"], `Bitte antworten: ${w.guest ?? "Gast"}`, `${w.apartment ?? ""}: Gast wartet seit über ${h} Stunden auf eine Antwort.`, "./#posteingang");
        // Zusätzlich per WhatsApp an Daniel (wa-bot); er kann direkt dort antworten
        const msg = (r?.messages ?? []).filter((x: any) => x.type === 1 && ids.includes(Number(x.id))).map((x: any) => String(x.message ?? "")).join(" ").slice(0, 300);
        await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-bot?token=${c.webhook_token}&notify=reply_reminder`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ booking_id: bookingId, guest: w.guest, apartment: w.apartment, hours: h, message: msg }),
        }).then((x) => x.text()).then((t) => console.log("wa", t.slice(0, 200))).catch((e) => console.error("wa failed", (e as Error).message));
      }
      await admin.from("reply_watch").update({ done: true, reminded_at: answered ? null : new Date().toISOString() }).in("message_id", ids);
      out.push({ bookingId, answered });
    } catch (e) {
      out.push({ bookingId, error: String((e as Error).message).slice(0, 200) });
    }
  }
  return Response.json({ checked: out });
});
