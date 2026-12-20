// Gemeinsame Helfer: Datenbank (Service-Rolle), Rollen, Web-Push, Claude.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";

export const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

let cfg: Record<string, string> | null = null;
export async function config() {
  if (cfg) return cfg;
  const { data } = await admin.from("app_config").select("key,value");
  cfg = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
  return cfg!;
}

// Rolle: zuerst app_metadata.role, sonst Freigabe per E-Mail in "access"
export async function roleOf(user: { app_metadata?: Record<string, unknown>; email?: string }) {
  const r = user.app_metadata?.role as string | undefined;
  if (r) return r;
  if (!user.email) return "none";
  const { data } = await admin.from("access").select("role").eq("email", user.email.toLowerCase()).maybeSingle();
  return data?.role ?? "none";
}

// Push an alle Geräte der genannten Rollen
export async function notify(roles: string[], title: string, body: string, url = "./") {
  const c = await config();
  webpush.setVapidDetails("https://kodi-ferienwohnungen.github.io/cockpit/", c.vapid_public, c.vapid_private);
  const { data } = await admin.from("push_subscriptions").select("endpoint,subscription").in("role", roles);
  await Promise.all((data ?? []).map(async (s) => {
    try {
      await webpush.sendNotification(s.subscription, JSON.stringify({ title, body, url }));
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
      else console.error("push failed", code);
    }
  }));
}

// Claude: liefert JSON nach Schema, oder null wenn kein Schlüssel hinterlegt ist
export async function claudeJson<T>(system: string, user: string, schema: Record<string, unknown>, effort: "low" | "medium" = "low"): Promise<T | null> {
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return null;
  const client = new Anthropic();
  const res = await client.beta.messages.create({
    model: "claude-opus-5-5",
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // bei einer Ablehnung übernimmt automatisch ein anderes Modell
    max_tokens: 4000,
    system,
    output_config: { effort, format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: user }],
  } as any);
  if (res.stop_reason === "refusal") return null;
  const text = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return JSON.parse(text) as T;
}
