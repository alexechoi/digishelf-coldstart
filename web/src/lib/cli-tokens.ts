import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

export const TOKEN_PREFIX = "dsk_";

export function newToken() {
  const token = TOKEN_PREFIX + randomBytes(24).toString("base64url");
  return { token, hash: hashToken(token), hint: `${token.slice(0, 8)}…${token.slice(-4)}` };
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** Resolves `Authorization: Bearer dsk_…` to a user id, or null. Updates last_used_at. */
export async function userIdFromRequest(request: Request): Promise<string | null> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token?.startsWith(TOKEN_PREFIX)) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("cli_tokens")
    .select("id, user_id")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (!data) return null;
  await admin.from("cli_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return data.user_id as string;
}
