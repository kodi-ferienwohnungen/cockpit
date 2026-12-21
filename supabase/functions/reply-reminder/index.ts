// Erinnert den Inhaber per Push, wenn eine Gastnachricht seit 2 Stunden unbeantwortet ist.
// Außerdem: Uhrzeit-Anfragen, die die Reinigung seit 3 Stunden nicht bestätigt hat, an die Inhaber melden.
// Läuft alle 10 Minuten per pg_cron. Geschützt mit ?token=<app_config.webhook_token>.
import { smoobu } from "./smoobu.ts";
import { admin, config, notify } from "./lib.ts";

const HOURS = 2;
const ESC_HOURS = 3; // Uhrzeit-Anfrage unbestätigt -> Inhaber informieren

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
  // Uhrzeit-Anfragen, die die Reinigung seit ESC_HOURS nicht bestätigt hat: Inhaber einmal informieren (nur 8-22 Uhr)
  const hour = Number(new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", hour12: false }).format(new Date()));
  const esc = [];
  if (hour >= 8 && hour < 22) {
    const { data: evs } = await admin.from("events").select("*").eq("kind", "time_request").or("status.is.null,status.eq.open").is("escalated_at", null)
      .lt("created_at", new Date(now - ESC_HOURS * 3600e3).toISOString()).gt("created_at", new Date(now - 7 * 864e5).toISOString());
    const ids = String(c.wa_request_cleaner_ids ?? "").split(",").map((x) => Number(x.trim())).filter(Boolean);
    const { data: cl } = ids.length ? await admin.from("cleaners").select("name").in("id", ids) : { data: [] };
    const who = (cl ?? []).map((x: any) => x.name).join(" / ") || "Die Reinigung";
    for (const ev of evs ?? []) {
      const out = ev.time_type === "checkout";
      const d = String((out ? ev.departure : ev.arrival) ?? "").split("-").reverse().slice(0, 2).join(".");
      const h = Math.floor((now - Date.parse(ev.created_at)) / 3600e3);
      const text = `${who} hat die ${out ? "Check-out" : "Check-in"}-Anfrage für ${ev.apartment ?? "-"} am ${d}.${ev.requested_time ? ` (${ev.requested_time} Uhr)` : ""} seit ${h} Stunden nicht bestätigt. Gast: ${String(ev.guest_message ?? "").slice(0, 200)} Schreib mir einfach "bestätigen" oder "ablehnen", oder kläre es mit ${who}.`;
      await notify(["owner"], `Anfrage unbestätigt: ${ev.apartment ?? ""}`, text, "./#reinigung");
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-bot?token=${c.webhook_token}&notify=time_escalate`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
      }).then((x) => x.text()).then((t) => console.log("esc", t.slice(0, 200))).catch((e) => console.error("esc failed", (e as Error).message));
      await admin.from("events").update({ escalated_at: new Date().toISOString() }).eq("id", ev.id);
      esc.push(ev.id);
    }
  }
  return Response.json({ checked: out, escalated: esc });
});
