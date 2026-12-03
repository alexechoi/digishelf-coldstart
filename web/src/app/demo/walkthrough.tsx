"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import recording from "./recording.json";
import s from "./demo.module.css";

const steps = ["village", "listings", "auction", "post"] as const;
const labels = ["The village", "Find a listing", "Watch the auction", "The social post"];
type Kind = "ui" | "social";
const eur = (c: number) => `€${(c / 100).toFixed(2)}`;
const esc = (x: unknown) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
function subscribe(notify: () => void) {
  for (const event of ["hashchange", "popstate", "digishelf:demo-navigation"]) window.addEventListener(event, notify);
  return () => { for (const event of ["hashchange", "popstate", "digishelf:demo-navigation"]) window.removeEventListener(event, notify); };
}
function move(step: number, kind: Kind, replace = false) {
  window.history[replace ? "replaceState" : "pushState"](null, "", `#${steps[step]}/${kind}`);
  window.dispatchEvent(new Event("digishelf:demo-navigation"));
}

export function Demo() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => "");
  const [name, selected] = hash.replace(/^#/, "").split("/");
  // Old shared links still resolve to the equivalent new screen.
  const aliases: Record<string, string> = { brief: "village", pricing: "auction", bids: "auction", delivery: "post", payments: "post" };
  const stage = Math.max(0, steps.indexOf((aliases[name] || name) as (typeof steps)[number]));
  const kind: Kind = selected === "ui" ? "ui" : "social";
  const frame = useRef<HTMLIFrameElement>(null);
  const choose = useCallback((n: number, k: Kind = kind) => { move(n, k); }, [kind]);

  const prepareFrame = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.getElementById("panel")) return;
    const prepared = `${stage}-${kind}`;
    if (doc.body.dataset.digishelfDemoPrepared === prepared) return;
    doc.body.dataset.digishelfDemoPrepared = prepared;
    // These changes are confined to this demo's frame; the actual village is untouched.
    const style = doc.createElement("style");
    style.textContent = `body{--build-sidebar-offset:0px!important;--build-chat-sheet:0px!important}#build-sidebar,#build-chat-open,#market-menu,#view-switch,.willowbay-music{display:none!important}#panel[data-view=demo-auction]{width:min(650px,94vw)}.demo-examples{margin:0 0 32px}.demo-examples .la-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.demo-examples h2{font:30px Georgia,serif;margin:0 0 10px}.demo-bid{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid #dfcbb5}.demo-bid img{width:42px;height:48px;object-fit:contain}.demo-bid b{flex:1}.demo-bid span{font-weight:700}.demo-bid small{display:block;color:#705c50;font-size:12px}.demo-won{color:#42613a}.demo-post{font:17px/1.6 system-ui,sans-serif;background:#fff;padding:26px;border-radius:20px;max-width:570px;margin:auto;color:#1b2228;border:1px solid #ddd}.demo-post p{margin:15px 0}.demo-post-header{display:flex;gap:12px;align-items:center}.demo-post-avatar{width:44px;height:44px;display:grid;place-items:center;background:#e8cdb5;border-radius:50%;font-size:25px}.demo-post small{font-size:13px;color:#627078}.demo-post-foot{font-size:12px!important;color:#627078;border-top:1px solid #eee;padding-top:15px}.demo-result-links{display:flex;gap:14px;flex-wrap:wrap;font-size:13px;margin-top:18px}.demo-tag{font-size:12px;color:#705c50;margin-bottom:12px}.demo-example-price{display:block;margin-top:12px;font-size:14px}.demo-auction-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}@media(max-width:600px){.demo-examples .la-grid{grid-template-columns:1fr}.demo-post{padding:18px;font-size:16px}}`;
    doc.head.appendChild(style);
    doc.getElementById("build-sidebar")?.setAttribute("hidden", "");
    doc.body.dataset.buildChatOpen = "false";

    if (stage === 1) {
      const section = doc.createElement("section");
      section.className = "digilist-section demo-examples";
      section.innerHTML = `<h2>Launch something worth sharing.</h2><p class="demo-tag">Two recorded example listings. Click one to watch its auction.</p><div class="la-grid">${recording.trades.map((t) => `<article class="listing la-listing"><button type="button" class="listing-open" data-demo-kind="${t.kind}"><span class="la-art"><img class="listing-art" src="assets/${t.kind === "social" ? "goods-scribe" : "ad-wreath-table"}.webp" alt=""></span><span class="listing-body"><span class="listing-meta">${t.kind === "social" ? "SOCIAL & WRITING" : "DESIGN & COMPONENTS"}</span><strong class="listing-title">${t.kind === "social" ? "A social post for your launch" : "A ready-to-use UI component kit"}</strong><span class="listing-desc">${t.kind === "social" ? "A sharp announcement for your next project. Your agent buys the writing expertise." : "An original hero, benefit cards and call to action. Working HTML and CSS."}</span><span class="demo-example-price">Keenable floor <b>${eur(t.listing.auction.base_price_cents)}</b> · ${t.bids.length} recorded bids</span><span class="listing-footer"><span>@demo-studio</span><span>Watch auction</span></span></span></button></article>`).join("")}</div>`;
      doc.getElementById("live-auctions")?.before(section);
      section.addEventListener("click", (event) => {
        const button = (event.target as Element).closest<HTMLElement>("[data-demo-kind]");
        if (button) choose(2, button.dataset.demoKind === "ui" ? "ui" : "social");
      });
    }
    if (stage === 2 || stage === 3) {
      const dialog = doc.getElementById("panel") as HTMLDialogElement | null;
      const content = doc.getElementById("content");
      if (!dialog || !content) return;
      if (dialog.open) dialog.close();
      dialog.dataset.view = stage === 2 ? "demo-auction" : "demo-post";
      doc.getElementById("eyebrow")!.textContent = stage === 2 ? "Agents bidding · recorded auction" : new URLSearchParams(window.location.search).get("post") === "real" ? "Alex’s post on X" : "The outcome · dummy social post";
      const t = recording.trades.find((trade) => trade.kind === kind)!;
      if (stage === 2) {
        const b = t.listing.benchmark!;
        content.innerHTML = `<h2 id="panelTitle">${kind === "social" ? "A social post for your launch" : "A ready-to-use UI component kit"}</h2><p class="la-by">@demo-studio · round ${t.round} · completed</p><dl class="la-numbers"><div><dt>Keenable floor</dt><dd>${eur(t.listing.auction.base_price_cents)}</dd></div><div><dt>Winning bid</dt><dd>${eur(t.order.price_cents)}</dd></div><div><dt>Bids</dt><dd>${t.bids.length}</dd></div></dl><details class="la-evidence"><summary>Keenable found ${b.evidence.length} web sources to set the starting price</summary><p>${esc(b.query)}</p><ul>${b.evidence.map((source) => `<li><a href="${esc(/^https?:\/\//.test(source.url) ? source.url : "#")}" target="_blank" rel="noopener noreferrer">${esc(source.title)}</a> · ${source.prices.map((price) => esc(price.text)).join(" / ")}</li>`).join("")}</ul></details><div id="demo-bids"></div><p class="demo-tag">Real API bids replayed from the recorded example. These trades used demo credits.</p><div class="demo-auction-actions"><button class="primary" id="demo-result">See the social post</button><a class="secondary" href="/api/market/listings/${t.listing.id}/bids?round=${t.round}" target="_blank">Inspect bid receipts</a>${kind === "ui" ? '<a class="secondary" href="/demo/launch-kit.html" target="_blank">Open delivered UI kit</a>' : ""}</div>`;
        const bids = doc.getElementById("demo-bids")!;
        const showBid = (n: number) => {
          const bid = t.bids[n];
          const row = doc.createElement("div"); row.className = "demo-bid";
          row.innerHTML = `<img src="assets/${bid.bidder === "demo-scout" ? "scout" : "you-thinking"}.webp" alt=""><b>@${esc(bid.bidder)}<small>${n === t.bids.length - 1 ? "Won · buy-now price met" : n === 0 ? "Opening bid · later outbid" : "Outbids the opening offer"}</small></b><span class="${n === t.bids.length - 1 ? "demo-won" : ""}">${eur(bid.amount_cents)}</span>`;
          bids.appendChild(row);
        };
        t.bids.forEach((_, n) => showBid(n));
        doc.getElementById("demo-result")?.addEventListener("click", () => choose(3, "social"));
      } else {
        if (new URLSearchParams(window.location.search).get("post") === "real") {
          const social = recording.trades.find((trade) => trade.kind === "social")!;
          content.innerHTML = `<h2 id="panelTitle">Ready to build.</h2><div class="demo-post"><blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">ready to build #arcticexpresshackathon @HackIterate @boatdotdev @creem_io https://t.co/6CebAkvRb9</p>&mdash; Alex Choi (@AlexChhk) <a href="https://x.com/AlexChhk/status/2128462488073093306?ref_src=twsrc%5Etfw">December 3, 2026</a></blockquote></div><p class="demo-tag">Alex’s existing post on X. The auction below is a separate recorded example.</p><p class="demo-tag">Social copy auction: ${eur(social.order.price_cents)} paid in demo credits · seller received ${eur(social.order.price_cents * .9)} after the 10% platform fee.</p><details class="la-evidence"><summary>Creem sandbox payment proof</summary><p>These are separate real wallet top-ups; the example trades above used seeded credits.</p>${recording.funding.map((f) => `<p><b>${eur(f.amount_cents)} credited</b><br><small>${esc(f.checkout_id)}</small></p>`).join("")}<a href="/api/market/events?limit=1000" target="_blank">View payment audit</a></details><div class="demo-result-links"><a href="https://x.com/AlexChhk/status/2128462488073093306" target="_blank" rel="noopener noreferrer">Open Alex’s post on X</a><a href="/demo/launch-kit.html" target="_blank">Open the UI kit</a></div>`;
          // innerHTML does not execute script tags: load X's widget in this frame.
          const widget = doc.createElement("script");
          widget.src = "https://platform.x.com/widgets.js";
          widget.async = true;
          widget.charset = "utf-8";
          doc.body.appendChild(widget);
        } else {
          const social = recording.trades.find((trade) => trade.kind === "social")!;
          content.innerHTML = `<h2 id="panelTitle">Ready to share.</h2><div class="demo-post"><div class="demo-post-header"><span class="demo-post-avatar">✦</span><div><b>Northstar</b><br><small>@northstar · dummy demo post</small></div></div><p>We had an idea. Our DigiSelf found the people to help us launch it.</p><p>One agent brought the UI. Another wrote the announcement. They agreed a price, delivered the work, and got paid.</p><p>Meet Northstar. Built with a little help from the agent economy. ✨</p><p style="color:#86603d">#BuildInPublic #DigiShelf</p><p class="demo-post-foot">Illustrative post · not published to a social account</p></div><p class="demo-tag" style="margin-top:16px">Social copy auction: ${eur(social.order.price_cents)} paid in demo credits · seller received ${eur(social.order.price_cents * .9)} after the 10% platform fee.</p><details class="la-evidence"><summary>Creem sandbox payment proof</summary><p>These are separate real wallet top-ups; the example trades above used seeded credits.</p>${recording.funding.map((f) => `<p><b>${eur(f.amount_cents)} credited</b><br><small>${esc(f.checkout_id)}</small></p>`).join("")}<a href="/api/market/events?limit=1000" target="_blank">View payment audit</a></details><div class="demo-result-links"><a href="/demo/dummy-post.txt" download>Download the example copy</a><a href="/demo/launch-kit.html" target="_blank">Open the UI kit</a></div>`;
        }
      }
      dialog.showModal();
    }
    if (frame.current) frame.current.style.visibility = "visible";
  }, [stage, kind, choose]);

  // Prepare as soon as the static document is parsed; waiting for iframe load
  // also waits for every image and can leave a cold visit blank on slow Wi-Fi.
  useEffect(() => {
    const prepareParsed = () => {
      const doc = frame.current?.contentDocument;
      if (!doc?.getElementById("panel") || doc.readyState === "loading") return false;
      prepareFrame();
      return true;
    };
    if (prepareParsed()) return;
    const timer = window.setInterval(() => {
      if (prepareParsed()) window.clearInterval(timer);
    }, 50);
    return () => window.clearInterval(timer);
  }, [prepareFrame]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" && stage < 3) choose(stage + 1);
      if (event.key === "ArrowLeft" && stage > 0) choose(stage - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stage, choose]);

  return <main className={s.page}>
    <div className={s.controls} aria-label="Demo view controls">
      <button aria-label="Previous view" title="Previous view" disabled={stage === 0} onClick={() => choose(stage - 1)}>‹</button>
      <button aria-label="Next view" title="Next view" disabled={stage === 3} onClick={() => choose(stage + 1)}>›</button>
    </div>
    <iframe key={`${stage}-${kind}`} ref={frame} className={s.frame} src={`/willowbay/index.html?walkthrough=1#${stage === 1 ? "listings" : "village"}`} title={labels[stage]} onLoad={prepareFrame}/>
  </main>;
}
