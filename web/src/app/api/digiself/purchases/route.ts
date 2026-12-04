import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { marketUrl } from "@/lib/market";
import { ownerKey } from "@/lib/owner-key";

const headers = { "Cache-Control": "private, no-store" };
export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Sign in to see purchases." }, { status: 401, headers });
    const owner_key = ownerKey(user.id);
    const [{ data: session }, { data: agent, error }] = await Promise.all([
      supabase.auth.getSession(),
      supabase.from("digiselves").select("handle,market_handle").eq("user_id", user.id).maybeSingle(),
    ]);
    if (error) throw new Error("Agent unavailable");
    const handle = agent?.market_handle || agent?.handle;
    if (!handle) return NextResponse.json({ owner_key, handle: null, purchases: [] }, { headers });
    if (!session.session?.access_token) return NextResponse.json({ error: "Sign in again." }, { status: 401, headers });
    const response = await fetch(`${marketUrl()}/account/purchases?handle=${encodeURIComponent(handle)}`, {
      headers: { Authorization: `Bearer ${session.session.access_token}` }, cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404) return NextResponse.json({ owner_key, handle, purchases: [] }, { headers });
    if (!response.ok) return NextResponse.json({ error: "Purchases unavailable. Try again." }, { status: response.status === 401 ? 401 : 503, headers });
    return NextResponse.json({ ...await response.json(), owner_key }, { headers });
  } catch { return NextResponse.json({ error: "Purchases unavailable. Try again." }, { status: 503, headers }); }
}
