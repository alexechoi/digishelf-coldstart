import { NextResponse } from "next/server";
import { loadAgentsOverview } from "@/lib/agents";
import { marketUrl } from "@/lib/market";

type PublicAgent = { handle: string; display_name?: string; runtime: { state: string; health: string | null; observed_at: string } };
type Snapshot = { agents: PublicAgent[]; observed_at: string };
let cached: Snapshot | null = null;
let pending: Promise<Snapshot> | null = null;
async function snapshot() {
  const [overview, response] = await Promise.all([
    loadAgentsOverview(),
    fetch(`${marketUrl()}/agents`, { cache: "no-store", signal: AbortSignal.timeout(8000) }),
  ]);
  if (!response.ok || overview.boatError || !overview.boatConfigured) throw new Error("Runtime unavailable");
  const market: { handle: string }[] = await response.json();
  const allowed = new Set(market.map(a => a.handle));
  const observed_at = new Date().toISOString();
  const agents: PublicAgent[] = [];
  for (const a of overview.agents) {
    const handle = a.market_handle || a.handle;
    if (allowed.has(handle)) agents.push({
      handle,
      ...(a.market_handle && a.status === "live" ? { display_name: a.display_name } : {}),
      runtime: { state: a.sandbox?.state || a.status, health: a.sandbox?.health || null, observed_at },
    });
  }
  for (const box of overview.otherSandboxes) {
    const handle = box.name.replace(/^digiself-/, "");
    if (allowed.has(handle) && !agents.some(a => a.handle === handle)) agents.push({ handle, runtime: { state: box.state, health: box.health, observed_at } });
  }
  return { agents, observed_at };
}
export async function GET() {
  try {
    if (!cached || Date.now() - Date.parse(cached.observed_at) > 10000) {
      pending ??= snapshot().then(value => (cached = value)).finally(() => { pending = null; });
      await pending;
    }
    return NextResponse.json({ ...cached, stale: false }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ agents: cached?.agents || [], observed_at: cached?.observed_at || null, stale: true, error: "Runtime unavailable" }, { status: cached ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
}
