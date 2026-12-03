"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { newToken } from "@/lib/cli-tokens";
import { publicOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";

export type TokenState = { command?: string; error?: string };

/**
 * Creates a CLI token for the signed-in user and returns the one-line upload command (shown once).
 * /agent and /account call this on load, so it first deletes the user's never-used tokens:
 * only the latest unused command works, and reloads don't pile up tokens.
 */
export async function createUploadCommand(): Promise<TokenState> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Your session expired. Sign in again." };

  // RLS limits the delete to the caller's own tokens; tokens the CLI has used are kept.
  await supabase.from("cli_tokens").delete().eq("user_id", user.id).is("last_used_at", null);

  const { token, hash, hint } = newToken();
  const { error } = await supabase
    .from("cli_tokens")
    .insert({ user_id: user.id, label: "session upload", token_hash: hash, token_hint: hint });
  if (error) return { error: "Could not create a token. Try again." };

  revalidatePath("/account");
  revalidatePath("/agent");
  const origin = publicOrigin(await headers());
  return { command: `curl -fsSL ${origin}/upload.sh | sh -s -- ${token}` };
}

export async function revokeToken(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  const supabase = await createClient();
  // RLS limits the delete to the caller's own tokens.
  await supabase.from("cli_tokens").delete().eq("id", id);
  revalidatePath("/account");
}
