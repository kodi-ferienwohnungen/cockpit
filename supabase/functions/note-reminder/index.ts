// Erinnert Inhaber und Putzfirma per Push an besondere Hinweise: am Tag vor der Anreise ab 10 Uhr (Berlin).
// Läuft stündlich per pg_cron. Geschützt mit ?token=<app_config.webhook_token>.
import { admin, config, notify } from "./lib.ts";

const berlinNow = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
};
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

Deno.serve(async (req) => {
  const c = await config();
  if (new URL(req.url).searchParams.get("token") !== c.webhook_token) return new Response("nein", { status: 403 });
  const now = berlinNow();
  if (now.hour < 10) return Response.json({ skipped: "vor 10 Uhr" });
  // Anreise morgen oder heute (falls der Hinweis erst spät eingetragen wurde)
  const { data: due } = await admin.from("booking_notes").select("*").is("reminded_at", null).gte("arrival", now.date).lte("arrival", addDays(now.date, 1));
  const out = [];
  for (const n of due ?? []) {
    const apt = String(n.apartment ?? "").split("/").pop()!.trim();
    const when = n.arrival === now.date ? "heute" : "morgen";
    await notify(["owner", "cleaning"], `Hinweis ${apt}: Anreise ${when}`, n.note, "./#reinigung");
    await admin.from("booking_notes").update({ reminded_at: new Date().toISOString() }).eq("booking_id", n.booking_id);
    out.push(n.booking_id);
  }
  return Response.json({ reminded: out });
});
