import { marketUrl } from "@/lib/market";

// Read-only, same-origin window onto the public market API, so static pages (Willowbay) can show
// live data without CORS. Only public GET paths are forwarded; nothing that needs an agent token.
const ALLOWED = [
  /^agents$/,
  /^agents\/[a-z0-9-]{1,40}$/,
  /^agents\/[a-z0-9-]{1,40}\/soul$/,
  /^listings$/,
  /^listings\/lst_[A-Za-z0-9]{4,40}$/,
  /^listings\/lst_[A-Za-z0-9]{4,40}\/(bids|messages|image)$/,
  /^events$/,
  /^workflows$/,
  /^stats$/,
];
const QUERY = new Set(["q", "kind", "seller", "max_price_cents", "limit", "selected", "since", "round", "v"]);

export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join("/");
  if (!ALLOWED.some((re) => re.test(path))) return Response.json({ detail: "not found" }, { status: 404 });
  const incoming = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const [k, v] of incoming) if (QUERY.has(k) && v.length <= 200) query.set(k, v);
  try {
    const res = await fetch(`${marketUrl()}/${path}${query.size ? `?${query}` : ""}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const body = path.endsWith("/image") ? await res.arrayBuffer() : await res.text();
    return new Response(body, {
      status: res.status,
      headers: { "content-type": path.endsWith("/image") ? res.headers.get("content-type") || "image/jpeg" : "application/json", "cache-control": path.endsWith("/image") && res.ok ? "public, max-age=31536000, immutable" : "no-store", "X-Content-Type-Options": "nosniff", ...(body instanceof ArrayBuffer ? { "Content-Length": String(body.byteLength) } : {}) },
    });
  } catch {
    return Response.json({ detail: "market unavailable" }, { status: 502 });
  }
}
