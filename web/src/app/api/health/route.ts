import { marketUrl } from "@/lib/market";
export async function GET() {
  try {
    const response = await fetch(`${marketUrl()}/ready`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    const api = await response.json();
    const release = process.env.APP_RELEASE || "development";
    if (!response.ok || api.status !== "ok" || api.release !== release) throw new Error("Release not ready");
    return Response.json({ status: "ok", release }, { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ status: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } }); }
}
