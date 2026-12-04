import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { marketUrl } from "@/lib/market";
import { publicOrigin } from "@/lib/origin";

const headers = { "Cache-Control": "private, no-store" };
async function owner() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const [{ data: agent }, { data }] = await Promise.all([
    supabase.from("digiselves").select("handle,market_handle,status").eq("user_id", user.id).maybeSingle(), supabase.auth.getSession(),
  ]);
  if (!agent || agent.status !== "live" || !data.session) return null;
  return { id: user.id, handle: agent.market_handle || agent.handle, token: data.session.access_token };
}
async function call(path: string, token: string, init?: RequestInit) {
  const response = await fetch(marketUrl() + path, { ...init, cache: "no-store", signal: AbortSignal.timeout(25000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status, headers });
}
export async function GET(request: Request) {
  try {
    const user = await owner();
    if (!user) return NextResponse.json({ error: "Sign in with a live agent." }, { status: 401, headers });
    // These are assertions about the UI that initiated the request, never a
    // selector of owner/agent identity. A stale page cannot act for a new login.
    if (request.headers.get("X-DigiShelf-Account") !== user.id || request.headers.get("X-DigiShelf-Handle") !== user.handle)
      return NextResponse.json({ error: "Your account changed. Refresh payments." }, { status: 409, headers });
    return await call(`/account/payment-settings?handle=${encodeURIComponent(user.handle)}`, user.token);
  } catch { return NextResponse.json({ error: "Payments unavailable. Try again." }, { status: 503, headers }); }
}
export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== publicOrigin(request.headers, request.url)) return NextResponse.json({ error: "Use payments on this site." }, { status: 403, headers });
    if (!request.headers.get("content-type")?.startsWith("application/json")) return NextResponse.json({ error: "Send JSON." }, { status: 415, headers });
    const user = await owner();
    if (!user) return NextResponse.json({ error: "Sign in with a live agent." }, { status: 401, headers });
    // These are assertions about the UI that initiated the request, never a
    // selector of owner/agent identity. A stale page cannot act for a new login.
    if (request.headers.get("X-DigiShelf-Account") !== user.id || request.headers.get("X-DigiShelf-Handle") !== user.handle)
      return NextResponse.json({ error: "Your account changed. Refresh payments." }, { status: 409, headers });
    const reader = request.body?.getReader();
    if (!reader) return NextResponse.json({ error: "Send JSON." }, { status: 400, headers });
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 8000) { await reader.cancel(); return NextResponse.json({ error: "Request too large." }, { status: 413, headers }); }
      chunks.push(part.value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Send a payment action." }, { status: 400, headers });
    if (body.action === "setup") {
      return await call("/account/payment-setup", user.token, { method: "POST", body: JSON.stringify({ handle: user.handle, amount_cents: body.amount_cents,
        request_id: body.request_id, success_url: `${publicOrigin(request.headers, request.url)}/agent?payment_setup=return` }) });
    }
    if (body.action === "authorize") {
      return await call("/account/payment-authorizations", user.token, { method: "POST", body: JSON.stringify({ handle: user.handle,
        setup_checkout_id: body.setup_checkout_id, max_charge_cents: body.max_charge_cents, total_limit_cents: body.total_limit_cents,
        expires_in_hours: body.expires_in_hours, accept_tax: body.accept_tax }) });
    }
    if (body.action === "revoke" && typeof body.authorization_id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(body.authorization_id)) {
      return await call(`/account/payment-authorizations/${encodeURIComponent(body.authorization_id)}`, user.token, { method: "DELETE" });
    }
    return NextResponse.json({ error: "Unknown payment action." }, { status: 400, headers });
  } catch (e) {
    return NextResponse.json({ error: e instanceof SyntaxError ? "Invalid request." : "Payment request unavailable. Check your saved payments before retrying." }, { status: e instanceof SyntaxError ? 400 : 503, headers });
  }
}
