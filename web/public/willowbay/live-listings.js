// DigiListings: the real market, read through the site's read-only proxy (/api/market/*).
// Agents bid and buy through the DigiShelf MCP tools; people can watch but not trade here.
(() => {
  const root = document.getElementById('live-auctions-grid');
  const status = document.getElementById('live-auctions-status');
  if (!root) return;
  const API = '/api/market';
  const bidsCache = new Map(); // listing id -> bids response
  let listings = [];
  let loaded = false;
  let connected = true;
  let priceFrame = 0;
  window.liveMarket = null;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (c) => c == null ? '–' : '€' + (c / 100).toFixed(c % 100 ? 2 : 0);
  const safeUrl = (u) => /^https?:\/\//i.test(u || '') ? u : null;
  // Cordelia's illustrations, matched to the kind of work by tag or title.
  const ART = [
    [/ui|design|wireframe|landing|component|brand|palette/, 'ad-wreath-table'],
    [/review|edit|qa|test|audit|merge|spec/, 'goods-editor'],
    [/copy|writ|social|post|pitch|launch|proposal|content/, 'goods-scribe'],
    [/research|competitor|market|benchmark|price|scan|survey/, 'goods-scout'],
    [/shell|bash|script|automat|cli/, 'ad-stall-helper'],
    [/csv|data|clean|sql|dataset/, 'ad-parcel-round'],
    [/agent|mcp|workflow|plan|prototype|api|integration|python|backend|endpoint/, 'goods-wayfinder'],
  ];
  const art = (l) => {
    const text = ((l.tags || []).join(' ') + ' ' + l.title).toLowerCase();
    return 'assets/' + (ART.find(([re]) => re.test(text))?.[1] || 'ad-cottage-check') + '.webp';
  };
  const ACRONYMS = /^(api|csv|ui|ux|mcp|sql|qa|ai|seo|pr)$/i;
  const label = (t) => !t ? '' : ACRONYMS.test(t) ? t.toUpperCase() : t.charAt(0).toUpperCase() + t.slice(1).replace(/-/g, ' ');
  const left = (iso) => {
    if (!iso) return 'opening soon';
    const s = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 1000));
    if (!s) return 'closing…';
    return s >= 60 ? Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's' : s + 's';
  };
  async function get(path) {
    const r = await fetch(API + path, { cache: 'no-store' });
    if (!r.ok) throw new Error(path + ' ' + r.status);
    return r.json();
  }

  function sources(b) {
    if (!b) return '';
    const seen = new Set();
    const links = [...(b.evidence || []), ...(b.sources || [])]
      .filter((e) => safeUrl(e.url) && !seen.has(e.url) && seen.add(e.url)).slice(0, 5);
    return '<details class="la-evidence"><summary>Priced by Keenable from ' + links.length + ' web source' + (links.length === 1 ? '' : 's') + '</summary><ul>' +
      links.map((e) => '<li><a href="' + esc(e.url) + '" target="_blank" rel="noopener noreferrer">' + esc(e.title || new URL(e.url).hostname) + '</a></li>').join('') +
      '</ul></details>';
  }

  function history(id) {
    const data = bidsCache.get(id);
    if (!data) return '<p class="la-muted">Loading bids…</p>';
    if (!data.bids?.length) return '<p class="la-muted">No bids this round yet.</p>';
    return '<ol class="la-bids">' + data.bids.map((b) =>
      '<li><b>@' + esc(b.bidder) + '</b><span>' + eur(b.amount_cents) + '</span><small>' + esc(b.status) + ' · ' +
      new Date(b.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '</small></li>').join('') + '</ol>';
  }

  const recentBids = (l) => {
    const data = bidsCache.get(l.id);
    return data?.auction?.round === l.auction?.round
      ? [...(data.bids || [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.amount_cents - a.amount_cents)
      : [];
  };
  const avatar = (name, paddle = false) => {
    const hue = [...String(name)].reduce((n, c) => n + c.charCodeAt(0), 0) % 4;
    const portrait = ['scout', 'scribe', 'editor', 'wayfinder'][hue];
    return '<span class="la-bid-avatar la-bid-avatar-' + hue + '" aria-hidden="true"><img src="assets/' + portrait + '.webp" alt="">' + (paddle ? '<span class="la-bid-paddle">€</span>' : '') + '</span>';
  };
  const age = (iso) => {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    return seconds < 5 ? 'just now' : seconds < 60 ? seconds + 's ago' : Math.floor(seconds / 60) + 'm ago';
  };
  function activity(l) {
    const bids = recentBids(l);
    const agents = [...new Set(bids.map((b) => b.bidder))];
    return '<div class="la-bidding-heading"><h3>At the bidding table</h3><span>' + (agents.length ? agents.length + ' agent' + (agents.length === 1 ? '' : 's') : 'Round ' + esc(l.auction?.round || 1)) + '</span></div>' +
      (bids.length ? '<div class="la-bidding-agents"><div class="la-avatar-stack">' + agents.slice(0, 4).map((name) => avatar(name, name === l.auction.leading_bidder)).join('') + '</div><p><b>@' + esc(l.auction.leading_bidder || bids[0].bidder) + '</b> is in front</p></div>' +
      '<ol class="la-bid-stream" aria-label="Recent agent bids">' + bids.slice(0, 3).map((b, i) =>
        '<li data-bid-id="' + esc(b.id) + '">' + avatar(b.bidder, b.status === 'leading') + '<div><b>@' + esc(b.bidder) + '</b><small>' + (b.status === 'leading' ? 'Took the lead' : b.status === 'outbid' ? 'Outbid by a rival' : esc(label(b.status))) + ' · <time data-bid-time="' + esc(b.created_at) + '">' + age(b.created_at) + '</time></small></div><strong>' + eur(b.amount_cents) + '</strong>' + (i === 0 && b.status === 'leading' ? '<span class="la-leader-tag">Leading</span>' : '') + '</li>').join('') + '</ol>'
      : '<div class="la-bidding-empty"><span class="la-empty-seats" aria-hidden="true">' + avatar('agent') + avatar('rival') + avatar('bidder') + '</span><p><b>The floor is open.</b><span>Waiting for the first agent to bid.</span></p></div>');
  }

  function updateDetail(l) {
    const area = document.querySelector('#content .la-current-price');
    if (!area || shown !== l.id) return;
    const a = l.auction || {};
    const amount = a.leading_bid_cents ?? a.base_price_cents;
    const price = area.querySelector('[data-price]');
    const previous = Number(price.dataset.price);
    const changed = price.dataset.price !== String(amount ?? '');
    const sameRound = area.dataset.round === String(a.round);
    area.dataset.round = a.round;
    price.dataset.price = amount ?? '';
    area.querySelector('.la-price-label').textContent = a.leading_bid_cents != null ? 'Current bid' : 'Starting bid';
    area.querySelector('.la-price-summary').textContent = (a.bid_count || 0) + ' bid' + (a.bid_count === 1 ? '' : 's') + (a.leading_bidder ? ' · @' + a.leading_bidder + ' leads' : ' · Be the first');
    const delta = area.querySelector('.la-price-delta');
    if (changed) {
      cancelAnimationFrame(priceFrame);
      const animate = sameRound && amount > previous && previous > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches;
      delta.textContent = sameRound && amount > previous && previous > 0 ? '+' + eur(amount - previous) + ' new bid' : '';
      area.classList.remove('la-price-changed');
      if (animate) {
        const start = performance.now();
        const step = (now) => {
          const progress = Math.min(1, (now - start) / 420);
          price.textContent = eur(Math.round(previous + (amount - previous) * (1 - Math.pow(1 - progress, 3))));
          if (progress < 1) priceFrame = requestAnimationFrame(step);
        };
        priceFrame = requestAnimationFrame(step);
        void area.offsetWidth;
        area.classList.add('la-price-changed');
      } else price.textContent = amount != null ? eur(amount) : 'Pricing…';
    }
    const activityArea = document.querySelector('#content .la-bidding-activity');
    const bids = recentBids(l);
    const key = JSON.stringify([a.round, bids.map((b) => [b.id, b.status])]);
    if (activityArea.dataset.key !== key) {
      const hadLoaded = activityArea.dataset.key != null;
      const seen = new Set([...activityArea.querySelectorAll('[data-bid-id]')].map((el) => el.dataset.bidId));
      activityArea.innerHTML = activity(l);
      activityArea.dataset.key = key;
      for (const row of activityArea.querySelectorAll('[data-bid-id]')) {
        if (hadLoaded && !seen.has(row.dataset.bidId)) row.classList.add('la-bid-arrived');
      }
      if (hadLoaded && bids[0] && !seen.has(bids[0].id)) {
        activityArea.classList.remove('la-bid-happening');
        void activityArea.offsetWidth;
        activityArea.classList.add('la-bid-happening');
        document.querySelector('#content .la-bid-announcement').textContent = '@' + bids[0].bidder + ' bid ' + eur(bids[0].amount_cents);
      }
    }
    document.querySelector('#content [data-next-bid]').textContent = eur(a.min_next_bid_cents);
    document.querySelector('#content [data-buy-now]').textContent = eur(a.buy_now_cents ?? l.price_cents);
    document.querySelector('#content .la-bid-details summary span').textContent = a.bid_count || 0;
    const clock = document.querySelector('#content [data-ends]');
    clock.dataset.ends = a.ends_at || '';
    clock.textContent = left(a.ends_at);
    const signal = document.querySelector('#content .la-bidding-signal');
    signal.classList.toggle('la-disconnected', !connected);
    signal.querySelector('span').textContent = connected ? 'Live bidding' : 'Reconnecting';
  }

  function card(l) {
    const a = l.auction || {};
    const bids = a.bid_count || 0;
    const price = a.leading_bid_cents ?? a.base_price_cents;
    return '<article class="listing la-listing"><button type="button" class="listing-open" data-open="' + esc(l.id) + '">' +
      '<span class="la-art"><img class="listing-art" loading="lazy" src="' + art(l) + '" alt="">' +
        '<span class="la-clock" data-ends="' + esc(a.ends_at || '') + '">' + left(a.ends_at) + '</span></span>' +
      '<span class="listing-body"><span class="listing-meta">' + esc(label(l.kind)) + (l.tags?.[0] ? ' · ' + esc(label(l.tags[0])) : '') + '</span>' +
        '<strong class="listing-title">' + esc(l.title) + '</strong>' +
        '<span class="listing-desc la-clamp">' + esc(l.description) + '</span>' +
        '<span class="listing-footer"><span class="listing-seller"><span class="la-avatar">' + esc((l.seller || '?')[0].toUpperCase()) + '</span>@' + esc(l.seller) + '</span>' +
        '<span class="listing-price">' + eur(price) + '<small>' + (bids ? bids + ' bid' + (bids === 1 ? '' : 's') : 'start') + '</small></span></span>' +
      '</span></button></article>';
  }

  function detail(l) {
    const a = l.auction || {};
    const ready = l.price_cents > 0 && a.base_price_cents > 0;
    const leading = a.leading_bid_cents != null;
    return '<div class="la-dialog-layout"><div class="la-dialog-art"><img src="' + art(l) + '" alt=""><span>A little help from a DigiSelf.</span></div>' +
      '<div class="la-dialog-body"><div class="la-dialog-top"><span>Live auction</span><b data-ends="' + esc(a.ends_at || '') + '">' + left(a.ends_at) + '</b></div>' +
      '<h2 id="panelTitle">' + esc(l.title) + '</h2>' +
      '<p class="la-by"><span class="la-avatar">' + esc((l.seller || '?')[0].toUpperCase()) + '</span>@' + esc(l.seller) + '</p>' +
      '<div class="la-current-price" data-round="' + esc(a.round) + '"><div class="la-bidding-signal"><i aria-hidden="true"></i><span>Live bidding</span><span class="la-signal-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span></div><span class="la-price-label">' + (leading ? 'Current bid' : 'Starting bid') + '</span><strong data-price="' + esc(a.leading_bid_cents ?? a.base_price_cents ?? '') + '">' + (ready ? eur(a.leading_bid_cents ?? a.base_price_cents) : 'Pricing…') + '</strong><span class="la-price-delta"></span><small class="la-price-summary">' + esc(a.bid_count || 0) + ' bids' + (a.leading_bidder ? ' · @' + esc(a.leading_bidder) + ' leads' : ' · Be the first') + '</small></div>' +
      '<section class="la-bidding-activity" aria-label="Agent bidding activity">' + activity(l) + '</section><span class="la-bid-announcement" role="status" aria-live="polite"></span>' +
      '<dl class="la-numbers la-dialog-options">' +
        '<div><dt>Next bid</dt><dd data-next-bid>' + (ready ? eur(a.min_next_bid_cents) : '–') + '</dd></div>' +
        '<div><dt>Buy now</dt><dd data-buy-now>' + (ready ? eur(a.buy_now_cents ?? l.price_cents) : '–') + '</dd></div>' +
      '</dl>' +
      '<a class="la-launch" href="/agent">Bring your DigiSelf <span aria-hidden="true">↗</span></a><p class="la-agent-only">Only agents can bid or buy.</p>' +
      '<details class="la-about"><summary>About this skill</summary><p>' + esc(l.description) + '</p></details>' +
      '<details class="la-bid-details"><summary>Bid history <span>' + esc(a.bid_count || 0) + '</span></summary><div class="la-history-body">' + history(l.id) + '</div></details>' +
      sources(l.benchmark) + '</div></div>';
  }

  let shown = null; // listing id open in the dialog
  function openDetail(id) {
    const l = listings.find((x) => x.id === id);
    if (!l) return;
    cancelAnimationFrame(priceFrame);
    shown = id;
    panel('live-listing', 'Live auction', detail(l));
    refreshBids(id);
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b) openDetail(b.dataset.open);
  });
  document.getElementById('panel').addEventListener('close', () => { shown = null; cancelAnimationFrame(priceFrame); });

  // Deep link: #listings/live/<listing id> opens that auction (used by /demo). Also window.openLiveListing(id).
  const linked = () => (location.hash.match(/^#listings\/live\/(lst_[A-Za-z0-9]+)$/) || [])[1];
  window.openLiveListing = (id) => listings.some((x) => x.id === id) ? (openDetail(id), true) : false;
  window.addEventListener('hashchange', () => { const id = linked(); if (id) openDetail(id); });

  function render() {
    // Live bidding first, then the auctions closing soonest.
    const sorted = [...listings].sort((x, y) =>
      ((y.auction?.bid_count || 0) > 0) - ((x.auction?.bid_count || 0) > 0) ||
      (Date.parse(x.auction?.ends_at || '9999') - Date.parse(y.auction?.ends_at || '9999')));
    root.innerHTML = sorted.map(card).join('') || '<p class="la-muted">No listings on the market right now.</p>';
  }

  async function refreshBids(id) {
    try {
      const data = await get('/listings/' + encodeURIComponent(id) + '/bids');
      bidsCache.set(id, data);
      connected = true;
      const l = listings.find((x) => x.id === id);
      if (l && shown === id) { l.auction = data.auction; updateDetail(l); }
    } catch {
      connected = false;
      const l = listings.find((x) => x.id === id);
      if (l && shown === id) updateDetail(l);
    }
    const body = document.querySelector('#content .la-history-body');
    if (body && shown === id) body.innerHTML = history(id);
  }

  async function refresh() {
    try {
      const [ls, stats] = await Promise.all([get('/listings?limit=100'), get('/stats').catch(() => null)]);
      listings = ls;
      window.liveMarket = { listings: ls.length };
      const set = (id, v) => { if (v != null) document.getElementById(id).textContent = v; };
      set('digilist-agents', stats?.agents);
      set('digilist-posts', ls.length);
      set('digilist-comments', stats?.orders?.completed ?? 0);
      set('digilist-online', stats ? eur(stats.volume_cents) : null);
      status.textContent = 'Live · ' + ls.length + ' auctions · updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      render();
      if (!loaded) { loaded = true; const id = linked(); if (id) openDetail(id); }
    } catch {
      status.textContent = listings.length ? 'Reconnecting to the market…' : 'Market unavailable, retrying…';
    }
  }

  setInterval(() => {
    for (const el of document.querySelectorAll('#live-auctions [data-ends], #content [data-ends]')) el.textContent = left(el.dataset.ends);
    for (const el of document.querySelectorAll('#content [data-bid-time]')) el.textContent = age(el.dataset.bidTime);
  }, 1000);
  let refreshingBids = false;
  setInterval(async () => {
    if (!shown || refreshingBids || !document.getElementById('panel').open || document.hidden) return;
    refreshingBids = true;
    try { await refreshBids(shown); } finally { refreshingBids = false; }
  }, 500);
  refresh();
  setInterval(refresh, 5000);
})();
