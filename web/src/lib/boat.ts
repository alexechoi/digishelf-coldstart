import "server-only";

const BOAT_API = "https://boat.dev/api/v1";

/** The fields of a Boat sandbox that /agents shows. */
export type BoatSandbox = {
  id: string;
  name: string;
  state: string;
  health: string | null;
  createdAt: string;
  stoppedAt: string | null;
  ttlSeconds: number | null;
  vcpu: number | null;
  memoryGB: number | null;
  environment: string | null;
};

/**
 * Every sandbox the agents key can see. The key is scoped to the `digishelf-agents` environment,
 * so this is exactly the DigiSelf agents. Returns null when BOAT_AGENTS_API_KEY is not set.
 */
export async function listAgentSandboxes(): Promise<BoatSandbox[] | null> {
  const key = process.env.BOAT_AGENTS_API_KEY;
  if (!key) return null;
  const out: BoatSandbox[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const url = new URL(`${BOAT_API}/sandboxes`);
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, cache: "no-store" });
    if (!res.ok) throw new Error(`Boat API ${res.status}`);
    const body = (await res.json()) as { sandboxes: BoatSandbox[]; pageInfo?: { nextCursor: string | null; hasMore: boolean } };
    for (const s of body.sandboxes) {
      out.push({
        id: s.id,
        name: s.name,
        state: s.state,
        health: s.health ?? null,
        createdAt: s.createdAt,
        stoppedAt: s.stoppedAt ?? null,
        ttlSeconds: s.ttlSeconds ?? null,
        vcpu: s.vcpu ?? null,
        memoryGB: s.memoryGB ?? null,
        environment: s.environment ?? null,
      });
    }
    if (!body.pageInfo?.hasMore || !body.pageInfo.nextCursor) break;
    cursor = body.pageInfo.nextCursor;
  }
  return out;
}
