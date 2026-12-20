// Automatische Gäste-Nachrichten: Zeitpunkte berechnen und Platzhalter füllen (Zeiten in Europe/Berlin).
type B = Record<string, any>;
export type Tpl = {
  id: number; name: string; trigger: "booking" | "arrival" | "departure"; day_offset: number; send_hour: number | null;
  apartments: number[] | null; channels: string[] | null; subject: string | null; body: string; active: boolean; activated_at: string | null;
};

export const chanKey = (b: B) => b["is-blocked-booking"] ? "blk" : /airbnb/i.test(b.channel?.name) ? "air" : /direct/i.test(b.channel?.name) ? "dir" : /booking/i.test(b.channel?.name) ? "bkg" : "dir";
const short = (n?: string) => String(n ?? "").split("/").pop()!.trim();
const de = (d?: string) => d ? d.slice(0, 10).split("-").reverse().join(".") : "";

// Ortszeit Berlin -> Zeitpunkt
export function berlin(date: string, hour: number, minute = 0) {
  const guess = new Date(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  const b = new Date(guess.toLocaleString("en-US", { timeZone: "Europe/Berlin" }));
  const u = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (b.getTime() - u.getTime()));
}
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export function dueAt(t: Tpl, b: B): Date | null {
  if (t.trigger === "booking") {
    const c = String(b["created-at"] ?? "");
    const m = c.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/);
    return m ? berlin(m[1], Number(m[2]), Number(m[3])) : null;
  }
  const base = t.trigger === "arrival" ? b.arrival : b.departure;
  if (!base) return null;
  return berlin(addDays(base, t.day_offset || 0), t.send_hour ?? 10);
}

export function applies(t: Tpl, b: B) {
  if (b["is-blocked-booking"] || b.type === "cancellation") return false;
  if (t.apartments?.length && !t.apartments.map(Number).includes(Number(b.apartment?.id))) return false;
  if (t.channels?.length && !t.channels.includes(chanKey(b))) return false;
  return true;
}

export function fill(text: string, b: B) {
  const name = String(b["guest-name"] ?? "").trim();
  const first = String(b.firstname ?? "").trim() || name.split(/\s+/)[0] || "";
  const nights = Math.round((Date.parse(b.departure) - Date.parse(b.arrival)) / 864e5);
  const v: Record<string, string> = {
    Vorname: first, Name: name, Wohnung: short(b.apartment?.name), Anreise: de(b.arrival), Abreise: de(b.departure),
    "Nächte": String(nights || ""), Personen: String((b.adults ?? 0) + (b.children ?? 0)),
    Checkin: b["check-in"] || "16:00", Checkout: b["check-out"] || "10:00",
  };
  return text.replace(/\{(Vorname|Name|Wohnung|Anreise|Abreise|Nächte|Personen|Checkin|Checkout)\}/g, (_, k) => v[k] ?? "");
}

// Alle Sendungen im Fenster [from, to]: welche Vorlage an welche Buchung wann
export function schedule(tpls: Tpl[], bookings: B[], from: Date, to: Date) {
  const out: { tpl: Tpl; b: B; due: Date }[] = [];
  for (const t of tpls) for (const b of bookings) {
    if (!applies(t, b)) continue;
    const due = dueAt(t, b);
    if (due && due >= from && due <= to) out.push({ tpl: t, b, due });
  }
  return out.sort((x, y) => x.due.getTime() - y.due.getTime());
}
