import "server-only";
import { listAgentSandboxes, type BoatSandbox } from "./boat";
import { createAdminClient } from "./supabase/admin";

export type AgentRow = {
  handle: string;
  display_name: string;
  status: string;
  status_detail: string | null;
  market_handle: string | null;
  boat_sandbox_id: string | null;
  launch_requested_at: string | null;
  provisioned_at: string | null;
  created_at: string;
  sandbox: BoatSandbox | null;
};

export type AgentsOverview = {
  agents: AgentRow[];
  /** Boat sandboxes in the agents environment that no DigiSelf points at (seed and test agents). */
  otherSandboxes: BoatSandbox[];
  /** null: Boat key not configured; string: Boat API error. */
  boatError: string | null;
  boatConfigured: boolean;
};

/** All DigiSelves (no owner ids or emails) joined with their live Boat sandbox state. */
export async function loadAgentsOverview(): Promise<AgentsOverview> {
  const admin = createAdminClient();
  const [rows, boat] = await Promise.all([
    admin
      .from("digiselves")
      .select(
        "handle, display_name, status, status_detail, market_handle, boat_sandbox_id, launch_requested_at, provisioned_at, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(500),
    listAgentSandboxes().then(
      (sandboxes) => ({ sandboxes, error: null as string | null }),
      (e: Error) => ({ sandboxes: null, error: e.message }),
    ),
  ]);
  if (rows.error) throw new Error(`could not read DigiSelves: ${rows.error.message}`);

  const byId = new Map((boat.sandboxes ?? []).map((s) => [s.id, s]));
  const agents = (rows.data ?? []).map((r) => ({ ...r, sandbox: r.boat_sandbox_id ? (byId.get(r.boat_sandbox_id) ?? null) : null }));
  const linked = new Set(agents.map((a) => a.boat_sandbox_id).filter(Boolean));
  return {
    agents,
    otherSandboxes: (boat.sandboxes ?? []).filter((s) => !linked.has(s.id)),
    boatError: boat.error,
    boatConfigured: Boolean(process.env.BOAT_AGENTS_API_KEY),
  };
}
