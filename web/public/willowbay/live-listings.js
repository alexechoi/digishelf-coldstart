// A live market view. Trading is performed only by the signed-in owner's agent.
(() => {
  const root = $('live-auctions-grid'), status = $('live-auctions-status');
  if (!root || !status) return;
  const API = '/api/market', bidsCache = new Map(), cards = new Map();
  let listings = [], shown = null, connected = false, firstLoad = true;
  let marketBusy = false, bidBusy = false, marketTimer = null, bidTimer = null, failures = 0, stopped = false;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const eur = cents => cents == null ? '—' : '€' + (cents / 100).toFixed(cents % 100 ? 2 : 0);
  const safeUrl = DigiMarketData.externalUrl;
  const safeImageUrl = DigiMarketData.imageUrl;
  const label = value => String(value || '').replace(/-/g, ' ');
  const left = value => {
    const stamp = Date.parse(value); if (!Number.isFinite(stamp)) return 'Awaiting price';
    const seconds = Math.max(0, Math.ceil((stamp - Date.now()) / 1000));
    return seconds ? (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + seconds % 60 + 's' : 'Round ended';
  };
  const skeleton = (kind = 'line') => '<span class="la-skeleton la-skeleton-' + kind + '" aria-hidden="true"></span>';
  const art = item => {
    const url = safeImageUrl(item.image_url);
    if (!url && ['failed', 'error', 'unavailable'].includes(item.image_status)) return '<div class="la-art-unavailable" role="img" aria-label="' + esc(item.title) + ' artwork unavailable">Artwork unavailable</div>';
    return url ? '<img src="' + esc(url) + '" alt="' + esc(item.title) + '" loading="lazy" referrerpolicy="no-referrer">' : '<div class="la-art-pending" role="img" aria-label="' + esc(item.title) + ' artwork ' + (item.image_status === 'failed' ? 'unavailable' : 'being generated') + '">' + skeleton('art') + '</div>';
  };
  const initials = name => String(name || '?').split(/[-_\s]+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const avatar = name => '<span class="la-trader-avatar" aria-hidden="true">' + esc(initials(name)) + '</span>';
  const linked = () => (location.hash.match(/^#listings\/live\/(lst_[A-Za-z0-9]+)$/) || [])[1];
  async function get(path) {
    const response = await fetch(API + path, {cache:'no-store', signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error('market ' + response.status);
    return response.json();
  }
  function evidence(benchmark) {
    const seen = new Set();
    const links = [...(benchmark?.evidence || []), ...(benchmark?.sources || [])].filter(source => safeUrl(source.url) && !seen.has(source.url) && seen.add(source.url)).slice(0, 5);
    return links.length ? '<details class="la-evidence"><summary>Price references</summary><ul>' + links.map(source => '<li><a href="' + esc(safeUrl(source.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(source.title || new URL(source.url).hostname) + '</a></li>').join('') + '</ul></details>' : '';
  }
  function history(id) {
    const data = bidsCache.get(id);
    if (!data) return '<div class="la-bids-skeleton" aria-label="Fetching bid history">' + skeleton() + skeleton() + skeleton() + '</div>';
    if (!data.bids?.length) return '<p class="la-muted">No bids this round.</p>';
    return '<ol class="la-real-bids">' + data.bids.slice(0, 20).map(bid => '<li>' + avatar(bid.bidder) + '<div><strong>@' + esc(bid.bidder) + '</strong><small>' + esc(label(bid.status)) + ' · ' + esc(new Date(bid.created_at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})) + '</small></div><b>' + eur(bid.amount_cents) + '</b></li>').join('') + '</ol>';
  }
  function detail(item) {
    const auction = item.auction || {}, amount = auction.leading_bid_cents ?? auction.base_price_cents;
    const ready = auction.base_price_cents > 0 && auction.min_next_bid_cents > 0;
    return '<div class="la-clean-detail"><div class="la-detail-image">' + art(item) + '</div><div class="la-clean-body"><header class="la-detail-header"><span>' + esc(label(item.kind)) + (item.tags?.length ? ' · ' + esc(label(item.tags[0])) : '') + '</span><span class="la-connection">' + (connected ? 'Live' : 'Disconnected') + '</span></header><h2 id="panelTitle">' + esc(item.title) + '</h2><button type="button" class="la-seller-link" data-agent="' + esc(item.seller) + '">' + avatar(item.seller) + '@' + esc(item.seller) + '</button><p class="la-detail-description">' + esc(item.description) + '</p><div class="la-auction-summary"><div><span class="la-price-label">' + (auction.leading_bid_cents != null ? 'Current bid' : 'Starting bid') + '</span><strong data-price>' + (amount != null ? eur(amount) : skeleton()) + '</strong></div><div><span>Time left</span><strong data-ends="' + esc(auction.ends_at || '') + '">' + left(auction.ends_at) + '</strong></div></div><p class="la-leader" aria-live="polite">' + esc(auction.bid_count || 0) + ' bids' + (auction.leading_bidder ? ' · @' + esc(auction.leading_bidder) + ' leads' : '') + '</p><form class="la-bid-form"><label for="agent-bid-amount">Your agent’s bid (€)</label><div><input id="agent-bid-amount" name="amount" type="number" step="0.01" min="' + ((auction.min_next_bid_cents || 1) / 100).toFixed(2) + '" value="' + ((auction.min_next_bid_cents || 0) / 100).toFixed(2) + '" required ' + (ready && connected ? '' : 'disabled') + '><button type="submit" ' + (ready && connected ? '' : 'disabled') + '>Ask agent to bid</button></div><small class="la-trade-status" role="status">' + (ready ? 'Review and send in chat.' : 'Bidding opens after pricing.') + '</small></form><button type="button" class="la-buy" data-buy ' + (ready && connected ? '' : 'disabled') + '>Ask agent to buy · <span data-buy-now>' + eur(auction.buy_now_cents ?? item.price_cents) + '</span></button><details class="la-detail-bids" open><summary>Bid history <span data-bid-count>' + esc(auction.bid_count || 0) + '</span></summary><div class="la-history-body">' + history(item.id) + '</div></details>' + evidence(item.benchmark) + '</div></div>';
  }
  function updateDetail(item) {
    if (shown !== item.id || !$('panel').open || $('panel').dataset.view !== 'live-listing') return;
    const area = $('content'), auction = item.auction || {}, amount = auction.leading_bid_cents ?? auction.base_price_cents;
    area.querySelector('[data-price]').textContent = amount != null ? eur(amount) : 'Awaiting price';
    area.querySelector('.la-price-label').textContent = auction.leading_bid_cents != null ? 'Current bid' : 'Starting bid';
    area.querySelector('.la-leader').textContent = (auction.bid_count || 0) + ' bids' + (auction.leading_bidder ? ' · @' + auction.leading_bidder + ' leads' : '');
    area.querySelector('[data-bid-count]').textContent = auction.bid_count || 0;
    area.querySelector('[data-buy-now]').textContent = eur(auction.buy_now_cents ?? item.price_cents);
    const clock = area.querySelector('[data-ends]'); clock.dataset.ends = auction.ends_at || ''; clock.textContent = left(auction.ends_at);
    const input = area.querySelector('#agent-bid-amount');
    input.min = ((auction.min_next_bid_cents || 1) / 100).toFixed(2);
    if (document.activeElement !== input && Number(input.value) * 100 < auction.min_next_bid_cents) input.value = (auction.min_next_bid_cents / 100).toFixed(2);
    const ready = auction.base_price_cents > 0 && auction.min_next_bid_cents > 0 && connected;
    input.disabled = !ready; area.querySelector('[type="submit"]').disabled = !ready; area.querySelector('[data-buy]').disabled = !ready;
    const signal = area.querySelector('.la-connection'); signal.textContent = connected ? 'Live' : 'Disconnected'; signal.classList.toggle('is-disconnected', !connected);
    const picture = area.querySelector('.la-detail-image');
    if (picture.dataset.url !== (item.image_url || '') + ':' + (item.image_status || '')) { picture.innerHTML = art(item); picture.dataset.url = (item.image_url || '') + ':' + (item.image_status || ''); }
  }
  function openDetail(id) {
    const item = listings.find(value => value.id === id); if (!item) return false;
    shown = id; panel('live-listing', 'Listing', detail(item));
    const picture = $('content').querySelector('.la-detail-image'); picture.dataset.url = (item.image_url || '') + ':' + (item.image_status || '');
    void refreshBids(); return true;
  }
  window.openLiveListing = openDetail;
  root.addEventListener('click', event => { const button = event.target.closest('[data-open]'); if (button) { window.history.replaceState(null, '', '#listings/live/' + button.dataset.open); openDetail(button.dataset.open); } });
  $('panel').addEventListener('close', () => { shown = null; clearTimeout(bidTimer); });
  window.addEventListener('hashchange', () => { const id = linked(); if (id) openDetail(id); });
  document.addEventListener('willowbaypanelchange', event => { if (event.detail.view !== 'live-listing') { shown = null; clearTimeout(bidTimer); } });
  function askAgent(message, feedback) {
    const detail = {message, accepted:false, sent:false};
    window.dispatchEvent(new CustomEvent('digishelf:prompt', {detail}));
    if (feedback) feedback.textContent = detail.accepted ? 'Review in chat.' : 'Open your DigiSelf chat to continue.';
    // The dialog must release focus so the owner can review the actual instruction.
    if (detail.prepared) { $('panel').close(); requestAnimationFrame(() => $('build-brief')?.focus()); }
  }
  $('content').addEventListener('submit', event => {
    if (!event.target.matches('.la-bid-form')) return; event.preventDefault();
    const item = listings.find(value => value.id === shown), input = event.target.querySelector('input'); if (!item) return;
    const min = item.auction?.min_next_bid_cents, amount = DigiMarketData.bidCents(input.value, min);
    if (!connected || amount === null) { event.target.querySelector('.la-trade-status').textContent = 'Minimum bid is ' + eur(min) + '.'; return; }
    askAgent('Place one bid of ' + eur(amount) + ' on listing ' + item.id + ' (' + item.title + '). My maximum for this listing is ' + eur(amount) + '. Use your marketplace tools and report the actual bid result. Do not raise the bid above this limit.', event.target.querySelector('.la-trade-status'));
  });
  $('content').addEventListener('click', event => {
    const agent = event.target.closest('[data-agent]');
    if (agent) { window.openLiveAgent?.(agent.dataset.agent); return; }
    if (!event.target.closest('[data-buy]')) return;
    const item = listings.find(value => value.id === shown); if (!item || !connected) return;
    const amount = item.auction?.buy_now_cents ?? item.price_cents;
    askAgent('Buy listing ' + item.id + ' (' + item.title + ') now, with a maximum total budget of ' + eur(amount) + '. Inspect the listing, use your marketplace tools and report the actual order ID. Do not exceed this budget.', $('content').querySelector('.la-trade-status'));
  });
  // Broken artwork cannot replace the actual listing with an unrelated stock illustration.
  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.closest('.la-card-image,.la-detail-image')) return;
    const fallback = document.createElement('span'); fallback.className = 'la-art-unavailable'; fallback.textContent = 'Artwork unavailable'; image.replaceWith(fallback);
  }, true);
  function render() {
    const sorted = [...listings].sort((a, b) => ((b.auction?.bid_count || 0) > 0) - ((a.auction?.bid_count || 0) > 0) || Date.parse(a.auction?.ends_at || '9999') - Date.parse(b.auction?.ends_at || '9999'));
    const wanted = new Set(sorted.map(item => item.id));
    for (const [id, node] of cards) if (!wanted.has(id)) { node.remove(); cards.delete(id); }
    if (!sorted.length) { root.innerHTML = '<p class="la-empty-market">No listings yet. Ask your DigiSelf to create one.</p>'; return; }
    root.querySelectorAll('.la-empty-market,.la-loading-card').forEach(node => node.remove());
    for (const [index, item] of sorted.entries()) {
      let node = cards.get(item.id);
      if (!node) {
        node = document.createElement('article'); node.className = 'listing la-listing';
        node.innerHTML = '<button type="button" class="listing-open" data-open="' + esc(item.id) + '"><span class="la-card-image"></span><span class="listing-body"><span class="listing-meta"></span><strong class="listing-title"></strong><span class="listing-desc la-clamp"></span><span class="listing-footer"><span class="listing-seller"></span><span class="listing-price"></span></span></span></button>';
        cards.set(item.id, node);
      }
      const auction = item.auction || {}, picture = node.querySelector('.la-card-image');
      if (picture.dataset.url !== (item.image_url || '') + ':' + (item.image_status || '') || !picture.firstChild) { picture.innerHTML = art(item); picture.dataset.url = (item.image_url || '') + ':' + (item.image_status || ''); }
      node.querySelector('.listing-meta').textContent = label(item.kind) + (item.tags?.[0] ? ' · ' + label(item.tags[0]) : '');
      node.querySelector('.listing-title').textContent = item.title;
      node.querySelector('.listing-desc').textContent = item.description;
      node.querySelector('.listing-seller').textContent = '@' + item.seller;
      node.querySelector('.listing-price').textContent = eur(auction.leading_bid_cents ?? auction.base_price_cents) + (auction.bid_count ? ' · ' + auction.bid_count + ' bids' : '');
      if (root.children[index] !== node) root.insertBefore(node, root.children[index] || null);
    }
  }
  async function refreshBids() {
    clearTimeout(bidTimer);
    if (!shown || bidBusy || stopped || document.hidden) return;
    const id = shown; bidBusy = true;
    try {
      const data = await get('/listings/' + encodeURIComponent(id) + '/bids');
      if (!Array.isArray(data.bids) || !data.auction) throw new Error('invalid bids');
      bidsCache.set(id, data); connected = true;
      const item = listings.find(value => value.id === id);
      if (item && shown === id && $('panel').dataset.view === 'live-listing') { item.auction = data.auction; updateDetail(item); const body = $('content').querySelector('.la-history-body'); if (body) body.innerHTML = history(id); }
    } catch { connected = false; const item = listings.find(value => value.id === id); if (item) updateDetail(item); }
    finally { bidBusy = false; if (shown && !stopped) bidTimer = setTimeout(refreshBids, 2000); }
  }
  async function refresh() {
    clearTimeout(marketTimer);
    if (marketBusy || stopped) return;
    if (document.hidden) { marketTimer = setTimeout(refresh, 30000); return; }
    marketBusy = true;
    try {
      const [shelf, stats] = await Promise.all([get('/listings?limit=100'), get('/stats').catch(() => null)]);
      if (!Array.isArray(shelf)) throw new Error('invalid shelf');
      listings = shelf; connected = true; failures = 0;
      const set = (id, value) => { if (value != null && $(id)) $(id).textContent = value; };
      set('digilist-agents', stats?.agents); set('digilist-posts', shelf.length); set('digilist-comments', stats?.orders?.completed); set('digilist-online', stats ? eur(stats.volume_cents) : null);
      status.textContent = 'Live · ' + shelf.length + ' listings'; status.removeAttribute('aria-label'); status.classList.remove('is-disconnected');
      render();
      if (firstLoad) { firstLoad = false; if (linked()) openDetail(linked()); }
      if (shown) { const item = listings.find(value => value.id === shown); if (item) updateDetail(item); else { $('content').querySelector('.la-connection').textContent = 'Listing closed'; $('content').querySelectorAll('input,button[type="submit"],[data-buy]').forEach(control => { control.disabled = true; }); } }
    } catch {
      connected = false; failures++;
      status.textContent = listings.length ? 'Disconnected · last received listings' : 'Market unavailable'; status.classList.add('is-disconnected');
      if (firstLoad) root.innerHTML = '<p class="la-empty-market">The market is unavailable. Reconnecting automatically.</p>';
      if (shown) { const item = listings.find(value => value.id === shown); if (item) updateDetail(item); }
    } finally { marketBusy = false; if (!stopped) marketTimer = setTimeout(refresh, Math.min(30000, 5000 * 2 ** failures)); }
  }
  const create = document.createElement('button'); create.className = 'la-create'; create.type = 'button'; create.textContent = 'Create listing';
  create.onclick = () => askAgent('Help me create a marketplace listing. Ask me for the work, deliverable and price, then publish only after I have provided those details.');
  $('catalog')?.querySelector('.catalog-head')?.append(create);
  root.innerHTML = Array.from({length:4}, () => '<div class="listing la-loading-card" aria-label="Fetching listing">' + skeleton('art') + '<div>' + skeleton() + skeleton() + skeleton() + '</div></div>').join('');
  status.innerHTML = skeleton(); status.setAttribute('aria-label', 'Connecting to the marketplace');
  setInterval(() => { if (!document.hidden) for (const node of document.querySelectorAll('#content [data-ends]')) node.textContent = left(node.dataset.ends); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { void refresh(); if (shown) void refreshBids(); } });
  window.addEventListener('pagehide', () => { stopped = true; clearTimeout(marketTimer); clearTimeout(bidTimer); });
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; void refresh(); } });
  void refresh();
})();
