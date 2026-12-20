// Persönlicher Kalender (iCal-Abo) für eine Reinigungskraft: ?t=<token aus Tabelle cleaners>.
// Enthält nur die ihr zugeteilten Reinigungen, ohne Gästenamen.
import { smoobu } from "./smoobu.ts";
import { admin } from "./lib.ts";

const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const prev = (d: string) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
// Die Putzfirma kennt die Wohnungen unter den Straßennamen
const STREET: [RegExp, string][] = [[/for[eêè]t/i, "Jürgenohl"], [/soleil/i, "Marktstraße"], [/barr[eèé]t/i, "Schilderstraße"]];
const short = (n?: string) => STREET.find(([r]) => r.test(String(n ?? "")))?.[1] ?? String(n ?? "").split("/").pop()!.trim();
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

// Ortszeit Europe/Berlin -> UTC im iCal-Format
function utc(date: string, time: string) {
  const [h, m] = (time || "10:00").split(":").map(Number);
  const guess = new Date(`${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  const berlin = new Date(guess.toLocaleString("en-US", { timeZone: "Europe/Berlin" }));
  const asUtc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  const real = new Date(guess.getTime() - (berlin.getTime() - asUtc.getTime()));
  return real.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

Deno.serve(async (req) => {
  const t = new URL(req.url).searchParams.get("t") ?? "";
  if (!/^[0-9a-f]{20,}$/.test(t)) return new Response("not found", { status: 404 });
  const { data: c } = await admin.from("cleaners").select("id,name,active").eq("token", t).maybeSingle();
  if (!c || !c.active) return new Response("not found", { status: 404 });
  const { data: asg } = await admin.from("cleaning_assignments").select("booking_id,note,start_time").eq("cleaner_id", c.id);
  const mine = new Map((asg ?? []).map((a) => [Number(a.booking_id), a]));

  const bookings: Record<string, any>[] = [];
  for (let page = 1; page < 10; page++) {
    const r = await smoobu("GET", "/api/reservations", { departureFrom: day(-14), arrivalTo: day(120), pageSize: "100", page: String(page) });
    bookings.push(...(r?.bookings ?? []));
    if (page >= (r?.page_count ?? 1)) break;
  }
  const real = bookings.filter((b) => !b["is-blocked-booking"] && b.type !== "cancellation");
  const { data: notes } = await admin.from("booking_notes").select("booking_id,note").gte("departure", day(-14));
  const nm = new Map((notes ?? []).map((n) => [Number(n.booking_id), n.note]));
  const now = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const ev = real.filter((b) => mine.has(Number(b.id))).map((b) => {
    const next = real.filter((n) => n.apartment?.id === b.apartment?.id && n.arrival >= b.departure && n.id !== b.id).sort((x, y) => x.arrival.localeCompare(y.arrival))[0];
    const same = next?.arrival === b.departure;
    const out = b["check-out"] || "10:00", start = mine.get(Number(b.id))?.start_time || out, end = same ? (next["check-in"] || "16:00") : "16:00";
    const endT = end > start ? end : `${String(Math.min(23, Number(start.slice(0, 2)) + 3)).padStart(2, "0")}:${start.slice(3)}`;
    const guests = next ? (next.adults ?? 0) + (next.children ?? 0) : null;
    const desc = [
      `Reinigung ab ${start}`, `Abreise der Gäste bis ${out}`,
      next ? (same ? `Neue Gäste heute ab ${next["check-in"] || "16:00"}` : `Nächste Anreise ${next.arrival.split("-").reverse().join(".")}`) + ` (${guests} Personen)` : "Danach keine Buchung",
      mine.get(Number(b.id))?.note || "",
      nm.get(Number(b.id)) ? `Hinweis (abreisende Gäste): ${nm.get(Number(b.id))}` : "",
      next && nm.get(Number(next.id)) ? `Hinweis (neue Gäste): ${nm.get(Number(next.id))}` : "",
    ].filter(Boolean).join("\n");
    return ["BEGIN:VEVENT", `UID:kodi-clean-${b.id}@kodi-cockpit`, `DTSTAMP:${now}`, `DTSTART:${utc(b.departure, start)}`, `DTEND:${utc(b.departure, endT)}`,
      `SUMMARY:${esc(`${same ? "EILIG: " : ""}${nm.get(Number(b.id)) || (next && nm.get(Number(next.id))) ? "⚠️ " : ""}Reinigung ${short(b.apartment?.name)}`)}`, `DESCRIPTION:${esc(desc)}`, `LOCATION:${esc(short(b.apartment?.name))}`,
      // Erinnerung am Vorabend um 18 Uhr
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(`Morgen: ${same ? "EILIG: " : ""}Reinigung ${short(b.apartment?.name)} ab ${start}`)}`, `TRIGGER;VALUE=DATE-TIME:${utc(prev(b.departure), "18:00")}`, "END:VALARM", "END:VEVENT"].join("\r\n");
  });
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//KoDi Cockpit//Reinigung//DE", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(`KoDi Reinigung (${c.name})`)}`, "X-WR-TIMEZONE:Europe/Berlin", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H", ...ev, "END:VCALENDAR"].join("\r\n");
  return new Response(ics, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
});
