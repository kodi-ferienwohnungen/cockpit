// Signierte Aufrufe an die Smoobu-API (HMAC-SHA256, siehe docs.smoobu.com#hmac-authentication)
const BASE = "https://login.smoobu.com";
const enc = new TextEncoder();

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export async function smoobu(method: string, path: string, query: Record<string, string> = {}, body?: unknown) {
  const key = Deno.env.get("SMOOBU_API_KEY")?.trim(), secret = Deno.env.get("SMOOBU_API_SECRET")?.trim();
  if (!key || !secret) throw new Error("SMOOBU_API_KEY oder SMOOBU_API_SECRET fehlt");
  const qs = Object.keys(query).sort().map((k) => `${rfc3986(k)}=${rfc3986(query[k])}`).join("&");
  const raw = body === undefined ? "" : JSON.stringify(body);
  const bodyHash = hex(await crypto.subtle.digest("SHA-256", enc.encode(raw)));
  const ts = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const nonce = crypto.randomUUID();
  const canonical = [method, path, qs, ts, nonce, bodyHash, key].join("\n");
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64(await crypto.subtle.sign("HMAC", k, enc.encode(canonical)));
  const res = await fetch(BASE + path + (qs ? "?" + qs : ""), {
    method,
    headers: {
      "X-API-Key": key, "X-Timestamp": ts, "X-Nonce": nonce, "X-Signature": sig,
      ...(raw ? { "Content-Type": "application/json" } : {}),
    },
    body: raw || undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Smoobu ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
