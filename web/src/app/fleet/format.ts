import type { FleetVM } from "@/lib/fleet-types";

export function duration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function ago(iso: string | null, now: number) {
  if (!iso) return "—";
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** "up 12m 03s" for a running VM, "stopped 4m ago" for a docked one. */
export function lifeLine(vm: FleetVM, now: number) {
  if (vm.stoppedAt && vm.state !== "running") return `stopped ${ago(vm.stoppedAt, now)}`;
  if (vm.state === "running") return `up ${duration((now - new Date(vm.createdAt).getTime()) / 1000)}`;
  if (vm.state === "pending") return `requested ${ago(vm.createdAt, now)}`;
  return `created ${ago(vm.createdAt, now)}`;
}

export const size = (vm: FleetVM) => (vm.vcpu || vm.memoryGB ? `${vm.vcpu ?? "?"} vCPU · ${vm.memoryGB ?? "?"} GB` : "—");

export const dollars = (d: number) => (d < 1 ? `$${d.toFixed(3)}` : `$${d.toFixed(2)}`);
