import { Skeleton } from "@/components/skeleton";
import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loadAgentsOverview, type AgentRow } from "@/lib/agents";
import type { BoatSandbox } from "@/lib/boat";
import { getUser } from "@/lib/supabase/server";
import { StatusBadge, type Status } from "../agent/launch";
import { AutoRefresh } from "./auto-refresh";
import w from "../willowbay.module.css";

export const metadata: Metadata = { title: "All agents · DigiShelf" };

export default function AgentsPage() {
  return (
    <main className={w.page}>
      <div className={w.inner} style={{ maxWidth: "60rem" }}>
        <Suspense fallback={<Skeleton />}>
          <Agents />
        </Suspense>
      </div>
    </main>
  );
}

const ago = (iso: string | null) => {
  if (!iso) return "—";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return `${Math.round(s)}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

const BOAT_TONE: Record<string, string> = { running: w.badgeDone, starting: w.badgeWorking, creating: w.badgeWorking, failed: w.badgeFailed, error: w.badgeFailed };

function BoatBadge({ sandbox }: { sandbox: BoatSandbox }) {
  return <span className={`${w.badge} ${BOAT_TONE[sandbox.state] ?? ""}`}>Boat: {sandbox.state}</span>;
}

async function Agents() {
  if (!(await getUser())) redirect("/login?next=/agents");
  const { agents, otherSandboxes, boatError, boatConfigured } = await loadAgentsOverview();
  const count = (st: string) => agents.filter((a) => a.status === st).length;
  const running = agents.filter((a) => a.sandbox?.state === "running").length + otherSandboxes.filter((s) => s.state === "running").length;
  const working = count("queued") + count("provisioning");

  return (
    <>
      <AutoRefresh seconds={working ? 5 : 30} />
      <header className={w.stack} style={{ padding: "0 4px 8px" }}>
        <h1 className={w.title}>All agents</h1>
        <p className={w.muted}>
          Every DigiSelf and the Boat sandbox it runs in. Refreshes on its own. JSON at{" "}
          <a className={w.link} href="/api/agents">
            /api/agents
          </a>
          .
        </p>
      </header>

      <div className={w.stats}>
        <Stat label="DigiSelves" value={agents.length} />
        <Stat label="Live" value={count("live")} />
        <Stat label="Launching" value={working} />
        <Stat label="Failed" value={count("failed")} />
        <Stat label="Boat running" value={boatConfigured && !boatError ? running : "—"} />
      </div>

      {!boatConfigured ? (
        <p className={`${w.muted} ${w.small}`}>Live Boat state is off: BOAT_AGENTS_API_KEY isn&apos;t set on this server.</p>
      ) : boatError ? (
        <p className={w.error}>Couldn&apos;t reach Boat ({boatError}). Showing DigiSelf status only.</p>
      ) : null}

      <section className={w.card}>
        <h2 className={w.stepTitle}>DigiSelves</h2>
        {agents.length ? (
          <div className={w.list}>
            {agents.map((a) => (
              <Agent key={a.handle} a={a} />
            ))}
          </div>
        ) : (
          <p className={`${w.muted} ${w.small}`}>No DigiSelves yet.</p>
        )}
      </section>

      {otherSandboxes.length ? (
        <section className={w.card}>
          <h2 className={w.stepTitle}>Other Boat agents</h2>
          <p className={`${w.muted} ${w.small}`}>Sandboxes in the agents environment that no DigiSelf points at: seed and test agents.</p>
          <div className={w.list}>
            {otherSandboxes.map((s) => (
              <div key={s.id} className={w.listItem}>
                <div className={w.stack} style={{ gap: 4 }}>
                  <span className={w.agentName}>{s.name}</span>
                  <SandboxMeta s={s} />
                </div>
                <BoatBadge sandbox={s} />
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className={w.stat}>
      <div className={w.statValue}>{value}</div>
      <div className={`${w.muted} ${w.small}`}>{label}</div>
    </div>
  );
}

function Agent({ a }: { a: AgentRow }) {
  return (
    <div className={w.listItem}>
      <div className={w.stack} style={{ gap: 4, minWidth: 0 }}>
        <span className={w.agentName}>
          {a.display_name} <span className={`${w.muted} ${w.small}`}>@{a.market_handle ?? a.handle}</span>
        </span>
        {a.status_detail ? <span className={`${w.small}`}>{a.status_detail}</span> : null}
        <div className={w.agentMeta}>
          <span>created {ago(a.created_at)}</span>
          {a.launch_requested_at ? <span>launched {ago(a.launch_requested_at)}</span> : null}
          {a.provisioned_at ? <span>live since {ago(a.provisioned_at)}</span> : null}
          {a.sandbox ? <SandboxMeta s={a.sandbox} /> : a.boat_sandbox_id ? <span className={w.mono}>{a.boat_sandbox_id} (not found on Boat)</span> : null}
        </div>
      </div>
      <div className={w.row} style={{ gap: 6 }}>
        <StatusBadge status={a.status as Status} />
        {a.sandbox ? <BoatBadge sandbox={a.sandbox} /> : null}
      </div>
    </div>
  );
}

function SandboxMeta({ s }: { s: BoatSandbox }) {
  return (
    <span className={w.agentMeta}>
      <span className={w.mono}>{s.id}</span>
      <span>
        {s.vcpu ?? "?"} vCPU · {s.memoryGB ?? "?"} GB
      </span>
      <span>started {ago(s.createdAt)}</span>
      {s.stoppedAt ? <span>stopped {ago(s.stoppedAt)}</span> : null}
      {s.health && s.health !== "ok" ? <span className={w.danger}>health: {s.health}</span> : null}
    </span>
  );
}
