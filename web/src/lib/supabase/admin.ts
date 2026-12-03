import "server-only";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, assertSupabaseEnv } from "./env";

/** Service-role client. Bypasses RLS: only use after authorizing the caller yourself. */
export function createAdminClient() {
  assertSupabaseEnv();
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("SUPABASE_SECRET_KEY is not set");
  return createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
