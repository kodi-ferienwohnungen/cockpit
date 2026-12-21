// Kurze WhatsApp-Info an einen Inhaber (z. B. aus dem Smoobu-Webhook).
// POST ?token=<webhook_token> mit { to: "Simon", text: "..." }. Frei formuliert, wenn die Person in den letzten 23 h geschrieben hat, sonst per Vorlage team_info.
import { admin, config } from "./lib.ts";

const G = "https://graph.facebook.com/v25.0";
async function graph(path: string, body: unknown) {
  const r = await fetch(`${G}/${path}`, { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("WHATSAPP_TOKEN")}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}

Deno.serve(async (req) => {
  const c = await config();
  const u = new URL(req.url);
  if (u.searchParams.get("token") !== c.webhook_token) return new Response("forbidden", { status: 403 });
  if (req.method !== "POST") return new Response("POST erwartet", { status: 405 });
  const { to, text } = await req.json();
  let owners: { name: string; phone: string }[] = [];
  try { owners = JSON.parse(c.wa_owners ?? "[]"); } catch { /* leer */ }
  const list = owners.filter((o) => !to || String(o.name).toLowerCase() === String(to).toLowerCase()).map((o) => ({ name: String(o.name), phone: String(o.phone).replace(/\D/g, "") }));
  const out = [];
  for (const o of list) {
    const { data: last } = await admin.from("wa_bot_log").select("created_at").eq("phone", o.phone).eq("direction", "in").order("id", { ascending: false }).limit(1).maybeSingle();
    const free = !!last && Date.now() - Date.parse(last.created_at) < 23 * 3600e3;
    const r = free
      ? await graph(`${c.wa_phone_id}/messages`, { messaging_product: "whatsapp", to: o.phone, type: "text", text: { body: `ℹ️ ${String(text).slice(0, 3500)}` } })
      : await graph(`${c.wa_phone_id}/messages`, { messaging_product: "whatsapp", to: o.phone, type: "template", template: { name: "team_info", language: { code: "de" },
          components: [{ type: "body", parameters: [o.name || "du", String(text).replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, " ").slice(0, 900)].map((t) => ({ type: "text", text: t })) }] } });
    await admin.from("wa_bot_log").insert({ phone: o.phone, direction: "out", body: `ℹ️ ${String(text)}`.slice(0, 2000) });
    if (r.status >= 300) console.error("wa-notify", JSON.stringify(r.body).slice(0, 300));
    out.push({ to: o.name, free, status: r.status });
  }
  await admin.from("wa_bot_log").insert({ phone: "system", direction: "action", body: `Hinweis an ${list.map((o) => o.name).join(", ") || "niemand"}: ${String(text)}`.slice(0, 2000) });
  return Response.json(out);
});
