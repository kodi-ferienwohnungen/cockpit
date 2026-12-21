// Cockpit-API: liefert Belegung, Nachrichten und Reinigungsplan aus Smoobu.
// Nur für angemeldete Nutzer. Rolle steht in app_metadata.role: "owner" (alles) oder "cleaning" (Reinigungsplan und Kalender mit Namen und Personenzahl, ohne Preise und Kontaktdaten).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { smoobu } from "./smoobu.ts";
import { admin, roleOf, notify, claudeJson } from "./lib.ts";
import { schedule, type Tpl } from "./auto.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

type B = Record<string, any>;

// Smoobu-Kanäle dieses Kontos: eigene Buchungen ("Direct booking") und reine Sperren ("Blocked channel")
const CH_DIRECT = 6118767, CH_BLOCKED = 6118757;
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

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
        nextId: next?.id ?? null,
        apartment: b.apartment?.name,
        apartmentId: b.apartment?.id,
        date: b.departure,
        checkout: b["check-out"] || "10:00",
        nextArrival: next?.arrival ?? null,
        nextCheckin: next ? next["check-in"] || "16:00" : null,
        sameDay: next?.arrival === b.departure,
        nextGuests: next ? (next.adults ?? 0) + (next.children ?? 0) : null,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Zuteilung der Reinigungskräfte an die Reinigungen hängen
async function withAssignments(plan: ReturnType<typeof cleaningPlan>) {
  const ids = plan.map((c) => c.id);
  const { data } = ids.length ? await admin.from("cleaning_assignments").select("booking_id,cleaner_id,note,start_time").in("booking_id", ids) : { data: [] };
  const m = new Map((data ?? []).map((a) => [Number(a.booking_id), a]));
  // Besondere Hinweise: zu den abreisenden und zu den nächsten Gästen
  const nids = [...ids, ...plan.map((c) => c.nextId).filter(Boolean)];
  const { data: notes } = nids.length ? await admin.from("booking_notes").select("booking_id,note").in("booking_id", nids) : { data: [] };
  const nm = new Map((notes ?? []).map((n) => [Number(n.booking_id), n.note]));
  return plan.map((c) => ({ ...c, cleanerId: m.get(Number(c.id))?.cleaner_id ?? null, cleanNote: m.get(Number(c.id))?.note ?? "", cleanStart: m.get(Number(c.id))?.start_time ?? null,
    hint: nm.get(Number(c.id)) ?? null, nextHint: c.nextId ? nm.get(Number(c.nextId)) ?? null : null }));
}

// Smoobu-Zeit "YYYY-MM-DD HH:MM:SS" (deutsche Zeit) in Millisekunden
function berlinMs(v: unknown): number {
  const s = String(v ?? "").replace(" ", "T"); if (!s) return 0;
  const guess = new Date(s + "Z").getTime(); if (isNaN(guess)) return 0;
  const off = new Date(guess).toLocaleString("en-US", { timeZone: "Europe/Berlin", timeZoneName: "shortOffset" }).match(/GMT([+-]\d+)/);
  return guess - (off ? Number(off[1]) : 1) * 36e5;
}
// Buchungen mit Gastnachrichten, die nach dem letzten Öffnen kamen (30 Tage)
async function unreadIds(): Promise<number[]> {
  const { data: gm } = await admin.from("guest_messages").select("booking_id,created_at").gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString());
  const ids = [...new Set((gm ?? []).map((g) => Number(g.booking_id)))]; if (!ids.length) return [];
  const { data: seen } = await admin.from("inbox_seen").select("booking_id,seen_at").in("booking_id", ids);
  const sm = new Map((seen ?? []).map((x) => [Number(x.booking_id), new Date(x.seen_at).getTime()]));
  return ids.filter((id) => (gm ?? []).some((g) => Number(g.booking_id) === id && new Date(g.created_at).getTime() > (sm.get(id) ?? 0)));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return json({ error: "Bitte anmelden" }, 401);
  const role = await roleOf(user);
  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "overview";

  try {
    // Geräte für Push-Benachrichtigungen anmelden (alle Rollen)
    if (action === "subscribe" && req.method === "POST") {
      if (role === "none") return json({ error: "Kein Zugriff" }, 403);
      const sub = await req.json();
      if (!sub?.endpoint) return json({ error: "subscription fehlt" }, 400);
      await admin.from("push_subscriptions").upsert({ endpoint: sub.endpoint, user_id: user.id, role, subscription: sub });
      return json({ ok: true });
    }
    // Ereignisse und Anfragen (Putzfirma und Inhaber)
    if (action === "events") {
      if (role === "none") return json({ error: "Kein Zugriff" }, 403);
      const { data } = await admin.from("events").select("id,created_at,kind,apartment,arrival,departure,guests,time_type,requested_time,guest_message,status,answer_note,answered_at")
        .gte("created_at", new Date(Date.now() - 21 * 864e5).toISOString()).order("created_at", { ascending: false }).limit(100);
      return json({ role, events: data ?? [] });
    }
    // Putzfirma (oder Inhaber) beantwortet eine Zeit-Anfrage
    if (action === "answer" && req.method === "POST") {
      if (role === "none") return json({ error: "Kein Zugriff" }, 403);
      const { id, accept, time, note } = await req.json();
      const { data: ev } = await admin.from("events").select("*").eq("id", id).eq("kind", "time_request").maybeSingle();
      if (!ev) return json({ error: "Anfrage nicht gefunden" }, 404);
      const t = String(time || ev.requested_time || "");
      if (accept && !/^\d{1,2}:\d{2}$/.test(t)) return json({ error: "Bitte eine Uhrzeit angeben (z. B. 14:00)" }, 400);
      if (accept) {
        const field = ev.time_type === "checkout" ? "departureTime" : "arrivalTime";
        await smoobu("PUT", `/api/reservations/${ev.booking_id}`, undefined, { [field]: t.padStart(5, "0") });
      }
      await admin.from("events").update({ status: accept ? "accepted" : "declined", requested_time: accept ? t : ev.requested_time, answer_note: note ?? null, answered_at: new Date().toISOString() }).eq("id", id);
      const label = ev.time_type === "checkout" ? "Check-out" : "Check-in";
      // Gast automatisch informieren (lockerer Ton, ohne Vornamen)
      const tt = t.padStart(5, "0"), out = ev.time_type === "checkout";
      const d = String((out ? ev.departure : ev.arrival) ?? "").slice(5).split("-").reverse().join(".") + ".";
      const guestText = accept
        ? (out ? `Gute Nachricht 😊 Du kannst am ${d} gern bis ${tt} Uhr bleiben. Wir wünschen dir noch eine schöne Zeit!` : `Gute Nachricht 😊 Du kannst am ${d} schon ab ${tt} Uhr einchecken. Wir freuen uns auf dich!`)
        : (out ? `Leider klappt ein späterer Check-out diesmal nicht, weil die Wohnung direkt danach gereinigt wird 🙏 Check-out ist wie gewohnt bis 10:00 Uhr. Danke für dein Verständnis!` : `Leider klappt ein früherer Check-in diesmal nicht, weil die Wohnung vorher noch gereinigt wird 🙏 Check-in ist wie gewohnt ab 16:00 Uhr möglich. Wir freuen uns auf dich!`);
      let sent = false;
      // nach 10 Minuten senden (Warteschlange, verschickt von outbox-send)
      const { error: qe } = await admin.from("outbox").insert({ booking_id: ev.booking_id, body: guestText, source: `time_answer:${ev.id}`, send_at: new Date(Date.now() + 10 * 60e3).toISOString() });
      if (!qe) { sent = true; await admin.from("events").update({ guest_informed_at: new Date().toISOString() }).eq("id", id); } else console.error("queue failed", qe.message);
      await notify(["owner"], `${label} ${accept ? "bestätigt" : "abgelehnt"}: ${ev.apartment}`,
        (accept ? `Neue Zeit ${t} ist in Smoobu eingetragen.` : `Putzfirma: passt nicht${note ? " (" + note + ")" : ""}.`) + (sent ? " Der Gast bekommt in 10 Minuten automatisch eine Antwort." : " Bitte dem Gast antworten (automatische Antwort hat nicht geklappt)."), "./#posteingang");
      return json({ ok: true, guestInformed: sent });
    }
    // Team der Putzfirma: Reinigungskräfte verwalten und zuteilen (Putzfirma und Inhaber)
    if (action.startsWith("team") || action === "assign") {
      if (role !== "cleaning" && role !== "owner") return json({ error: "Kein Zugriff" }, 403);
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/cleaning-ics?t=`;
      if (action === "team") {
        const { data } = await admin.from("cleaners").select("id,name,phone,token").eq("active", true).order("name");
        return json({ cleaners: (data ?? []).map((c) => ({ id: c.id, name: c.name, phone: c.phone, ics: base + c.token })) });
      }
      const body = await req.json().catch(() => ({}));
      if (action === "team_add" && req.method === "POST") {
        const name = String(body.name ?? "").trim().slice(0, 60);
        if (!name) return json({ error: "Bitte einen Namen eingeben" }, 400);
        const { error } = await admin.from("cleaners").insert({ name, phone: String(body.phone ?? "").trim().slice(0, 40) || null });
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }
      if (action === "team_remove" && req.method === "POST") {
        await admin.from("cleaners").update({ active: false }).eq("id", Number(body.id));
        await admin.from("cleaning_assignments").update({ cleaner_id: null }).eq("cleaner_id", Number(body.id));
        return json({ ok: true });
      }
      if (action === "assign" && req.method === "POST") {
        const bid = Number(body.booking_id);
        if (!bid) return json({ error: "booking_id fehlt" }, 400);
        await admin.from("cleaning_assignments").upsert({ booking_id: bid, cleaner_id: body.cleaner_id ? Number(body.cleaner_id) : null, note: body.note ?? null,
          ...("start_time" in body ? { start_time: /^\d{2}:\d{2}$/.test(String(body.start_time ?? "")) ? body.start_time : null } : {}), updated_at: new Date().toISOString() });
        return json({ ok: true });
      }
      return json({ error: "Unbekannte Aktion" }, 400);
    }
    if (role === "cleaning") {
      // Putzfirma: Reinigungsplan und Belegungskalender mit Namen und Personenzahl, aber ohne Preise und Kontaktdaten
      const [ap, bookings] = await Promise.all([smoobu("GET", "/api/apartments"), allBookings(day(-14), day(190))]);
      const cal = bookings.filter((b) => b.type !== "cancellation").map((b) => ({
        id: b.id, "guest-name": b["guest-name"] ?? null, arrival: b.arrival, departure: b.departure, "check-in": b["check-in"] || null, "check-out": b["check-out"] || null,
        adults: b.adults ?? 0, children: b.children ?? 0, "is-blocked-booking": !!b["is-blocked-booking"],
        apartment: { id: b.apartment?.id, name: b.apartment?.name }, channel: { name: b.channel?.name },
      }));
      const apartments = (ap?.apartments ?? []).map((a: any) => ({ id: a.id, name: a.name }));
      return json({ role, apartments, bookings: cal, cleaning: await withAssignments(cleaningPlan(bookings).filter((c) => c.date <= day(60))) });
    }
    if (role !== "owner") return json({ error: "Kein Zugriff" }, 403);

    if (action === "overview") {
      const [ap, bookings, threads] = await Promise.all([
        smoobu("GET", "/api/apartments"),
        allBookings(day(-14), day(190)),
        smoobu("GET", "/api/threads", { page_size: "30" }),
      ]);
      const { data: notes } = await admin.from("booking_notes").select("booking_id,note,updated_at").gte("departure", day(-14));
      return json({ role, apartments: ap?.apartments ?? [], bookings, threads, notes: notes ?? [], unread: await unreadIds(), cleaning: await withAssignments(cleaningPlan(bookings)) });
    }
    // Besonderer Hinweis zu einer Buchung: speichern, Putzfirma sofort per Push informieren
    if (action === "note_save" && req.method === "POST") {
      const { booking_id, note } = await req.json();
      if (!/^\d+$/.test(String(booking_id))) return json({ error: "booking_id fehlt" }, 400);
      const text = String(note ?? "").trim().slice(0, 1000);
      if (!text) { await admin.from("booking_notes").delete().eq("booking_id", Number(booking_id)); return json({ ok: true, deleted: true }); }
      const b = await smoobu("GET", `/api/reservations/${booking_id}`);
      const { data: old } = await admin.from("booking_notes").select("note").eq("booking_id", Number(booking_id)).maybeSingle();
      await admin.from("booking_notes").upsert({ booking_id: Number(booking_id), apartment: b?.apartment?.name ?? null, apartment_id: b?.apartment?.id ?? null, guest: b?.["guest-name"] ?? null,
        arrival: b?.arrival ?? null, departure: b?.departure ?? null, note: text, updated_at: new Date().toISOString(), ...(old?.note !== text ? { reminded_at: null } : {}) });
      if (old?.note !== text) {
        const apt = String(b?.apartment?.name ?? "").split("/").pop()!.trim(), d = String(b?.arrival ?? "").split("-").reverse().join(".");
        await notify(["cleaning"], `Hinweis ${apt}, Anreise ${d}`, text, "./#reinigung");
      }
      return json({ ok: true });
    }
    if (action === "revenue") {
      const y = Number(url.searchParams.get("year"));
      if (!(y >= 2015 && y <= 2100)) return json({ error: "year fehlt" }, 400);
      const bookings = await allBookings(`${y}-01-01`, `${y}-12-31`);
      const slim = bookings
        .filter((b: any) => b.type !== "cancellation" && !b["is-blocked-booking"] && String(b.departure).startsWith(String(y)))
        .map((b: any) => ({ id: b.id, arrival: b.arrival, departure: b.departure, price: b.price, "commission-included": b["commission-included"], apartment: { id: b.apartment?.id }, channel: { name: b.channel?.name } }));
      const { data: st } = await admin.from("app_config").select("key,value").in("key", ["smoobu_monthly", "cleaning_cost"]);
      const cv = (k: string) => Number((st ?? []).find((r) => r.key === k)?.value ?? 0) || 0;
      // Aufenthalte, die das Jahr berühren (für die Auslastung, auch über den Jahreswechsel)
      const stays = bookings.filter((b: any) => b.type !== "cancellation" && !b["is-blocked-booking"]).map((b: any) => ({ a: b.apartment?.id, from: b.arrival, to: b.departure }));
      // Mehraufwand der Reinigung (von der Putzfirma per WhatsApp eingetragen)
      const { data: extras } = await admin.from("cleaning_extras").select("id,booking_id,apartment,cleaning_date,amount,reason,created_by").gte("cleaning_date", `${y}-01-01`).lte("cleaning_date", `${y}-12-31`).order("cleaning_date");
      return json({ year: y, bookings: slim, stays, smoobuMonthly: cv("smoobu_monthly"), cleaningCost: cv("cleaning_cost"), extras: extras ?? [] });
    }
    // Einstellung: monatliche Smoobu-Kosten (für das Ergebnis im Umsatz)
    if (action === "setting" && req.method === "POST") {
      const { key, value } = await req.json();
      if (key !== "smoobu_monthly" && key !== "cleaning_cost") return json({ error: "Unbekannte Einstellung" }, 400);
      const v = Math.max(0, Math.min(10000, Number(value) || 0));
      await admin.from("app_config").upsert({ key, value: String(v) });
      return json({ ok: true, value: v });
    }
    if (action === "messages") {
      const id = url.searchParams.get("booking");
      if (!id || !/^\d+$/.test(id)) return json({ error: "booking fehlt" }, 400);
      const q: Record<string, string> = {};
      const org = url.searchParams.get("onlyRelatedToGuest");
      if (org === "true" || org === "false") q.onlyRelatedToGuest = org;
      const res = await smoobu("GET", `/api/reservations/${id}/messages`, q);
      // Unterhaltung gilt als gelesen, sobald sie geöffnet wurde
      await admin.from("inbox_seen").upsert({ booking_id: Number(id), seen_at: new Date().toISOString() });
      return json(res);
    }
    // Einmalig: Gastnachrichten der letzten 7 Tage nachtragen, auf die noch keine Antwort folgte
    if (action === "unread_backfill" && req.method === "POST") {
      const th = await smoobu("GET", "/api/threads", { page_size: "30" });
      const since = Date.now() - 7 * 864e5; let n = 0;
      for (const t of th?.threads ?? []) {
        const id = t.booking?.id; if (!id || berlinMs(t.latest_message?.created_at) < since) continue;
        const ms = (await smoobu("GET", `/api/reservations/${id}/messages`, { onlyRelatedToGuest: "false" }))?.messages ?? [];
        const lastHost = Math.max(0, ...ms.filter((x: any) => x.type === 2).map((x: any) => Number(x.id)));
        const rows = ms.filter((x: any) => x.type === 1 && Number(x.id) > lastHost && berlinMs(x.createdAt) >= since)
          .map((x: any) => ({ message_id: x.id, booking_id: Number(id), created_at: new Date(berlinMs(x.createdAt)).toISOString() }));
        if (rows.length) { await admin.from("guest_messages").upsert(rows); n += rows.length; }
      }
      return json({ ok: true, inserted: n, unread: await unreadIds() });
    }
    if (action === "suggest" && req.method === "POST") {
      const { booking } = await req.json();
      if (!/^\d+$/.test(String(booking))) return json({ error: "booking fehlt" }, 400);
      const [m, b] = await Promise.all([
        smoobu("GET", `/api/reservations/${booking}/messages`, { onlyRelatedToGuest: "false" }),
        smoobu("GET", `/api/reservations/${booking}`),
      ]);
      const conv = (m?.messages ?? []).slice(-12).map((x: any) => `${x.type === 2 ? "Gastgeber" : "Gast"}: ${String(x.message ?? "").slice(0, 1500)}`).join("\n\n");
      const r = await claudeJson<{ reply: string }>(
        "Du bist der freundliche Gastgeber der Ferienwohnungen 'Wohlfühl Oase' in Goslar (Harz). Schreibe eine kurze, herzliche Antwort auf die letzte Gastnachricht, in der Sprache des Gastes, per Du oder Sie wie der Gast. " +
          "Erfinde keine Fakten (Codes, Preise, Adressen, Zusagen zu Zeiten). Wenn eine Info fehlt, schreibe, dass du dich kümmerst und dich meldest. Keine Signatur mit Namen.",
        `Buchung: ${b?.apartment?.name ?? ""}, ${b?.arrival} bis ${b?.departure}, ${(b?.adults ?? 0) + (b?.children ?? 0)} Personen, Check-in ${b?.["check-in"] || "16:00"}, Check-out ${b?.["check-out"] || "10:00"}.\n\nVerlauf:\n${conv}`,
        { type: "object", properties: { reply: { type: "string" } }, required: ["reply"], additionalProperties: false },
        "medium",
      );
      if (!r) return json({ error: "KI ist noch nicht eingerichtet (Claude-API-Schlüssel fehlt)" }, 503);
      return json(r);
    }
    // Preise je Wohnung und Tag lesen
    if (action === "rates" && req.method === "GET") {
      const from = url.searchParams.get("from") ?? "", to = url.searchParams.get("to") ?? "";
      const ids = (url.searchParams.get("apartments") ?? "").split(",").filter((x) => /^\d+$/.test(x));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || !ids.length) return json({ error: "from, to oder apartments fehlt" }, 400);
      const parts = await Promise.all(ids.map((id) => smoobu("GET", "/api/rates", { start_date: from, end_date: to, "apartments[]": id })));
      return json({ rates: Object.assign({}, ...parts.map((p) => p?.data ?? {})) });
    }
    // Preise setzen: { apartments: [id], from, to, price, minStay }
    if (action === "rates" && req.method === "POST") {
      const { apartments, from, to, dates, price, minStay } = await req.json();
      const ids = (apartments ?? []).map(Number).filter((x: number) => x > 0);
      // entweder ein Zeitraum (from/to) oder eine Liste einzelner Tage (dates)
      const list = Array.isArray(dates) ? dates.filter(isDate).slice(0, 400) : [];
      if (!ids.length || (!list.length && (!isDate(from) || !isDate(to ?? from)))) return json({ error: "Wohnung oder Datum fehlt" }, 400);
      const p = Number(price);
      if (!(p >= 10 && p <= 5000)) return json({ error: "Bitte einen Preis zwischen 10 und 5000 € angeben" }, 400);
      const op: Record<string, unknown> = { dates: list.length ? list : [from === (to ?? from) ? from : `${from}:${to}`], daily_price: p };
      if (minStay) op.min_length_of_stay = Math.max(1, Math.min(30, Number(minStay)));
      await smoobu("POST", "/api/rates", {}, { apartments: ids, operations: [op] });
      return json({ ok: true });
    }
    // Eigene Buchung oder Sperre anlegen
    if (action === "book" && req.method === "POST") {
      const b = await req.json();
      const apt = Number(b.apartmentId);
      if (!apt || !isDate(b.arrival) || !isDate(b.departure) || b.departure <= b.arrival) return json({ error: "Bitte Wohnung, Anreise und Abreise (nach der Anreise) angeben" }, 400);
      const block = b.kind === "block";
      const body: Record<string, unknown> = {
        arrivalDate: b.arrival, departureDate: b.departure, apartmentId: apt, channelId: block ? CH_BLOCKED : CH_DIRECT,
        firstName: String(b.firstName ?? "").trim() || (block ? "Gesperrt" : ""), lastName: String(b.lastName ?? "").trim() || (block ? "Eigennutzung" : ""),
        notice: String(b.notice ?? "").slice(0, 2000),
      };
      if (!block && !body.lastName) return json({ error: "Bitte einen Namen angeben" }, 400);
      if (!block) {
        if (b.adults) body.adults = Math.max(0, Math.min(20, Number(b.adults)));
        if (b.children) body.children = Math.max(0, Math.min(20, Number(b.children)));
        if (b.price) { body.price = Math.max(0, Number(b.price)); body.priceStatus = b.paid ? 1 : 0; }
        if (b.email) body.email = String(b.email).trim();
        if (b.phone) body.phone = String(b.phone).trim();
        if (/^\d{1,2}:\d{2}$/.test(b.arrivalTime ?? "")) body.arrivalTime = b.arrivalTime.padStart(5, "0");
        if (/^\d{1,2}:\d{2}$/.test(b.departureTime ?? "")) body.departureTime = b.departureTime.padStart(5, "0");
        body.language = "de";
      }
      const r = await smoobu("POST", "/api/reservations", {}, body);
      return json({ ok: true, id: r?.id });
    }
    // Eigene Buchung oder Sperre stornieren (nur Direktbuchungen und Sperren, nie Airbnb/Booking)
    if (action === "cancel" && req.method === "POST") {
      const { id } = await req.json();
      if (!/^\d+$/.test(String(id))) return json({ error: "id fehlt" }, 400);
      const r = await smoobu("GET", `/api/reservations/${id}`);
      const ch = Number(r?.channel?.id);
      if (ch !== CH_DIRECT && ch !== CH_BLOCKED && !r?.["is-blocked-booking"]) return json({ error: "Nur eigene Buchungen und Sperren können hier storniert werden. Airbnb- und Booking-Buchungen bitte dort stornieren." }, 400);
      await smoobu("DELETE", `/api/reservations/${id}`);
      return json({ ok: true });
    }
    if (action === "send" && req.method === "POST") {
      const { booking, text } = await req.json();
      if (!/^\d+$/.test(String(booking)) || !text?.trim()) return json({ error: "booking oder text fehlt" }, 400);
      await smoobu("POST", `/api/reservations/${booking}/messages/send-message-to-guest`, undefined, { messageBody: String(text).trim() });
      return json({ ok: true });
    }
    // Automatische Nachrichten: Vorlagen verwalten, Vorschau und Plan der nächsten Sendungen
    if (action === "tpl_list") {
      const [{ data: tpls }, { data: sent }, bookings] = await Promise.all([
        admin.from("msg_templates").select("*").order("id"),
        admin.from("msg_sent").select("template_id,booking_id,sent_at,ok,error").order("sent_at", { ascending: false }).limit(40),
        allBookings(day(-3), day(400)),
      ]);
      const now = new Date();
      const done = new Set((sent ?? []).map((x) => `${x.template_id}:${x.booking_id}`));
      const act = (tpls ?? []).filter((t) => t.active) as Tpl[];
      const planned = schedule(act, bookings, now, new Date(now.getTime() + 14 * 864e5))
        .filter((i) => !done.has(`${i.tpl.id}:${i.b.id}`) && (!i.tpl.activated_at || i.due >= new Date(i.tpl.activated_at)))
        .slice(0, 40).map((i) => ({ tpl: i.tpl.id, booking: i.b.id, guest: i.b["guest-name"], apartment: i.b.apartment?.name, due: i.due }));
      const byId = new Map(bookings.map((b) => [Number(b.id), b]));
      const history = (sent ?? []).map((x) => ({ ...x, guest: byId.get(Number(x.booking_id))?.["guest-name"] ?? null, apartment: byId.get(Number(x.booking_id))?.apartment?.name ?? null }));
      // Beispielbuchung für die Vorschau: nächste echte Anreise
      const sample = bookings.filter((b) => !b["is-blocked-booking"] && b.type !== "cancellation" && b.arrival >= day(0)).sort((a, b) => a.arrival.localeCompare(b.arrival))[0] ?? null;
      const [{ data: replies }, { data: arLog }] = await Promise.all([
        admin.from("auto_replies").select("*").order("id"),
        admin.from("auto_reply_log").select("reply_id,booking_id,guest_message,ok,error,sent_at").order("sent_at", { ascending: false }).limit(20),
      ]);
      const arHist = (arLog ?? []).map((x) => ({ ...x, guest: byId.get(Number(x.booking_id))?.["guest-name"] ?? null, apartment: byId.get(Number(x.booking_id))?.apartment?.name ?? null }));
      return json({ templates: tpls ?? [], planned, history, sample, replies: replies ?? [], arHist });
    }
    if (action === "tpl_save" && req.method === "POST") {
      const t = await req.json();
      const trig = ["booking", "arrival", "departure"].includes(t.trigger) ? t.trigger : null;
      if (!trig || !String(t.name ?? "").trim() || !String(t.body ?? "").trim()) return json({ error: "Name, Zeitpunkt und Text sind nötig" }, 400);
      const row: Record<string, unknown> = {
        name: String(t.name).trim().slice(0, 80), trigger: trig,
        day_offset: trig === "booking" ? 0 : Math.max(-60, Math.min(60, Math.round(Number(t.day_offset) || 0))),
        send_hour: trig === "booking" ? null : Math.max(0, Math.min(23, Math.round(Number(t.send_hour ?? 10)))),
        apartments: Array.isArray(t.apartments) && t.apartments.length ? t.apartments.map(Number) : null,
        channels: Array.isArray(t.channels) && t.channels.length ? t.channels.filter((c: string) => ["air", "bkg", "dir"].includes(c)) : null,
        body: String(t.body).slice(0, 8000), active: !!t.active, updated_at: new Date().toISOString(),
      };
      const id = Number(t.id) || null;
      const { data: old } = id ? await admin.from("msg_templates").select("active").eq("id", id).maybeSingle() : { data: null };
      if (row.active && !old?.active) row.activated_at = new Date().toISOString();
      const q = id ? admin.from("msg_templates").update(row).eq("id", id) : admin.from("msg_templates").insert(row);
      const { error } = await q;
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }
    if (action === "tpl_delete" && req.method === "POST") {
      const { id } = await req.json();
      await admin.from("msg_templates").delete().eq("id", Number(id));
      return json({ ok: true });
    }
    // Automatische Antworten auf Gästefragen (z. B. WLAN)
    if (action === "ar_save" && req.method === "POST") {
      const t = await req.json();
      if (!String(t.name ?? "").trim() || !String(t.description ?? "").trim()) return json({ error: "Name und Beschreibung sind nötig" }, 400);
      const bodies: Record<string, string> = {};
      for (const [k, v] of Object.entries(t.bodies ?? {})) if (/^(default|\d+)$/.test(k) && String(v).trim()) bodies[k] = String(v).slice(0, 4000);
      if (t.active && !Object.keys(bodies).length) return json({ error: "Bitte zuerst einen Antworttext eintragen" }, 400);
      const row = { name: String(t.name).trim().slice(0, 80), description: String(t.description).trim().slice(0, 500), bodies, active: !!t.active, updated_at: new Date().toISOString() };
      const id = Number(t.id) || null;
      const { error } = id ? await admin.from("auto_replies").update(row).eq("id", id) : await admin.from("auto_replies").insert(row);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }
    if (action === "ar_delete" && req.method === "POST") {
      const { id } = await req.json();
      await admin.from("auto_replies").delete().eq("id", Number(id));
      return json({ ok: true });
    }
    return json({ error: "Unbekannte Aktion" }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message) }, 502);
  }
});
