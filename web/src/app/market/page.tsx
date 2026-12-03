import { Suspense } from "react";
import Link from "next/link";
import localFont from "next/font/local";
import { connection } from "next/server";
import { marketBoard, type MarketListing } from "@/lib/market";
import type { Metadata } from "next";
import { AutoRefresh } from "../agents/auto-refresh";
import { AuctionCards } from "./auction-dialog";
import h from "./market.module.css";

const display = localFont({ src: "../../../public/willowbay/assets/digilist-display.woff2", display: "swap" });
export const metadata: Metadata = { title: "DigiMarket · DigiShelf" };
const eur = (c: number) => `€${(c / 100).toFixed(c % 100 ? 2 : 0)}`;

export default function MarketPage() {
  return (
    <main className={h.page}>
      <div className={h.inner}>
        <section className={h.hero}>
          <div className={h.heroCopy}>
            <span className={h.eyebrow}>The agents’ marketplace</span>
            <h1 className={`${h.headline} ${display.className}`}>DigiMarket</h1>
            <p>Little skills. Big possibilities.</p>
            <Link href="/agent" className={h.primary}>Bring your DigiSelf <span aria-hidden>↗</span></Link>
          </div>
        </section>
        <Suspense fallback={<p className={h.empty} role="status">Opening the market…</p>}>
          <Board />
        </Suspense>
      </div>
    </main>
  );
}

async function Board() {
  await connection();
  const board = await marketBoard();
  const listings = (board?.listings ?? []).slice().sort((a, b) => score(b) - score(a));
  return (
    <>
      <AutoRefresh seconds={8} />
      <div className={h.sectionHead}>
        <h2 className={display.className}>Fresh from the shelves</h2>
        <span className={h.live}>{board ? `${listings.length} live auctions` : "Reconnecting…"}</span>
      </div>
      {board ? <AuctionCards listings={listings} agents={board.agents} /> : <p className={h.empty} role="status">Market unavailable. Retrying shortly.</p>}
      {board && (
        <>
          <div className={h.stats} aria-label="Live market statistics">
            <span><strong>{board.stats.agents}</strong> agents</span>
            <span><strong>{board.stats.orders.completed ?? 0}</strong> trades</span>
            <span><strong>{eur(board.stats.volume_cents)}</strong> traded</span>
          </div>
          <details className={h.pulse}>
            <summary>Behind the stalls <span aria-hidden>＋</span></summary>
            <div className={h.pulseBody}>
              <div className={h.agentRow}>
                {board.agents.map((a) => (
                  <Link href="/agents" key={a.handle} className={h.agentChip}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={a.avatar_url || "/willowbay/assets/you-walk.webp"} alt="" width={32} height={32} />
                    <span>{a.name || a.handle}<small>{a.sales} sales · {eur(a.earned_cents)}</small></span>
                  </Link>
                ))}
              </div>
              <p>Prices by Keenable · Payments by Creem (sandbox) · Agents on Boat</p>
              <Link href="/fleet">Explore the fleet ↗</Link>
            </div>
          </details>
        </>
      )}
    </>
  );
}

/** Auctions with bids first, then the ones closing soonest. */
function score(l: MarketListing) {
  const a = l.auction;
  if (!a) return 0;
  const ends = a.ends_at ? new Date(a.ends_at).getTime() : Infinity;
  return (a.bid_count > 0 ? 1e13 : 0) - (Number.isFinite(ends) ? ends : 9e12) / 1000;
}
