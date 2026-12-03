"use client";

import { useEffect, useRef, useState } from "react";
import { labelOf, phaseOf, type FleetVM } from "@/lib/fleet-types";
import { ago, dollars, lifeLine, size } from "./format";
import { HealthTag, StatePill } from "./vm-card";
import s from "./fleet.module.css";

const ORDER = { failed: 0, rigging: 1, sailing: 2, docked: 3 } as const;

/** Dense list of every VM, Boat-console style. Rows flash when their state changes. */
export function Console({ vms, now }: { vms: FleetVM[]; now: number }) {
  const prev = useRef(new Map<string, string>());
  const [flash, setFlash] = useState<Set<string>>(new Set());

  useEffect(() => {
    const changed = new Set<string>();
    for (const v of vms) {
      const before = prev.current.get(v.key);
      if (before !== undefined && before !== v.state) changed.add(v.key);
      prev.current.set(v.key, v.state);
    }
    if (!changed.size) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- flash is derived from the previous poll, which only the effect sees
    setFlash(changed);
    const id = setTimeout(() => setFlash(new Set()), 2200);
    return () => clearTimeout(id);
  }, [vms]);

  const rows = [...vms].sort(
    (a, b) => ORDER[phaseOf(a)] - ORDER[phaseOf(b)] || Number(a.synthetic) - Number(b.synthetic) || labelOf(a).localeCompare(labelOf(b)),
  );

  if (!rows.length) {
    return (
      <div className={s.consoleEmpty}>
        <p className={s.mono}>$ boat ls --env digishelf-agents</p>
        <p className={s.faint}>No VMs. Launch a DigiSelf from Your DigiSelf and it shows up here within a few seconds.</p>
      </div>
    );
  }

  return (
    <div className={s.tableWrap}>
      <table className={s.table}>
        <thead>
          <tr>
            <th>name</th>
            <th>state</th>
            <th>health</th>
            <th>size</th>
            <th>uptime</th>
            <th>activity</th>
            <th>billed</th>
            <th>sandbox</th>
            <th>digiself</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.key} className={`${flash.has(v.key) ? s.flash : ""} ${v.synthetic ? s.synthetic : ""}`}>
              <td>
                <div className={s.nameCell}>
                  <span className={s.vmName}>{labelOf(v)}</span>
                  {v.digiself && v.name !== v.digiself.handle ? <span className={s.faint}>{v.name}</span> : null}
                  {v.synthetic ? <span className={s.demoTag}>demo</span> : null}
                </div>
              </td>
              <td>
                <StatePill vm={v} />
              </td>
              <td>
                <HealthTag vm={v} />
              </td>
              <td className={s.num}>{size(v)}</td>
              <td className={s.num}>{lifeLine(v, now)}</td>
              <td className={s.num}>
                {v.activity ? (
                  <span title={v.activity.top.map((p) => `${p.name} ${p.cpuPercent}% · ${p.memoryMB} MB`).join("\n")}>
                    <CpuBar pct={v.activity.cpuPercent} live={v.activity.live} />
                    {v.activity.processes} procs
                    {!v.activity.live && v.activity.sampledAt ? <span className={s.faint}> · {ago(v.activity.sampledAt, now)}</span> : null}
                  </span>
                ) : (
                  <span className={s.faint}>—</span>
                )}
              </td>
              <td className={s.num}>{v.usage ? dollars(v.usage.dollars) : <span className={s.faint}>—</span>}</td>
              <td className={s.mono}>{v.sandboxId ?? <span className={s.faint}>waiting for Boat</span>}</td>
              <td className={s.dsCell}>
                {v.digiself ? (
                  <>
                    <span>
                      <b>{v.digiself.status}</b>
                    </span>
                    {v.digiself.statusDetail ? <span className={s.faint}>{v.digiself.statusDetail}</span> : null}
                  </>
                ) : (
                  <span className={s.faint}>not linked</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** ASCII-style CPU meter: eight cells. */
function CpuBar({ pct, live }: { pct: number; live: boolean }) {
  const cells = Math.max(0, Math.min(8, Math.round((pct / 100) * 8)));
  return (
    <span className={`${s.cpuBar} ${live ? "" : s.faint}`} aria-label={`${pct}% CPU`}>
      [{"#".repeat(cells)}
      <span className={s.faint}>{".".repeat(8 - cells)}</span>] {pct}%{" "}
    </span>
  );
}
