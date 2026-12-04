"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type AuthState = { error?: string; email?: string };

function safeNext(value: FormDataEntryValue | null): string | null {
  const next = typeof value === "string" ? value : "";
  // Only same-site paths: blocks open redirects such as //evil.example.
  return next.startsWith("/") && !next.startsWith("//") ? next : null;
}

function readCredentials(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!/^\S+@\S+\.\S+$/.test(email)) return { email, error: "Enter a valid email address." };
  if (password.length < 8) return { email, error: "Password must be at least 8 characters." };
  return { email, password };
}

export async function signIn(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const creds = readCredentials(formData);
  if ("error" in creds) return creds;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email: creds.email, password: creds.password });
  if (error) return { email: creds.email, error: error.message };
  const next = safeNext(formData.get("next"));
  if (next && (next === "/templates" || next.split(/[?#]/, 1)[0] === "/agent")) redirect(next);
  if (data.user) {
    const profile = await supabase.from("digiselves").select("status").eq("user_id", data.user.id).maybeSingle();
    if (!profile.error && (!profile.data || profile.data.status === "draft")) redirect("/wallet");
  }
  redirect(next ?? "/agent");
}

export async function signUp(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const creds = readCredentials(formData);
  if ("error" in creds) return creds;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({ email: creds.email, password: creds.password });
  if (error) return { email: creds.email, error: error.message };
  if (!data.session) {
    return { email: creds.email, error: "Check your inbox to confirm your email, then sign in." };
  }
  if (formData.get("next") === "/templates") redirect("/templates");
  redirect("/wallet");
}
