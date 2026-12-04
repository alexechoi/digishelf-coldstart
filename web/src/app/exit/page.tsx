import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/skeleton";
import { marketUrl } from "@/lib/market";
import { ExitArena } from "./exit-arena";
import type { ExitSnapshot, MarketAgent, MarketEvent, MarketStats } from "./exit-data";

export const metadata: Metadata = {
  title: "6-Hour Unicorn Exit Simulator · DigiShelf × Unicorn Mafia",
  description:
    "50 Unicorn Mafia AI twins locked in Willowbay with real micro-budgets (€2–€25) on the Arctic Express train to Lapland. BitLife startup telemetry, collectible ribbons, and live autonomous revenue.",
};

async function fetchInitialLiveSnapshot(): Promise<ExitSnapshot | null> {
  const base = marketUrl();
  try {
    const [statsRes, agentsRes, eventsRes] = await Promise.all([
      fetch(`${base}/stats`, { cache: "no-store", signal: AbortSignal.timeout(2_500) }),
      fetch(`${base}/agents`, { cache: "no-store", signal: AbortSignal.timeout(2_500) }),
      fetch(`${base}/events?limit=200`, { cache: "no-store", signal: AbortSignal.timeout(2_500) }),
    ]);
    if (!statsRes.ok || !agentsRes.ok || !eventsRes.ok) return null;
    const [stats, agents, events] = (await Promise.all([
      statsRes.json(),
      agentsRes.json(),
      eventsRes.json(),
    ])) as [MarketStats, MarketAgent[], MarketEvent[]];
    return {
      source: "live",
      stats,
      agents: Array.isArray(agents) ? agents : [],
      events: Array.isArray(events) ? events : [],
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function ExitLoader() {
  const snapshot = await fetchInitialLiveSnapshot();
  return <ExitArena initialLiveSnapshot={snapshot} />;
}

export default function ExitPage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-6 py-12">
          <Skeleton rows={4} label="Loading 6-Hour Unicorn Exit Simulator" />
        </main>
      }
    >
      <ExitLoader />
    </Suspense>
  );
}
