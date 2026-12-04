import { NextResponse } from "next/server";
import { marketUrl } from "@/lib/market";
import { ownerKey } from "@/lib/owner-key";
import { createClient } from "@/lib/supabase/server";

const headers = { "Cache-Control": "private, no-store" };
function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { headers, status });
}

export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return error("Sign in to see agent activity.", 401);

    const key = ownerKey(user.id);
    const expectedOwner = request.headers.get("x-digishelf-owner");
    if (expectedOwner !== null && expectedOwner !== key) return error("Your account changed.", 409);

    const handle = new URL(request.url).searchParams.get("handle");
    if (!handle || handle.length > 40) return error("Agent unavailable.", 404);
    const [{ data: agent, error: lookupError }, { data: { session } }] = await Promise.all([
      supabase.from("digiselves").select("handle,market_handle").eq("user_id", user.id).maybeSingle(),
      supabase.auth.getSession(),
    ]);
    if (lookupError) throw lookupError;
    if (handle !== (agent?.market_handle || agent?.handle)) return error("Agent unavailable.", 404);
    if (!session?.access_token || session.user.id !== user.id) return error("Sign in again.", 401);

    const response = await fetch(`${marketUrl()}/account/village-conversation?handle=${encodeURIComponent(handle)}`, {
      headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401) return error("Sign in again.", 401);
    if (response.status === 404) return error("Agent unavailable.", 404);
    if (!response.ok) throw new Error("Market unavailable");

    const body = await response.json();
    if (body?.handle !== handle) throw new Error("Unexpected agent");
    let lastMessageAt = null;
    if (body.last_message_at !== null) {
      if (typeof body.last_message_at !== "string") throw new Error("Missing message time");
      lastMessageAt = new Date(body.last_message_at).toISOString();
    }
    return NextResponse.json({ owner_key: key, handle, last_message_at: lastMessageAt }, { headers });
  } catch {
    return error("Conversation status unavailable.", 503);
  }
}
