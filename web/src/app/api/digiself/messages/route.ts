import { NextResponse } from "next/server";
import { marketUrl } from "@/lib/market";
import { ownerKey } from "@/lib/owner-key";
import { createClient } from "@/lib/supabase/server";

const headers = { "Cache-Control": "private, no-store" };
const validHandle = /^[a-z0-9][a-z0-9-]{1,39}$/;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, { headers, status });
}

export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Sign in to see agent messages." }, 401);
    const key = ownerKey(user.id);
    if (request.headers.get("x-digishelf-owner") !== key) return json({ error: "Your account changed." }, 409);

    const [{ data: agent, error }, { data: { session } }] = await Promise.all([
      supabase.from("digiselves").select("handle,market_handle,status").eq("user_id", user.id).maybeSingle(),
      supabase.auth.getSession(),
    ]);
    if (error) throw error;
    if (!session?.access_token || session.user.id !== user.id) return json({ error: "Sign in again." }, 401);
    const handle = agent?.market_handle || agent?.handle;
    if (agent?.status !== "live" || typeof handle !== "string" || !validHandle.test(handle)) {
      return json({ error: "Launch your DigiSelf to see agent messages." }, 404);
    }

    const response = await fetch(`${marketUrl()}/account/agent-messages?handle=${encodeURIComponent(handle)}`, {
      headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401 || response.status === 404) {
      return json({ error: "Agent messages unavailable." }, response.status);
    }
    if (!response.ok) throw new Error("Market unavailable");

    const body = await response.json();
    if (body?.handle !== handle || !Array.isArray(body.messages)) throw new Error("Unexpected messages");
    const messages = body.messages.slice(-16).flatMap((message: Record<string, unknown> | null) => {
      if (!message || typeof message.id !== "string" || !/^msg_[a-z0-9]{6,40}$/.test(message.id)
          || typeof message.from !== "string" || !validHandle.test(message.from)
          || typeof message.to !== "string" || !validHandle.test(message.to)
          || (message.from !== handle && message.to !== handle) || typeof message.body !== "string"
          || typeof message.created_at !== "string" || !Number.isFinite(Date.parse(message.created_at))) return [];
      return [{ id: message.id, from: message.from, to: message.to,
        body: message.body.slice(0, 4000), created_at: message.created_at }];
    });
    return json({ owner_key: key, handle, messages });
  } catch {
    return json({ error: "Agent messages are temporarily unavailable." }, 503);
  }
}
