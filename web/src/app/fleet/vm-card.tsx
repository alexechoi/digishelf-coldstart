"use client";

import { isDegraded, labelOf, phaseOf, type FleetVM } from "@/lib/fleet-types";
import { ago, dollars, lifeLine, size } from "./format";
import s from "./fleet.module.css";

const PILL: Record<string, string> = { sailing: s.pillRun, rigging: s.pillBoot, docked: s.pillStop, failed: s.pillFail };

export function StatePill({ vm }: { vm: FleetVM }) {
  const phase = phaseOf(vm);
  return (
    <span className={`${s.pill} ${PILL[phase]}`}>
      <i className={s.pillDot} />
      {vm.state}
    </span>
  );
}

export function HealthTag({ vm }: { vm: FleetVM }) {
  if (!vm.health) return <span className={s.faint}>—</span>;
  const bad = isDegraded(vm) || (vm.health !== "ok" && vm.state === "running");
  return (
    <span className={bad ? s.warnText : s.okText} title={vm.healthReason ?? undefined}>
      {vm.health}
      {vm.healthReason ? ` · ${vm.healthReason}` : ""}
    </span>
  );
}

/** Details for one VM: the hover tooltip and the pinned card under the harbor. */
export function VmCard({ vm, now, compact, onClose }: { vm: FleetVM; now: number; compact?: boolean; onClose?: () => void }) {
  const a = vm.activity;
  return (
    <div className={`${s.card} ${compact ? s.cardCompact : ""}`}>
      <div className={s.cardHead}>
        <span className={s.cardTitle}>{labelOf(vm)}</span>
        <StatePill vm={vm} />
        {vm.synthetic ? <span className={s.demoTag}>demo</span> : null}
        {onClose ? (
          <button type="button" className={s.close} onClick={onClose} aria-label="Close details">
            ×
          </button>
        ) : null}
      </div>
      <dl className={s.kv}>
        {vm.digiself ? (
          <>
            <dt>digiself</dt>
            <dd>
              {vm.digiself.displayName} · <b>{vm.digiself.status}</b>
              {vm.digiself.statusDetail ? <span className={s.detail}>{vm.digiself.statusDetail}</span> : null}
            </dd>
          </>
        ) : null}
        <dt>vm</dt>
        <dd>
          {lifeLine(vm, now)} · {size(vm)}
        </dd>
        <dt>health</dt>
        <dd>
          <HealthTag vm={vm} />
        </dd>
        {a ? (
          <>
            <dt>{a.live ? "activity" : "last sample"}</dt>
            <dd>
              {a.processes} procs · {a.cpuPercent}% cpu · {Math.round(a.memoryMB)} MB
              {!a.live && a.sampledAt ? <span className={s.faint}> · {ago(a.sampledAt, now)}</span> : null}
              {a.top.length && !compact ? (
                <span className={s.detail}>
                  {a.top.map((p) => `${p.name} ${p.cpuPercent}%`).join(" · ")}
                </span>
              ) : null}
            </dd>
          </>
        ) : null}
        {vm.usage ? (
          <>
            <dt>billed</dt>
            <dd>
              {dollars(vm.usage.dollars)} for {Math.round(vm.usage.seconds / 60)} min
            </dd>
          </>
        ) : null}
        {vm.error ? (
          <>
            <dt>error</dt>
            <dd className={s.failText}>{vm.error}</dd>
          </>
        ) : null}
        <dt>id</dt>
        <dd className={s.mono}>{vm.sandboxId ?? "no VM yet"}</dd>
      </dl>
    </div>
  );
}
