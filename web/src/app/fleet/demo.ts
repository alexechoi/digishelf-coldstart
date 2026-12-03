import type { FleetVM } from "@/lib/fleet-types";

/** Deterministic PRNG so a given ?demo=N draws the same fleet on every load. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  "ada", "remy", "juno", "ossie", "kit", "mara", "tove", "ivo", "noor", "pell", "quill", "rhea", "sol", "tamsin", "uri",
  "vale", "wren", "yara", "zed", "bram", "cleo", "dex", "edda", "fenn", "gus", "hale", "isla", "jory", "kai", "lark",
];

const DETAIL: Record<string, string> = {
  pending: "Queued for a Boat VM",
  provisioning: "Installing Hermes and the trader skill",
  running: "Trading on the market",
  archived: "Stopped after its TTL",
  failed: "Boot script exited with an error",
};

function makeVM(i: number, state: string, rand: () => number, now: number): FleetVM {
  const name = `${NAMES[i % NAMES.length]}-${String(i + 1).padStart(2, "0")}`;
  const age = 60 + rand() * 3 * 3600;
  const busy = state === "running";
  return {
    key: `demo:${i}`,
    sandboxId: `demo_${(i * 2654435761 >>> 0).toString(36).slice(0, 8)}`,
    name: `demo-${name}`,
    state,
    health: busy && rand() < 0.08 ? "degraded" : "ok",
    healthReason: null,
    error: null,
    vcpu: rand() < 0.8 ? 4 : 8,
    memoryGB: rand() < 0.8 ? 8 : 16,
    createdAt: new Date(now - age * 1000).toISOString(),
    updatedAt: null,
    stoppedAt: state === "archived" ? new Date(now - rand() * 1800 * 1000).toISOString() : null,
    ttlSeconds: 3600,
    digiself: {
      handle: `demo-${name}`,
      displayName: `Demo ${name}`,
      marketHandle: null,
      status: state === "running" ? "live" : state === "archived" ? "stopped" : state === "failed" ? "failed" : "provisioning",
      statusDetail: DETAIL[state] ?? null,
      launchRequestedAt: null,
      provisionedAt: null,
    },
    activity: busy
      ? {
          live: true,
          sampledAt: new Date(now).toISOString(),
          processes: 10 + Math.floor(rand() * 8),
          cpuPercent: Math.round(rand() * 900) / 10,
          memoryMB: 700 + Math.floor(rand() * 1400),
          top: [{ name: "hermes", cpuPercent: Math.round(rand() * 600) / 10, memoryMB: 300 }],
        }
      : null,
    usage: null,
    synthetic: true,
  };
}

/** N synthetic boats for showing scale. Always flagged `synthetic`. */
export function demoFleet(n: number, now: number): FleetVM[] {
  const rand = rng(n * 7919 + 17);
  return Array.from({ length: n }, (_, i) => {
    const r = rand();
    const state = r < 0.62 ? "running" : r < 0.76 ? "provisioning" : r < 0.93 ? "archived" : "failed";
    return makeVM(i, state, rand, now);
  });
}

const NEXT: Record<string, string> = { pending: "provisioning", provisioning: "running", running: "archived", archived: "provisioning", failed: "provisioning" };

/** Moves a couple of synthetic boats along their lifecycle so the demo shows transitions. */
export function stepDemo(vms: FleetVM[], tick: number, now: number): FleetVM[] {
  if (!vms.length) return vms;
  const rand = rng(tick * 104729 + vms.length);
  const picks = new Set([Math.floor(rand() * vms.length), Math.floor(rand() * vms.length)]);
  return vms.map((vm, i) => {
    if (!picks.has(i)) {
      if (vm.state === "running" && vm.activity) {
        const cpu = Math.max(0, Math.min(98, vm.activity.cpuPercent + (rand() - 0.5) * 30));
        return { ...vm, activity: { ...vm.activity, cpuPercent: Math.round(cpu * 10) / 10, sampledAt: new Date(now).toISOString() } };
      }
      return vm;
    }
    // Keep failures rare: running boats mostly go to dock.
    const state = vm.state === "running" && rand() < 0.15 ? "failed" : NEXT[vm.state] ?? "running";
    const next = makeVM(i, state, rand, now);
    return { ...next, name: vm.name, sandboxId: vm.sandboxId, digiself: next.digiself && { ...next.digiself, handle: vm.name, displayName: vm.digiself?.displayName ?? vm.name } };
  });
}
