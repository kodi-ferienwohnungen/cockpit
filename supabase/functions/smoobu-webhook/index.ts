// Empfängt Smoobu-Webhooks: neue/stornierte/geänderte Buchungen und neue Gästenachrichten.
// Aufruf nur mit ?token=<webhook_token aus app_config>.
import { smoobu } from "./smoobu.ts";
import { admin, config, notify, claudeJson } from "./lib.ts";

const fmt = (d: string) => { const [y, m, t] = d.split("-"); return `${t}.${m}.`; };
const short = (n?: string) => String(n ?? "").split("/").pop()!.trim();
const daysUntil = (d: string) => Math.round((new Date(d + "T12:00:00Z").getTime() - Date.now()) / 864e5);

type Req = { is_time_request: boolean; time_type: "checkin" | "checkout" | "none"; requested_time: string; summary: string };

async function handleReservation(action: string, b: Record<string, any>) {
  if (!b || b["is-blocked-booking"]) return;
  const kind = action === "newReservation" ? "new" : action === "cancelReservation" || action === "deleteReservation" ? "cancel" : "update";
  if (kind === "new" && b.type === "cancellation") return;
  const guests = (b.adults ?? 0) + (b.children ?? 0);
  await admin.from("events").insert({
    kind, booking_id: b.id, apartment: short(b.apartment?.name), arrival: b.arrival, departure: b.departure, guests,
  });
  // Melden, wenn es die nächsten 30 Tage betrifft (Änderungen nur in den nächsten 14 Tagen)
  const soon = daysUntil(b.arrival) <= (kind === "update" ? 14 : 30);
  if (!soon || daysUntil(b.departure) < 0) return;
  const what = kind === "new" ? "Neue Buchung" : kind === "cancel" ? "Storniert" : "Buchung geändert";
  await notify(["cleaning", "owner"], `${what}: ${short(b.apartment?.name)}`,
    `${fmt(b.arrival)} bis ${fmt(b.departure)}, ${guests} Personen${kind === "cancel" ? ". Reinigung entfällt ggf." : ""}`);
}

async function handleMessage(d: Record<string, any>) {
  if (d.sender && d.sender !== "guest") return;
  const bookingId = d.booking?.id, msgId = d.id;
  if (!bookingId || !msgId) return;
  const { error: dup } = await admin.from("processed_messages").insert({ message_id: msgId });
  if (dup) return; // schon verarbeitet
  const [msgs, b] = await Promise.all([
    smoobu("GET", `/api/reservations/${bookingId}/messages`, { onlyRelatedToGuest: "false" }),
    smoobu("GET", `/api/reservations/${bookingId}`),
  ]);
  const m = (msgs?.messages ?? []).find((x: any) => x.id === msgId) ?? (msgs?.messages ?? []).filter((x: any) => x.type === 1).pop();
  if (!m?.message) return;
  await notify(["owner"], `Neue Nachricht: ${b?.["guest-name"] ?? "Gast"}`, String(m.message).slice(0, 140), "./#posteingang");

  const r = await claudeJson<Req>(
    "Du prüfst Nachrichten von Ferienwohnungsgästen. Erkenne, ob der Gast eine andere Check-in-Zeit (früher oder später anreisen) oder Check-out-Zeit (früher oder später abreisen) wünscht oder danach fragt. " +
      "Gib requested_time im Format HH:MM an (24 Stunden), oder einen leeren String, wenn keine Uhrzeit genannt ist. " +
      "summary: ein kurzer deutscher Satz für die Reinigungsfirma, ohne Namen, Telefonnummern oder E-Mail-Adressen, z. B. 'Gast fragt, ob Check-in schon um 14:00 möglich ist.'",
    `Standard: Check-in ${b?.["check-in"] || "15:00"}, Check-out ${b?.["check-out"] || "11:00"}.\nNachricht des Gastes:\n${m.message}`,
    {
      type: "object",
      properties: {
        is_time_request: { type: "boolean" },
        time_type: { type: "string", enum: ["checkin", "checkout", "none"] },
        requested_time: { type: "string" },
        summary: { type: "string" },
      },
      required: ["is_time_request", "time_type", "requested_time", "summary"],
      additionalProperties: false,
    },
  );
  if (!r?.is_time_request || r.time_type === "none") return;
  await admin.from("events").insert({
    kind: "time_request", booking_id: bookingId, apartment: short(b?.apartment?.name), arrival: b?.arrival, departure: b?.departure,
    guests: (b?.adults ?? 0) + (b?.children ?? 0), time_type: r.time_type, requested_time: /^\d{1,2}:\d{2}$/.test(r.requested_time) ? r.requested_time : null,
    guest_message: r.summary,
  });
  const label = r.time_type === "checkin" ? "Check-in" : "Check-out";
  await notify(["cleaning", "owner"], `Anfrage ${label}: ${short(b?.apartment?.name)}`,
    `${r.summary} Bitte im Cockpit bestätigen oder ablehnen.`, "./#reinigung");
}

Deno.serve(async (req) => {
  const c = await config();
  const u = new URL(req.url);
  if (u.searchParams.get("token") !== c.webhook_token) return new Response("forbidden", { status: 403 });
  // Einmalig: diese Adresse bei Smoobu als Webhook eintragen (GET ...&register=1)
  if (req.method === "GET" && u.searchParams.get("register") === "1") {
    const self = `${Deno.env.get("SUPABASE_URL")}/functions/v1/smoobu-webhook?token=${c.webhook_token}`;
    const list = await smoobu("GET", "/api/users/webhooks").catch((e) => ({ error: (e as Error).message }));
    const have = JSON.stringify(list).includes(c.webhook_token);
    const res = have ? "schon vorhanden" : await smoobu("POST", "/api/users/webhooks", {}, { webhookUrl: self }).catch((e) => ({ error: (e as Error).message }));
    return Response.json({ res, anzahl: Array.isArray((list as any)?.webhooks ?? list) ? ((list as any).webhooks ?? list).length : list });
  }
  let p: Record<string, any>;
  try { p = await req.json(); } catch { return new Response("bad json", { status: 400 }); }
  try {
    if (/Reservation$/.test(p.action ?? "")) await handleReservation(p.action, p.data);
    else if (p.action === "newMessage") await handleMessage(p.data ?? {});
  } catch (e) {
    console.error("webhook error", (e as Error).message);
  }
  return new Response("ok");
});
