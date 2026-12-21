// Empfängt Smoobu-Webhooks: neue/stornierte/geänderte Buchungen und neue Gästenachrichten.
// Aufruf nur mit ?token=<webhook_token aus app_config>.
import { smoobu } from "./smoobu.ts";
import { admin, config, notify, claudeJson } from "./lib.ts";
import { fill } from "./auto.ts";

const fmt = (d: string) => { const [y, m, t] = d.split("-"); return `${t}.${m}.`; };
const short = (n?: string) => String(n ?? "").split("/").pop()!.trim();
const daysUntil = (d: string) => Math.round((new Date(d + "T12:00:00Z").getTime() - Date.now()) / 864e5);

type Req = { is_time_request: boolean; time_type: "checkin" | "checkout" | "none"; requested_time: string; summary: string; topic: string; topic_sure: boolean; needs_reply: boolean };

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

// Automatische Antwort senden: pro Buchung und Thema nur einmal, sonst nur Hinweis an den Inhaber
async function autoReply(replies: Record<string, any>[], id: number, b: Record<string, any>, bookingId: number, msgId: number, text: string) {
  const rep = replies.find((x) => Number(x.id) === id);
  if (!rep || !b || b.departure < new Date().toISOString().slice(0, 10)) return;
  const body = String(rep.bodies?.[String(b.apartment?.id)] || rep.bodies?.default || "").trim();
  const { data: before } = await admin.from("auto_reply_log").select("id").eq("reply_id", id).eq("booking_id", bookingId).eq("ok", true).maybeSingle();
  // Thema mit WhatsApp-Hinweis an einen Inhaber (z. B. Gästekarte fehlt -> Simon), einmal pro Buchung
  if (rep.notify_owner && !before) {
    const c = await config();
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-notify?token=${encodeURIComponent(c.webhook_token)}`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: rep.notify_owner, text: `${rep.name}: ${b["guest-name"] ?? "Ein Gast"} (${short(b.apartment?.name)}, Anreise ${fmt(b.arrival)}) hat nochmal nachgehakt: "${text.replace(/\s+/g, " ").slice(0, 300)}"` }) }).catch((e) => { console.error("wa-notify", (e as Error).message); return null; });
    if (!body) { await admin.from("auto_reply_log").insert({ reply_id: id, booking_id: bookingId, message_id: msgId, guest_message: text.slice(0, 500), ok: !!r?.ok, error: r?.ok ? null : "WhatsApp-Hinweis fehlgeschlagen" }); return; }
  }
  if (!body) return;
  if (before) {
    await notify(["owner"], `Gast fragt nochmal: ${rep.name}`, `${b["guest-name"] ?? "Gast"} (${short(b.apartment?.name)}) hat die automatische Antwort schon bekommen. Bitte selbst antworten.`, "./#posteingang");
    return;
  }
  // Hat der Gast schon eine andere automatische Antwort bekommen, den Schlusssatz ("Meld dich gern ...") weglassen
  const { count: earlier } = await admin.from("auto_reply_log").select("id", { count: "exact", head: true }).eq("booking_id", bookingId).eq("ok", true);
  let text2 = fill(body, b);
  if (earlier) text2 = text2.replace(/\n+\s*(Meld|Melde) dich gern[^\n]*\s*$/i, "").trim();
  try {
    // Nicht sofort senden, sondern nach 10 Minuten (Warteschlange, verschickt von outbox-send)
    const { error: qe } = await admin.from("outbox").insert({ booking_id: bookingId, body: text2, source: `auto_reply:${id}`, send_at: new Date(Date.now() + 10 * 60e3).toISOString() });
    if (qe) throw new Error(qe.message);
    await admin.from("auto_reply_log").insert({ reply_id: id, booking_id: bookingId, message_id: msgId, guest_message: text.slice(0, 500) });
    await notify(["owner"], `Automatische Antwort in 10 Min.: ${rep.name}`, `${b["guest-name"] ?? "Gast"} (${short(b.apartment?.name)})`, "./#vorlagen");
  } catch (e) {
    await admin.from("auto_reply_log").insert({ reply_id: id, booking_id: bookingId, message_id: msgId, guest_message: text.slice(0, 500), ok: false, error: String((e as Error).message).slice(0, 300) });
  }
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
  // Für "ungelesen" im Posteingang merken
  if (m.type === 1) await admin.from("guest_messages").upsert({ message_id: m.id, booking_id: Number(bookingId) });
  await notify(["owner"], `Neue Nachricht: ${b?.["guest-name"] ?? "Gast"}`, String(m.message).slice(0, 140), "./#posteingang");

  // Aktive automatische Antworten (z. B. WLAN) als Themen für die KI
  const { data: replies } = await admin.from("auto_replies").select("id,name,description,bodies,notify_owner").eq("active", true);
  const topics = (replies ?? []).map((x) => ({ id: String(x.id), text: x.description }));
  const r = await claudeJson<Req>(
    "Du prüfst Nachrichten von Ferienwohnungsgästen. Erkenne, ob der Gast eine andere Check-in-Zeit (früher oder später anreisen) oder Check-out-Zeit (früher oder später abreisen) wünscht oder danach fragt. " +
      "Gib requested_time im Format HH:MM an (24 Stunden), oder einen leeren String, wenn keine Uhrzeit genannt ist. " +
      "summary: ein kurzer deutscher Satz für die Reinigungsfirma, ohne Namen, Telefonnummern oder E-Mail-Adressen, z. B. 'Gast fragt, ob Check-in schon um 14:00 möglich ist.' " +
      "topic: die id des Themas aus der Themenliste, auf das die Nachricht laut Beschreibung zutrifft (eine Frage oder z. B. das Schicken einer Angabe), sonst 'none'. topic_sure nur true, wenn die Nachricht eindeutig zu genau diesem Thema passt. " +
      "needs_reply: true, wenn der Gast eine Frage stellt, um etwas bittet, ein Problem meldet oder sonst eine Antwort erwartet. false bei reinem Dank, Bestätigung, Gruß oder Info ohne Frage (z. B. 'Danke!', 'Alles klar', 'Wir sind angekommen').",
    `Standard: Check-in ${b?.["check-in"] || "16:00"}, Check-out ${b?.["check-out"] || "10:00"}.\nThemen: ${JSON.stringify(topics)}\nNachricht des Gastes:\n${m.message}`,
    {
      type: "object",
      properties: {
        is_time_request: { type: "boolean" },
        time_type: { type: "string", enum: ["checkin", "checkout", "none"] },
        requested_time: { type: "string" },
        summary: { type: "string" },
        topic: { type: "string", enum: [...topics.map((t) => t.id), "none"] },
        topic_sure: { type: "boolean" },
        needs_reply: { type: "boolean" },
      },
      required: ["is_time_request", "time_type", "requested_time", "summary", "topic", "topic_sure", "needs_reply"],
      additionalProperties: false,
    },
  ).catch((e) => { console.error("claude failed", (e as Error).message); return null; });
  // Für die Antwort-Erinnerung nach 2 Stunden vormerken, aber nur wenn der Gast eine Antwort erwartet (ohne KI: immer)
  if (!r || r.needs_reply) await admin.from("reply_watch").insert({ message_id: msgId, booking_id: bookingId, guest: b?.["guest-name"] ?? null, apartment: short(b?.apartment?.name) });
  if (r && r.topic !== "none" && r.topic_sure) await autoReply(replies ?? [], Number(r.topic), b, bookingId, msgId, String(m.message));
  if (!r?.is_time_request || r.time_type === "none") return;
  await admin.from("events").insert({
    kind: "time_request", booking_id: bookingId, apartment: short(b?.apartment?.name), arrival: b?.arrival, departure: b?.departure,
    guests: (b?.adults ?? 0) + (b?.children ?? 0), time_type: r.time_type, requested_time: /^\d{1,2}:\d{2}$/.test(r.requested_time) ? r.requested_time : null,
    guest_message: r.summary,
  });
  const label = r.time_type === "checkin" ? "Check-in" : "Check-out";
  await notify(["cleaning"], `Anfrage ${label}: ${short(b?.apartment?.name)}`,
    `${r.summary} Bitte im Cockpit bestätigen oder ablehnen.`, "./#reinigung");
  // Zusätzlich WhatsApp an die hinterlegte Reinigungskraft (whatsapp-remind, app_config wa_request_cleaner_ids)
  const qs = new URLSearchParams({ token: (await config()).webhook_token, notify: "time_request", apt: String(b?.apartment?.name ?? ""),
    type: r.time_type, date: String((r.time_type === "checkin" ? b?.arrival : b?.departure) ?? ""), time: /^\d{1,2}:\d{2}$/.test(r.requested_time) ? r.requested_time : "" });
  await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/whatsapp-remind?${qs}`).then((x) => x.text()).then((t) => console.log("wa", t.slice(0, 300)))
    .catch((e) => console.error("wa failed", (e as Error).message));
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
