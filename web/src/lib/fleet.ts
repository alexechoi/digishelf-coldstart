import "server-only";
import { loadAgentsOverview, type AgentRow } from "./agents";
import { getSandboxActivity, getSandboxUsage, type BoatActivity, type BoatSandbox, type BoatUsage } from "./boat";
import type { FleetSnapshot, FleetVM } from "./fleet-types";

export type { FleetSnapshot, FleetVM, Phase } from "./fleet-types";
export { phaseOf } from "./fleet-types";

/** Activity samples are shared between viewers for a few seconds so polling stays cheap on Boat. */
const ACTIVITY_TTL_MS = 8000;
const ACTIVITY_LIMIT = 40;
const activityCache = new Map<string, { at: number; state: string; activity: BoatActivity | null; usage: BoatUsage | null }>();
const DOCKED = new Set(["archived", "stopped"]);

async function activityFor(s: BoatSandbox, now: number) {
  const hit = activityCache.get(s.id);
  // A docked VM's last sample never changes, so keep it until the state does.
  if (hit && hit.state === s.state && (now - hit.at < ACTIVITY_TTL_MS || DOCKED.has(s.state))) return hit;
  const [activity, usage] = await Promise.all([
    getSandboxActivity(s.id).catch(() => null),
    getSandboxUsage(s.id).catch(() => null),
  ]);
  const entry = { at: now, state: s.state, activity, usage };
  activityCache.set(s.id, entry);
  return entry;
}

function digiselfOf(a: AgentRow): FleetVM["digiself"] {
  return {
    handle: a.handle,
    displayName: a.display_name,
    marketHandle: a.market_handle,
    status: a.status,
    statusDetail: a.status_detail,
    launchRequestedAt: a.launch_requested_at,
    provisionedAt: a.provisioned_at,
  };
}

function vmOf(s: BoatSandbox, a: AgentRow | null): FleetVM {
  return {
    key: s.id,
    sandboxId: s.id,
    name: s.name,
    state: s.state,
    health: s.health,
    healthReason: s.healthReason,
    error: s.error,
    vcpu: s.vcpu,
    memoryGB: s.memoryGB,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    stoppedAt: s.stoppedAt,
    ttlSeconds: s.ttlSeconds,
    digiself: a ? digiselfOf(a) : null,
    activity: null,
    usage: null,
    synthetic: false,
  };
}

/**
 * Every Boat VM in the agents environment, joined with the DigiSelf that runs on it, plus DigiSelves that
 * are launching or failed before Boat gave them a VM. Running VMs carry a fresh process sample and usage.
 */
export async function loadFleet(): Promise<FleetSnapshot> {
  const { agents, otherSandboxes, boatError, boatConfigured } = await loadAgentsOverview();
  const vms: FleetVM[] = [];
  for (const a of agents) {
    if (a.sandbox) vms.push(vmOf(a.sandbox, a));
    else if (["queued", "provisioning", "failed"].includes(a.status) || (a.boat_sandbox_id && a.status === "live")) {
      vms.push({
        key: `digiself:${a.handle}`,
        sandboxId: a.boat_sandbox_id,
        name: a.handle,
        state: a.boat_sandbox_id ? "missing" : "pending",
        health: null,
        healthReason: null,
        error: null,
        vcpu: null,
        memoryGB: null,
        createdAt: a.launch_requested_at ?? a.created_at,
        updatedAt: null,
        stoppedAt: null,
        ttlSeconds: null,
        digiself: digiselfOf(a),
        activity: null,
        usage: null,
        synthetic: false,
      });
    }
  }
  for (const s of otherSandboxes) vms.push(vmOf(s, null));

  // Sample the VMs that are doing something; with a small fleet, include the docked ones' last sample too.
  const now = Date.now();
  const withBox = vms.filter((v) => v.sandboxId && v.state !== "missing" && v.state !== "pending");
  const sampled = (withBox.length <= 12 ? withBox : withBox.filter((v) => !DOCKED.has(v.state))).slice(
    0,
    ACTIVITY_LIMIT,
  );
  await Promise.all(
    sampled.map(async (v) => {
      const box = { id: v.sandboxId!, state: v.state } as BoatSandbox;
      const { activity, usage } = await activityFor(box, now);
      v.activity = activity;
      v.usage = usage;
    }),
  );

  return { vms, boatConfigured, boatError, fetchedAt: new Date(now).toISOString() };
}
