"use client";

import { useEffect, useMemo, useState } from "react";
import { phaseOf, type FleetSnapshot, type FleetVM } from "@/lib/fleet-types";
import { Console } from "./console";
import { demoFleet, stepDemo } from "./demo";
import { Harbor } from "./harbor";
import s from "./fleet.module.css";

export type View = "harbor" | "console";
const POLL_MS = 5000;

export function FleetClient({ initial, view: initialView, demo }: { initial: FleetSnapshot; view: View; demo: number }) {
  const [snap, setSnap] = useState(initial);
  const [view, setView] = useState<View>(initialView);
  const [now, setNow] = useState(() => new Date(initial.fetchedAt).getTime());
  const [lastOk, setLastOk] = useState(() => new Date(initial.fetchedAt).getTime());
  const [pollError, setPollError] = useState<string | null>(null);
  const [demoVMs, setDemoVMs] = useState<FleetVM[]>(() => (demo ? demoFleet(demo, new Date(initial.fetchedAt).getTime()) : []));

  // Poll the fleet. Stops while the tab is hidden; picks up again at once when it's shown.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch("/api/fleet", { cache: "no-store" });
          if (res.status === 401) throw new Error("Signed out. Sign in again to keep watching.");
          const body = await res.json();
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          if (!stopped) {
            setSnap(body as FleetSnapshot);
            setLastOk(Date.now());
            setPollError(null);
          }
        } catch (e) {
          if (!stopped) setPollError((e as Error).message);
        }
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    const onVis = () => document.visibilityState === "visible" && poll();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Clock for "up 3m" and "updated 2s ago".
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Synthetic boats change state now and then so the demo shows transitions.
  useEffect(() => {
    if (!demo) return;
    let tick = 0;
    const id = setInterval(() => setDemoVMs((vms) => stepDemo(vms, ++tick, Date.now())), 3500);
    return () => clearInterval(id);
  }, [demo]);

  const vms = useMemo(() => [...snap.vms, ...demoVMs], [snap.vms, demoVMs]);
  const stats = useMemo(() => {
    const c = { total: vms.length, running: 0, launching: 0, failed: 0, docked: 0 };
    for (const v of vms) {
      const p = phaseOf(v);
      if (p === "sailing") c.running++;
      else if (p === "rigging") c.launching++;
      else if (p === "failed") c.failed++;
      else c.docked++;
    }
    return c;
  }, [vms]);

  const switchTo = (v: View) => {
    setView(v);
    const url = new URL(window.location.href);
    if (v === "harbor") url.searchParams.delete("view");
    else url.searchParams.set("view", v);
    window.history.replaceState(null, "", url);
  };

  const exitDemo = new URLSearchParams({ ...(view === "console" ? { view } : {}) }).toString();
  const secs = Math.max(0, Math.round((now - lastOk) / 1000));

  return (
    <div className={s.stack}>
      <div className={s.topRow}>
        <div>
          <h1 className={s.h1}>Fleet</h1>
          <p className={s.lede}>The Boat VMs our agents run on, live. Refreshes every {POLL_MS / 1000}s.</p>
        </div>
        <div className={s.tabs} role="tablist" aria-label="View">
          {(["harbor", "console"] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} className={s.tab} onClick={() => switchTo(v)}>
              {v === "harbor" ? "Harbor" : "Console"}
            </button>
          ))}
        </div>
      </div>

      {demo ? (
        <div className={s.demoBanner} role="status">
          <b>Demo mode.</b> {demoVMs.length} synthetic boats are added for scale and tagged <span className={s.demoTag}>demo</span>. Real VMs:{" "}
          {snap.vms.length}.{" "}
          <a href={`/fleet${exitDemo ? `?${exitDemo}` : ""}`} className={s.link}>
            Show only real VMs
          </a>
        </div>
      ) : null}

      <div className={s.stats}>
        <Stat label="total" value={stats.total} />
        <Stat label="running" value={stats.running} tone={s.statRun} />
        <Stat label="launching" value={stats.launching} tone={s.statBoot} />
        <Stat label="failed" value={stats.failed} tone={s.statFail} />
        <Stat label="stopped" value={stats.docked} />
      </div>

      {!snap.boatConfigured ? (
        <p className={s.notice}>Live Boat state is off on this server (BOAT_AGENTS_API_KEY isn&apos;t set). Showing DigiSelves only.</p>
      ) : snap.boatError ? (
        <p className={`${s.notice} ${s.noticeErr}`}>Couldn&apos;t reach Boat ({snap.boatError}). Showing DigiSelf status only.</p>
      ) : null}

      <div role="tabpanel">{view === "harbor" ? <Harbor vms={vms} now={now} demo={Boolean(demo)} /> : <Console vms={vms} now={now} />}</div>

      <div className={s.statusBar}>
        <span className={s.sbTag}>[fleet]</span>
        <button type="button" className={view === "harbor" ? s.sbOn : s.sbOff} onClick={() => switchTo("harbor")}>
          0:harbor
        </button>
        <button type="button" className={view === "console" ? s.sbOn : s.sbOff} onClick={() => switchTo("console")}>
          1:console
        </button>
        <span className={s.sbFill} />
        {pollError ? <span className={s.sbErr}>{pollError}</span> : <span>updated {secs}s ago</span>}
        <span className={s.sbDim}>env digishelf-agents · VMs run on Boat</span>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className={`${s.stat} ${tone && value ? tone : ""}`}>
      <div className={s.statValue}>{value}</div>
      <div className={s.statLabel}>{label}</div>
    </div>
  );
}
