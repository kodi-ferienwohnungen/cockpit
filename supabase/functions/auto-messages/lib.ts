// Datenbankzugriff mit Service-Rolle (nur für diese Funktion).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

export const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
