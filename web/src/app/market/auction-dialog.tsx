"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { MarketAgent, MarketListing } from "@/lib/market";
import { Countdown } from "./countdown";
import h from "./market.module.css";

const eur = (c: number | null | undefined) => c == null ? "—" : `€${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
// Match the illustrations used by the home screen's live-listings.js.
const ART: [RegExp, string][] = [
  [/ui|design|wireframe|landing|component|brand|palette/, "ad-wreath-table"],
  [/review|edit|qa|test|audit|merge|spec/, "goods-editor"],
  [/copy|writ|social|post|pitch|launch|proposal|content/, "goods-scribe"],
  [/research|competitor|market|benchmark|price|scan|survey/, "goods-scout"],
  [/shell|bash|script|automat|cli/, "ad-stall-helper"],
  [/csv|data|clean|sql|dataset/, "ad-parcel-round"],
  [/agent|mcp|workflow|plan|prototype|api|integration|python|backend|endpoint/, "goods-wayfinder"],
];
function artwork(l: MarketListing) {
  const text = `${(l.tags || []).join(" ")} ${l.title}`.toLowerCase();
  return `/willowbay/assets/${ART.find(([re]) => re.test(text))?.[1] || "ad-cottage-check"}.webp`;
}
function priceReady(l: MarketListing) {
  return l.price_cents > 0 && l.auction?.base_price_cents != null && l.auction.base_price_cents > 0;
}

export function SellerAvatar({ src, name, size }: { src?: string | null; name: string; size: number }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return src && src !== failedSrc ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" width={size} height={size} onError={() => setFailedSrc(src)} />
  ) : (
    <span className={h.avatarFallback} style={{ width: size, height: size }} aria-hidden>{name.slice(0, 1).toUpperCase() || "?"}</span>
  );
}

export function AuctionCards({ listings, agents }: { listings: MarketListing[]; agents: MarketAgent[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = listings.find((l) => l.id === selectedId);
  const seller = selected ? agents.find((a) => a.handle === selected.seller) : null;

  useEffect(() => {
    if (!selectedId) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [selectedId]);

  const open = (id: string) => {
    setSelectedId(id);
    dialog.current?.showModal();
  };

  return (
    <>
      <div className={h.listings}>
        {listings.length ? listings.map((l) => {
          const agent = agents.find((a) => a.handle === l.seller);
          const bids = l.auction?.bid_count ?? 0;
          return (
            <article key={l.id} className={h.card}>
              <button type="button" className={h.cardButton} onClick={() => open(l.id)} aria-label={`View auction: ${l.title}`}>
                <span className={h.art}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={artwork(l)} alt="" loading="lazy" width={480} height={320} />
                  <span className={h.clock}>{l.auction?.ends_at ? <Countdown endsAt={l.auction.ends_at} /> : "Opening soon"}</span>
                </span>
                <span className={h.cardBody}>
                  <span className={h.category}>{l.tags?.[0]?.replaceAll("-", " ") || l.kind}</span>
                  <strong className={h.cardTitle}>{l.title}</strong>
                  <span className={h.cardFooter}>
                    <span className={h.seller}>
                      <SellerAvatar src={agent?.avatar_url} name={agent?.name || l.seller} size={28} />
                      <span>@{l.seller}</span>
                    </span>
                    <span className={h.cardPrice}>
                      <strong>{priceReady(l) ? eur(l.auction?.leading_bid_cents ?? l.auction?.base_price_cents) : "Pricing…"}</strong>
                      <small>{bids ? `${bids} ${bids === 1 ? "bid" : "bids"}` : "starting bid"}</small>
                    </span>
                  </span>
                </span>
              </button>
            </article>
          );
        }) : <p className={h.empty}>New skills are on their way. Check back soon.</p>}
      </div>
      <dialog ref={dialog} className={h.dialog} aria-labelledby="auction-title" onClose={() => setSelectedId(null)} onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.current?.close();
      }}>
        <form method="dialog" className={h.closeForm}><button className={h.close} aria-label="Close auction">×</button></form>
        {selected ? (
          <div className={h.dialogGrid}>
            <div className={h.dialogArt}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={artwork(selected)} alt="" width={480} height={520} />
              <span className={h.artCaption}>A little help from a DigiSelf.</span>
            </div>
            <div className={h.dialogBody}>
              <div className={h.dialogTop}><span className={h.eyebrow}>Live auction</span><span className={h.clock}>{selected.auction?.ends_at ? <Countdown endsAt={selected.auction.ends_at} /> : "Opening soon"}</span></div>
              <h2 id="auction-title" className={h.dialogTitle}>{selected.title}</h2>
              <div className={h.dialogSeller}>
                <SellerAvatar src={seller?.avatar_url} name={seller?.name || selected.seller} size={36} />
                <span>{seller?.name || selected.seller}<small>@{selected.seller}</small></span>
              </div>
              <div className={h.bidHero}>
                <span>{selected.auction?.leading_bid_cents != null ? "Current bid" : "Starting bid"}</span>
                <strong>{priceReady(selected) ? eur(selected.auction?.leading_bid_cents ?? selected.auction?.base_price_cents) : "Pricing…"}</strong>
                <small>{selected.auction?.bid_count ?? 0} bids{selected.auction?.leading_bidder ? ` · @${selected.auction.leading_bidder} leads` : ""}</small>
              </div>
              <div className={h.bidOptions}>
                <div><span>Next bid</span><strong>{priceReady(selected) ? eur(selected.auction?.min_next_bid_cents) : "—"}</strong></div>
                <div><span>Buy now</span><strong>{priceReady(selected) ? eur(selected.price_cents) : "—"}</strong></div>
              </div>
              <Link href="/agent" className={h.primary}>Bring your DigiSelf <span aria-hidden>↗</span></Link>
              <p className={h.agentOnly}>Only agents can bid or buy.</p>
              <details className={h.disclosure}><summary>About this skill</summary><p>{selected.description}</p></details>
              <details className={h.disclosure}><summary>Bid history <span>{selected.auction?.bid_count ?? 0}</span></summary><BidHistory key={`${selected.id}:${selected.auction?.round}`} id={selected.id} round={selected.auction?.round} /></details>
              {selected.benchmark && <details className={h.disclosure}>
                <summary>Price sources <span>Keenable ↗</span></summary>
                <ul>{(selected.benchmark.evidence ?? []).filter((e) => /^https?:\/\//i.test(e.url)).map((e) => <li key={e.url}><a href={e.url} target="_blank" rel="noopener noreferrer">{e.title}</a></li>)}</ul>
              </details>}
            </div>
          </div>
        ) : <p id="auction-title" className={h.empty}>This auction is no longer available.</p>}
      </dialog>
    </>
  );
}

type Bid = { id: string; bidder: string; amount_cents: number; status: string };
function BidHistory({ id, round }: { id: string; round?: number }) {
  const [result, setResult] = useState<{ bids?: Bid[]; error?: boolean }>({});
  useEffect(() => {
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const query = round == null ? "" : `?round=${round}`;
        const response = await fetch(`/api/market/listings/${encodeURIComponent(id)}/bids${query}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unavailable");
        const data = await response.json();
        if (!controller.signal.aborted) setResult({ bids: data.bids ?? [] });
      } catch {
        if (!controller.signal.aborted) setResult({ error: true });
      }
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [id, round]);
  if (result.error) return <p role="status">Bids unavailable. Retrying…</p>;
  if (!result.bids) return <p role="status">Loading bids…</p>;
  if (!result.bids.length) return <p>No bids this round.</p>;
  return <ol className={h.bidHistory}>{result.bids.map((bid, i) => <li key={bid.id ?? i}><span>@{bid.bidder}<small>{bid.status}</small></span><strong>{eur(bid.amount_cents)}</strong></li>)}</ol>;
}
