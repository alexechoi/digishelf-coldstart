import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { marketUrl } from "@/lib/market";
import { publicOrigin } from "@/lib/origin";

const headers = { "Cache-Control": "private, no-store" };
class BidError extends Error { constructor(message: string, public status: number) { super(message); } }
async function owner() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) throw new BidError("Sign in to place a bid.", 401);
  const [{ data: agent, error }, { data }] = await Promise.all([
    supabase.from("digiselves").select("handle,market_handle,status").eq("user_id", user.id).maybeSingle(),
    supabase.auth.getSession(),
  ]);
  if (error) throw new BidError("Your agent is temporarily unavailable.", 503);
  if (!agent || agent.status !== "live") throw new BidError("Launch your DigiSelf before bidding.", 409);
  if (!data.session?.access_token) throw new BidError("Sign in again to bid.", 401);
  return { handle: agent.market_handle || agent.handle, token: data.session.access_token, userId: user.id };
}
function fail(error: unknown) {
  if (error instanceof BidError) return NextResponse.json({ error: error.message,
    ...(error.status === 401 ? { sign_in_url: "/login?next=%2Fwillowbay%2Findex.html%23listings" } : {}),
    ...(error.status === 409 ? { setup_url: "/agent" } : {}) }, { status: error.status, headers });
  return NextResponse.json({ error: "Bid outcome is unconfirmed. Keep the same request and check again." }, { status: 503, headers });
}
async function relay(path: string, user: Awaited<ReturnType<typeof owner>>, body?: object) {
  const response = await fetch(marketUrl() + path, { method: body ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${user.token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) return NextResponse.json(data, { status: response.status, headers });
  return NextResponse.json({ ...data, user_key: user.userId }, { headers });
}
export async function GET() {
  try { const user = await owner(); return await relay(`/account/bid-settings?handle=${encodeURIComponent(user.handle)}`, user); }
  catch (error) { return fail(error); }
}
export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== publicOrigin(request.headers, request.url)) throw new BidError("Use bidding on this site.", 403);
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new BidError("Send JSON.", 415);
    if (Number(request.headers.get("content-length")) > 4096) throw new BidError("Request too large.", 413);
    const user = await owner();
    if (request.headers.get("x-digishelf-user") !== user.userId) throw new BidError("Your account changed. Refresh bidding before continuing.", 403);
    const reader = request.body?.getReader();
    if (!reader) throw new BidError("Send a bid.", 400);
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > 4096) { await reader.cancel(); throw new BidError("Request too large.", 413); } chunks.push(part.value); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new BidError("Send a valid bid.", 400); }
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["listing_id", "amount_cents", "auction_round", "request_id"].includes(key))
      || typeof body.listing_id !== "string" || !/^lst_[A-Za-z0-9]{4,40}$/.test(body.listing_id)
      || !Number.isSafeInteger(body.amount_cents) || body.amount_cents < 1 || body.amount_cents > 100_000_000
      || !Number.isSafeInteger(body.auction_round) || body.auction_round < 1 || body.auction_round > 2_147_483_647
      || typeof body.request_id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.request_id)) throw new BidError("Send a valid listing, amount, round and request ID.", 400);
    return await relay("/account/bids", user, { ...body, handle: user.handle });
  } catch (error) { return fail(error); }
}
