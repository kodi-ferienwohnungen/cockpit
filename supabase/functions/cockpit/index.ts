// Cockpit-API: liefert Belegung, Nachrichten und Reinigungsplan aus Smoobu.
// Nur für angemeldete Nutzer. Rolle steht in app_metadata.role: "owner" (alles) oder "cleaning" (nur Reinigungsplan, ohne Gästedaten).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { smoobu } from "./smoobu.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

type B = Record<string, any>;

async function allBookings(from: string, to: string) {
  const out: B[] = [];
  for (let page = 1; page < 20; page++) {
    const r = await smoobu("GET", "/api/reservations", { departureFrom: from, arrivalTo: to, pageSize: "100", page: String(page) });
    out.push(...(r?.bookings ?? []));
    if (page >= (r?.page_count ?? 1)) break;
  }
  return out;
}

function cleaningPlan(bookings: B[]) {
  const real = bookings.filter((b) => !b["is-blocked-booking"]);
  return real
    .filter((b) => b.departure >= day(-1))
    .map((b) => {
      const next = real
        .filter((n) => n.apartment?.id === b.apartment?.id && n.arrival >= b.departure && n.id !== b.id)
        .sort((x, y) => x.arrival.localeCompare(y.arrival))[0];
      return {
        id: b.id,
        apartment: b.apartment?.name,
        apartmentId: b.apartment?.id,
        date: b.departure,
        checkout: b["check-out"] || "11:00",
        nextArrival: next?.arrival ?? null,
        nextCheckin: next ? next["check-in"] || "15:00" : null,
        sameDay: next?.arrival === b.departure,
        nextGuests: next ? (next.adults ?? 0) + (next.children ?? 0) : null,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return json({ error: "Bitte anmelden" }, 401);
  const role = user.app_metadata?.role ?? "none";
  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "overview";

  try {
    if (role === "cleaning") {
      const bookings = await allBookings(day(-1), day(60));
      return json({ role, cleaning: cleaningPlan(bookings) });
    }
    if (role !== "owner") return json({ error: "Kein Zugriff" }, 403);

    if (action === "overview") {
      const [ap, bookings, threads] = await Promise.all([
        smoobu("GET", "/api/apartments"),
        allBookings(day(-14), day(120)),
        smoobu("GET", "/api/threads", { page_size: "30" }),
      ]);
      return json({ role, apartments: ap?.apartments ?? [], bookings, threads, cleaning: cleaningPlan(bookings) });
    }
    if (action === "messages") {
      const id = url.searchParams.get("booking");
      if (!id || !/^\d+$/.test(id)) return json({ error: "booking fehlt" }, 400);
      const q: Record<string, string> = {};
      const org = url.searchParams.get("onlyRelatedToGuest");
      if (org === "true" || org === "false") q.onlyRelatedToGuest = org;
      return json(await smoobu("GET", `/api/reservations/${id}/messages`, q));
    }
    if (action === "send" && req.method === "POST") {
      const { booking, text } = await req.json();
      if (!/^\d+$/.test(String(booking)) || !text?.trim()) return json({ error: "booking oder text fehlt" }, 400);
      await smoobu("POST", `/api/reservations/${booking}/messages/send-message-to-guest`, undefined, { messageBody: String(text).trim() });
      return json({ ok: true });
    }
    return json({ error: "Unbekannte Aktion" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message) }, 502);
  }
});
