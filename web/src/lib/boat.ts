import "server-only";

const BOAT_API = "https://boat.dev/api/v1";

/** The fields of a Boat sandbox that /agents shows. */
export type BoatSandbox = {
  id: string;
  name: string;
  state: string;
  health: string | null;
  healthReason: string | null;
  /** Boat's error message for a sandbox that failed, if any. */
  error: string | null;
  createdAt: string;
  updatedAt: string | null;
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
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`Boat API ${res.status}`);
    const body = (await res.json()) as { sandboxes: BoatSandbox[]; pageInfo?: { nextCursor: string | null; hasMore: boolean } };
    for (const s of body.sandboxes) {
      out.push({
        id: s.id,
        name: s.name,
        state: s.state,
        health: s.health ?? null,
        healthReason: s.healthReason ?? null,
        error: typeof s.error === "string" ? s.error : null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt ?? null,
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

/** One sample of a sandbox's process table, reduced to numbers and program names (never full command lines). */
export type BoatActivity = {
  /** True when Boat sampled the table just now; false for the last sample before the sandbox stopped. */
  live: boolean;
  sampledAt: string | null;
  processes: number;
  cpuPercent: number;
  memoryMB: number;
  /** Busiest programs, as bare executable names. */
  top: { name: string; cpuPercent: number; memoryMB: number }[];
};

export type BoatUsage = { seconds: number; dollars: number; running: boolean };

async function boatGet<T>(path: string): Promise<T | null> {
  const key = process.env.BOAT_AGENTS_API_KEY;
  if (!key) return null;
  const res = await fetch(`${BOAT_API}${path}`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

/** Program name only: command lines can carry arguments we must not show. */
function programName(command: string) {
  const exe = command.trim().split(/\s+/)[0] ?? "";
  if (exe.includes("/.hermes/")) return "hermes";
  return (exe.split("/").pop() || "?").slice(0, 40);
}

/** GET /sandboxes/{id}/processes: a read-only sample of the VM's process table. */
export async function getSandboxActivity(id: string): Promise<BoatActivity | null> {
  const body = await boatGet<{
    live?: boolean;
    sampledAt?: string | null;
    processes?: { command?: string; cpuPercent?: number; memoryMB?: number }[];
  }>(`/sandboxes/${encodeURIComponent(id)}/processes`);
  if (!body?.processes) return null;
  const procs = body.processes.map((p) => ({
    name: programName(p.command ?? ""),
    cpuPercent: Number(p.cpuPercent) || 0,
    memoryMB: Number(p.memoryMB) || 0,
  }));
  const byName = new Map<string, { name: string; cpuPercent: number; memoryMB: number }>();
  for (const p of procs) {
    const prev = byName.get(p.name);
    byName.set(p.name, prev ? { name: p.name, cpuPercent: prev.cpuPercent + p.cpuPercent, memoryMB: prev.memoryMB + p.memoryMB } : p);
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    live: Boolean(body.live),
    sampledAt: body.sampledAt ?? null,
    processes: procs.length,
    cpuPercent: round(procs.reduce((a, p) => a + p.cpuPercent, 0)),
    memoryMB: Math.round(procs.reduce((a, p) => a + p.memoryMB, 0)),
    top: [...byName.values()]
      .sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryMB - a.memoryMB)
      .slice(0, 4)
      .map((p) => ({ ...p, cpuPercent: round(p.cpuPercent) })),
  };
}

/** GET /sandboxes/{id}/usage: billed seconds and dollars so far. */
export async function getSandboxUsage(id: string): Promise<BoatUsage | null> {
  const body = await boatGet<{ seconds?: number; dollars?: number; running?: boolean }>(`/sandboxes/${encodeURIComponent(id)}/usage`);
  if (!body || typeof body.seconds !== "number") return null;
  return { seconds: body.seconds, dollars: Number(body.dollars) || 0, running: Boolean(body.running) };
}
