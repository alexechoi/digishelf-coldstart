/** Shapes shared by /api/fleet and the /fleet page (client and server). */

export type FleetVM = {
  /** Stable key: the sandbox id, or `digiself:<handle>` before Boat assigns one. */
  key: string;
  sandboxId: string | null;
  name: string;
  /** Boat's sandbox state, or `pending` (no VM yet) / `missing` (DigiSelf points at a VM Boat doesn't list). */
  state: string;
  health: string | null;
  healthReason: string | null;
  error: string | null;
  vcpu: number | null;
  memoryGB: number | null;
  createdAt: string;
  updatedAt: string | null;
  stoppedAt: string | null;
  ttlSeconds: number | null;
  digiself: {
    handle: string;
    displayName: string;
    marketHandle: string | null;
    status: string;
    statusDetail: string | null;
    launchRequestedAt: string | null;
    provisionedAt: string | null;
  } | null;
  activity: {
    live: boolean;
    sampledAt: string | null;
    processes: number;
    cpuPercent: number;
    memoryMB: number;
    top: { name: string; cpuPercent: number; memoryMB: number }[];
  } | null;
  usage: { seconds: number; dollars: number; running: boolean } | null;
  /** Demo-mode boat (`?demo=N`). Never sent by the API. */
  synthetic: boolean;
};

export type FleetSnapshot = {
  vms: FleetVM[];
  boatConfigured: boolean;
  /** Boat API error message, if the last read failed. */
  boatError: string | null;
  fetchedAt: string;
};

/** How a VM is drawn: under way, rigging up, docked, or in trouble. */
export type Phase = "sailing" | "rigging" | "docked" | "failed";

const RIGGING = new Set(["pending", "queued", "creating", "starting", "provisioning", "resuming", "restoring", "booting", "hydrating"]);
const DOCKED = new Set(["archived", "stopped", "stopping", "paused", "suspended", "hibernated", "archiving", "deleted"]);
const FAILED = new Set(["failed", "error", "errored", "crashed", "missing"]);

export function phaseOf(vm: Pick<FleetVM, "state" | "error" | "digiself">): Phase {
  const st = vm.state.toLowerCase();
  if (FAILED.has(st) || vm.error) return "failed";
  if (vm.digiself?.status === "failed" && st !== "running") return "failed";
  if (["running", "ready", "idle"].includes(st)) return "sailing";
  if (RIGGING.has(st)) return "rigging";
  if (DOCKED.has(st)) return "docked";
  // Unknown Boat state: treat as in-between rather than pretending it's healthy.
  return "rigging";
}

/** A running VM whose health isn't ok: still under way, but flying a warning. */
export const isDegraded = (vm: Pick<FleetVM, "state" | "health">) =>
  ["running", "ready", "idle"].includes(vm.state) && Boolean(vm.health) && vm.health !== "ok";

export const labelOf = (vm: Pick<FleetVM, "name" | "digiself">) =>
  vm.digiself ? `@${vm.digiself.marketHandle ?? vm.digiself.handle}` : vm.name;
