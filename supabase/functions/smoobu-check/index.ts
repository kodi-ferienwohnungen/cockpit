// Verbindungstest: zeigt nur, ob Smoobu antwortet, die Wohnungsnamen und die Struktur (Feldnamen) der Daten, keine Gästedaten.
import { smoobu } from "./smoobu.ts";

const shape = (o: unknown): unknown =>
  Array.isArray(o) ? (o.length ? [shape(o[0])] : []) :
  o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])) : typeof o;

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const a = await smoobu("GET", "/api/apartments");
    const t = await smoobu("GET", "/api/threads", { page_size: "5" });
    const today = new Date().toISOString().slice(0, 10);
    const r = await smoobu("GET", "/api/reservations", { departureFrom: today, pageSize: "5" });
    let vorlagen: unknown;
    try { const v = await smoobu("GET", "/api/v2/users/1642902/email-templates"); vorlagen = { ok: true, anzahl: (v?.data ?? v)?.length }; }
    catch (e) { vorlagen = { ok: false, fehler: String((e as Error).message).slice(0, 200) }; }
    return Response.json({ verbunden: true, vorlagen, wohnungen: a?.apartments, threadsShape: shape(t), reservationsShape: shape(r), reservationsTotal: r?.total_items }, { headers: cors });
  } catch (e) {
    return Response.json({ verbunden: false, fehler: String((e as Error).message) }, { headers: cors });
  }
});
