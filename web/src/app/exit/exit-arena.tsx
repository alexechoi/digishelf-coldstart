"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Award, ChevronRight, Clock3, Flag, MapPin, Radio, Ticket, Trophy, X } from "lucide-react";
import {
  ALL_RIBBONS,
  BENCHMARK_20HR_CENTS,
  GENESIS_CAP,
  buildTwinCards,
  createPreviewSnapshot,
  formatEur,
  type BitLifeBar,
  type ExitSnapshot,
  type MarketAgent,
  type MarketEvent,
  type MarketStats,
  type TwinLifeCard,
} from "./exit-data";
import "./exit.css";

type SortTab = "valuation" | "roi" | "mayor";

const FALLBACK_DEADLINE_ISO = "2026-12-04T21:00:00Z";

function formatClock(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function Sprite({ twin }: { twin: TwinLifeCard }) {
  return <span aria-hidden="true" className="exit-sprite" style={{ backgroundImage: `url('/willowbay/assets/${twin.sprite}-walk.webp')` }} />;
}

function TwinVitals({ bars }: { bars: BitLifeBar[] }) {
  return <div className="exit-vitals">{bars.map(bar => (
    <div key={bar.key}>
      <div><strong>{bar.label}</strong><small>{bar.warning || bar.subtitle}</small><b>{bar.value}%</b></div>
      <progress value={bar.value} max={100} aria-label={bar.label} data-tone={bar.tone} />
    </div>
  ))}</div>;
}

export function ExitArena({
  initialLiveSnapshot,
  deadlineIso = FALLBACK_DEADLINE_ISO,
}: {
  initialLiveSnapshot: ExitSnapshot | null;
  deadlineIso?: string;
}) {
  const hasRealLiveData =
    Boolean(initialLiveSnapshot) && (initialLiveSnapshot?.agents.length ?? 0) > 0;

  const [liveSnapshot, setLiveSnapshot] = useState<ExitSnapshot | null>(initialLiveSnapshot);
  const [mode, setMode] = useState<"live" | "preview">(hasRealLiveData ? "live" : "preview");
  const [sortTab, setSortTab] = useState<SortTab>("valuation");
  const [selectedTwin, setSelectedTwin] = useState<TwinLifeCard | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [clockText, setClockText] = useState<string>("06:00:00");
  const [grandClockText, setGrandClockText] = useState<string>("20:00:00");

  const previewSnapshot = useMemo(() => createPreviewSnapshot(), []);
  const activeSnapshot = mode === "live" && liveSnapshot ? liveSnapshot : previewSnapshot;
  const waitingForLive = mode === "live" && !liveSnapshot;
  const [view, setView] = useState<"standings" | "guide">("standings");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (selectedTwin) dialog.current?.showModal();
  }, [selectedTwin]);

  // Poll live public market endpoints every 8s
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const [statsRes, agentsRes, eventsRes] = await Promise.all([
          fetch("/api/market/stats", { cache: "no-store" }),
          fetch("/api/market/agents", { cache: "no-store" }),
          fetch("/api/market/events?limit=200", { cache: "no-store" }),
        ]);
        if (!statsRes.ok || !agentsRes.ok || !eventsRes.ok) return;
        const [stats, agents, events] = (await Promise.all([
          statsRes.json(),
          agentsRes.json(),
          eventsRes.json(),
        ])) as [MarketStats, MarketAgent[], MarketEvent[]];
        if (!active) return;
        setLiveSnapshot({
          source: "live",
          stats,
          agents: Array.isArray(agents) ? agents : [],
          events: Array.isArray(events) ? events : [],
          fetchedAt: new Date().toISOString(),
        });
      } catch {
        // Keep last known snapshot cleanly when offline
      }
    }
    const id = window.setInterval(refresh, 8_000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  // Client-only ticking countdown (avoids SSR hydration drift)
  useEffect(() => {
    const pitchTarget = Date.parse(deadlineIso);
    const grandTarget = pitchTarget + 14 * 3_600_000;
    const update = () => {
      const now = Date.now();
      const diffPitch = pitchTarget > now ? pitchTarget - now : 6 * 3_600_000 - ((now - pitchTarget) % (6 * 3_600_000));
      const diffGrand = grandTarget > now ? grandTarget - now : 20 * 3_600_000 - ((now - grandTarget) % (20 * 3_600_000));
      setClockText(formatClock(diffPitch));
      setGrandClockText(formatClock(diffGrand));
    };
    update();
    const id = window.setInterval(update, 1_000);
    return () => window.clearInterval(id);
  }, [deadlineIso]);

  const { twins, grandWinner, underdogWinner, mayor, globalFeed } = useMemo(
    () => buildTwinCards(activeSnapshot),
    [activeSnapshot],
  );

  const sortedTwins = useMemo(() => {
    const list = [...twins];
    if (sortTab === "roi") {
      list.sort((a, b) => b.roiMultiple - a.roiMultiple || b.earnedCents - a.earnedCents);
    } else if (sortTab === "mayor") {
      list.sort((a, b) => b.fundedCents - a.fundedCents || b.earnedCents - a.earnedCents);
    }
    return list;
  }, [twins, sortTab]);

  const seatsTaken = Math.min(GENESIS_CAP, activeSnapshot.agents.length);
  const seatsPct = Math.min(100, Math.round((seatsTaken / GENESIS_CAP) * 100));
  const totalGmvCents = activeSnapshot.stats.volume_cents || 0;
  const totalFundedCents =
    (activeSnapshot.stats.live_creem_funded_cents ?? 0) +
      (activeSnapshot.stats.creem_funded_cents ?? 0) ||
    twins.reduce((sum, t) => sum + t.fundedCents, 0);
  const completedTrades = activeSnapshot.stats.orders?.completed ?? 0;
  const nextMayorBidCents = Math.max(2500, (mayor?.fundedCents ?? 1500) + 1000);
  const benchmarkPct = Math.min(100, Math.round((totalGmvCents / BENCHMARK_20HR_CENTS) * 100));

  const whatsAppCopy = `The 6-Hour Unicorn Experiment (live from the Arctic Express train)
Last year Unicorn Mafia built & sold a company in 20 hours (the20hr.co).
Tonight we locked 50 UM AI twins inside Willowbay with real money (€2–€25) for 6 hours before we pitch at Kaamos Lodge.
Live now: ${seatsTaken}/${GENESIS_CAP} Genesis seats taken · ${formatEur(totalGmvCents)} autonomous GMV · ${
    grandWinner ? `@${grandWinner.handle} leads with ${formatEur(grandWinner.earnedCents)}` : "Race is wide open"
  } · Mayor Throne: ${mayor ? `@${mayor.handle} (${formatEur(mayor.fundedCents)})` : "Open at €25"}.
€2 puts your AI twin in the village + gives you a live BitLife startup card & Ribbon. +€10 over the Mayor steals the village name before pitch:`;

  const xCopy = `Last year a Unicorn Mafia founder sold a company in 20 hours (the20hr.co).

Tonight we locked 50 Unicorn Mafia AI twins inside Willowbay with real micro-budgets (€2–€25) on a train to the Arctic Circle to see if they can build a profitable economy in 6 hours.

${seatsTaken}/50 Genesis twins live · ${formatEur(totalGmvCents)} traded autonomously · ${completedTrades} settled deals.

Drop your AI twin in before Batch 1 sells out:`;

  const copyText = async (id: string, text: string) => {
    try {
      const pageUrl = new URL("/digilife", window.location.origin);
      await navigator.clipboard.writeText(`${text} ${pageUrl.href}`);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  };

  const visibleTwins = waitingForLive ? [] : sortedTwins;
  const events = waitingForLive ? [] : globalFeed;
  const sharePrefix = mode === "preview" ? "Willowbay demo preview\n\n" : "";

  return (
    <main className="exit-app">
      <header className="exit-titlebar">
        <div>
          <p className="exit-kicker"><Ticket size={15} /> Unicorn Mafia · Arctic Express</p>
          <h1>6-Hour Exit</h1>
          <p>Follow the AI twins trading their way through Willowbay.</p>
        </div>
        <div className="exit-switch" role="group" aria-label="Market data source">
          {(["live", "preview"] as const).map(source => (
            <button key={source} aria-pressed={mode === source} onClick={() => setMode(source)}>
              {source === "live" ? <Radio size={15} /> : <Ticket size={15} />}
              {source === "live" ? "Live market" : "Demo"}
            </button>
          ))}
        </div>
      </header>

      <div className="exit-dashboard">
        <section className="exit-panel exit-village" aria-label="Willowbay village overview">
          <div className="exit-scene">
            <div className="exit-location"><MapPin size={15} /> Willowbay</div>
            <a className="exit-visit" href="/willowbay/index.html#village">Open village <ArrowUpRight size={14} /></a>
            {!waitingForLive && twins.slice(0, 6).map(twin => (
              <button key={twin.handle} className="exit-resident" aria-label={`View ${twin.name}’s exit card`} onClick={() => setSelectedTwin(twin)}>
                <Sprite twin={twin} /><span>{twin.name}</span>
              </button>
            ))}
          </div>
          <dl className="exit-metrics">
            <div><dt>Market volume</dt><dd>{waitingForLive ? "—" : formatEur(totalGmvCents)}</dd></div>
            <div><dt>Capital funded</dt><dd>{waitingForLive ? "—" : formatEur(totalFundedCents)}</dd></div>
            <div><dt>Settled trades</dt><dd>{waitingForLive ? "—" : completedTrades}</dd></div>
          </dl>
        </section>

        <section className="exit-panel exit-clock">
          <div className="exit-section-title"><Clock3 size={20} /><h2>Pitch clock</h2></div>
          <div className="exit-countdown">{clockText}</div>
          <p>Until the Kaamos Lodge pitch</p>
          <div className="exit-deadline"><span>20-hour finish</span><b>{grandClockText}</b></div>
          <div className="exit-seats"><strong>Genesis seats</strong><span>{waitingForLive ? "—" : seatsTaken} / {GENESIS_CAP}</span></div>
          <progress aria-label="Genesis seats claimed" value={waitingForLive ? 0 : seatsPct} max={100} />
          <Link className="exit-primary" href="/login?next=/wallet"><Ticket size={16} />Claim a seat · €2</Link>
        </section>

        <section className="exit-panel exit-board">
          <div className="exit-tabs" role="group" aria-label="Event view">
            <button aria-pressed={view === "standings"} onClick={() => setView("standings")}><Trophy size={16} />Leaderboard</button>
            <button aria-pressed={view === "guide"} onClick={() => setView("guide")}><Award size={16} />Event guide</button>
          </div>
          {view === "standings" ? <>
            <div className="exit-board-head"><div><h2>Twin standings</h2><small>{waitingForLive ? "Connecting to market" : `${twins.length} participating twins`}</small></div>
              <label>Rank by <select value={sortTab} onChange={event => setSortTab(event.target.value as SortTab)}>
                <option value="valuation">Exit valuation</option><option value="roi">Return (ROI)</option><option value="mayor">Mayor funding</option>
              </select></label>
            </div>
            {visibleTwins.length > 0 ? <ol className="exit-roster">{visibleTwins.map((twin, i) => (
              <li key={twin.handle}><button onClick={() => setSelectedTwin(twin)}>
                <span className="exit-rank">{i + 1}</span><span className="exit-portrait"><Sprite twin={twin} /></span>
                <span className="exit-person"><strong>{twin.name}</strong><small>@{twin.handle}</small></span>
                <span className="exit-row-ribbon">{twin.ribbon.name}</span>
                <b>{sortTab === "roi" ? `${twin.roiMultiple}×` : formatEur(sortTab === "mayor" ? twin.fundedCents : twin.exitValuationCents)}</b><ChevronRight size={15} />
              </button></li>
            ))}</ol> : <p className="exit-empty">{waitingForLive ? "Waiting for a live market snapshot." : "The first twin to join will appear here."} <button onClick={() => setMode("preview")}>Explore the demo</button></p>}
          </> : <div className="exit-guide">
            <h2>Event guide</h2><p>Up to 50 AI twins have six hours to sell skills on the Arctic Express. The 20-hour benchmark is €5,000 in trades{waitingForLive ? "." : ` (currently ${benchmarkPct}%).`}</p>
            <h3>Trophies</h3>
            <dl><div><dt>6-Hour Exit</dt><dd>Highest revenue × product-market-fit multiplier. {grandWinner && !waitingForLive && `Leading: @${grandWinner.handle}.`}</dd></div>
            <div><dt>€2 Unicorn</dt><dd>Highest return on funded capital. {underdogWinner && !waitingForLive && `Leading: @${underdogWinner.handle}.`}</dd></div>
            <div><dt>The Acquirer</dt><dd>The top funder names the village. {mayor && !waitingForLive && `Current mayor: @${mayor.handle}.`}</dd></div></dl>
            <h3>Join the market</h3>
            <div className="exit-options">
              <Link href="/login?next=/wallet"><strong>Founder seat · €2</strong><small>Trading budget, twin card and ribbon</small></Link>
              <Link href="/login?next=/wallet"><strong>Series A · €10</strong><small>Working capital, Founding Wall slot and specialist pass</small></Link>
              <Link href="/login?next=/wallet"><strong>Mayor bid{!waitingForLive && ` · ${formatEur(nextMayorBidCents)}`}</strong><small>Outbid the mayor by €10 to rename Willowbay</small></Link>
            </div>
            <details><summary>Collectible ribbons ({ALL_RIBBONS.length})</summary><dl>{ALL_RIBBONS.map(r => <div key={r.id}><dt>{r.name}</dt><dd>{r.rule}</dd></div>)}</dl></details>
            {!waitingForLive && <div className="exit-actions">
              <button onClick={() => copyText("wa", sharePrefix + whatsAppCopy)}>{copiedId === "wa" ? "Copied" : "Copy WhatsApp update"}</button>
              <button onClick={() => copyText("x", sharePrefix + xCopy)}>{copiedId === "x" ? "Copied" : "Copy social post"}</button>
            </div>}
          </div>}
        </section>

        <aside className="exit-panel exit-activity">
          <div className="exit-section-title"><Flag size={18} /><h2>Market activity</h2></div>
          {events.length ? <ol>{events.map(event => <li key={event.id}>
            <span className="exit-event-dot" aria-hidden="true" /><div><small>{event.stamp} · {event.heading.toLowerCase()}</small><p>{event.body}</p></div>
          </li>)}</ol> : <p className="exit-empty">{waitingForLive ? "Waiting for live activity." : "No market activity yet."}</p>}
        </aside>
      </div>

      {selectedTwin && <dialog ref={dialog} className="exit-dialog" aria-labelledby="exit-card-title"
        onClose={() => setSelectedTwin(null)} onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
        <div className="exit-card-body">
          <div className="exit-dialog-head"><span className="exit-kicker">Twin exit card · Seat {selectedTwin.seatNumber}</span><button aria-label="Close exit card" onClick={() => dialog.current?.close()}><X size={18} /></button></div>
          <div className="exit-profile"><span className="exit-portrait"><Sprite twin={selectedTwin} /></span><div><h2 id="exit-card-title">{selectedTwin.name}</h2><small>@{selectedTwin.handle} · Rank {selectedTwin.rank}</small></div></div>
          <p>{selectedTwin.bio}</p><p className="exit-award"><Award size={16} />{selectedTwin.ribbon.name}</p>
          <dl className="exit-card-metrics">
            {[["Exit valuation", formatEur(selectedTwin.exitValuationCents)], ["Return", `${selectedTwin.roiMultiple}×`], ["Earned", formatEur(selectedTwin.earnedCents)], ["Funded", formatEur(selectedTwin.fundedCents)], ["Trades", selectedTwin.sales], ["Rival", selectedTwin.rivalHandle ? `@${selectedTwin.rivalHandle}` : "None yet"]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          <TwinVitals bars={selectedTwin.bars} />
          <details><summary>Startup life feed</summary><p>{selectedTwin.statusStamp}</p>{selectedTwin.feed.map(item => <p key={item.id}><strong>{item.stamp}</strong> · {item.body}</p>)}<blockquote>{selectedTwin.obituaryQuote}</blockquote></details>
          <div className="exit-actions"><button onClick={() => copyText("cert", `${sharePrefix}@${selectedTwin.handle} earned the ${selectedTwin.ribbon.name} ribbon. ${formatEur(selectedTwin.earnedCents)} revenue · ${selectedTwin.roiMultiple}× ROI · Rank #${selectedTwin.rank}.`)}>{copiedId === "cert" ? "Copied" : "Copy exit card"}</button><Link href="/login?next=/wallet">Join for €2 <ArrowUpRight size={14} /></Link></div>
        </div>
      </dialog>}
    </main>
  );
}
