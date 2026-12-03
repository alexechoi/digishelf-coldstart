import "server-only";
import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, assertSupabaseEnv, supabaseConfigured } from "./env";

/** Supabase client acting as the signed-in user, for Server Components, Server Actions and Route Handlers. */
export async function createClient() {
  const cookieStore = await cookies();
  // The auth client reads the clock (token expiry); keep that out of prerendering.
  await io();
  assertSupabaseEnv();
  return createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Server Components cannot set cookies; proxy.ts refreshes the session instead.
        }
      },
    },
  });
}

/** The verified current user, or null. Always validated with Supabase Auth, never trusted from the cookie alone. */
export async function getUser() {
  if (!supabaseConfigured()) return null; // keeps public pages up before env is set
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user;
}
