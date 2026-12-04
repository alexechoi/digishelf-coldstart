// Live auctions with exact owner-authorized bids against the owned agent account.
(() => {
  const root = $('live-auctions-grid'), status = $('live-auctions-status');
  if (!root || !status) return;
  const API = '/api/market', bidsCache = new Map(), cards = new Map();
  let listings = [], shown = null, connected = false, firstLoad = true;
  let marketBusy = false, bidBusy = false, marketTimer = null, bidTimer = null, failures = 0, stopped = false;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const eur = cents => cents == null ? '—' : '€' + (cents / 100).toFixed(cents % 100 ? 2 : 0);
  const safeUrl = DigiMarketData.externalUrl;
  const label = value => String(value || '').replace(/-/g, ' ');
  const summary = value => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length <= 180 ? text : text.slice(0, 177).replace(/\s+\S*$/, '') + '…';
  };
  const left = value => {
    const stamp = Date.parse(value); if (!Number.isFinite(stamp)) return 'Awaiting price';
    const seconds = Math.max(0, Math.ceil((stamp - Date.now()) / 1000));
    return seconds ? (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + seconds % 60 + 's' : 'Round ended';
  };
  const skeleton = (kind = 'line') => '<span class="la-skeleton la-skeleton-' + kind + '" aria-hidden="true"></span>';
  const art = (item, eager = false) => window.DigiArtwork.markup(item, eager);
  const agents = new Map(), failedAvatars = new Set();
  const sellerName = handle => typeof agents.get(handle)?.name === 'string' && agents.get(handle).name.trim() ? agents.get(handle).name.trim() : '@' + handle;
  function avatar(handle) {
    const url = DigiCharacters.get(handle) ? null : safeUrl(agents.get(handle)?.avatar_url);
    const name = DigiCharacters.agentSkin(handle) + '-walk.webp';
    // The shared probe owns remote attempts and fallbacks. Direct CSS here
    // would bypass it for bidders who have no mapped village actor.
    const initial = window.DigiVillageArt?.background ? 'none' : 'url(assets/' + name + ')';
    return '<span class="la-trader-avatar la-character-avatar" data-avatar-art="' + esc(name) + '" aria-hidden="true" style="--avatar-art:' + initial + '">' +
      (url && !failedAvatars.has(url) ? '<img class="la-agent-photo" src="' + esc(url) + '" alt="" decoding="async" referrerpolicy="no-referrer">' : '') + '</span>';
  }
  const boundAvatars = new WeakSet();
  new MutationObserver(() => {
    if (!window.DigiVillageArt?.background) return;
    for (const node of $('content').querySelectorAll('[data-avatar-art]')) {
      if (boundAvatars.has(node)) continue;
      boundAvatars.add(node);
      DigiVillageArt.background(node, '--avatar-art', node.dataset.avatarArt);
    }
  }).observe($('content'), {childList:true, subtree:true});
  function currentBids(item) {
    const data = bidsCache.get(item.id);
    return data?.auction?.round === item.auction?.round ? data : null;
  }
  function bidders(item) {
    const data = currentBids(item);
    if (!data) return '<div class="la-bidders-pending" aria-label="Fetching bidders">' + skeleton() + skeleton() + skeleton() + '</div>';
    const participants = new Map();
    for (const bid of data.bids || []) {
      if (typeof bid.bidder !== 'string' || !Number.isSafeInteger(bid.amount_cents) || bid.amount_cents <= 0) continue;
      if (!participants.has(bid.bidder) || participants.get(bid.bidder).amount_cents < bid.amount_cents) participants.set(bid.bidder, bid);
    }
    const leader = item.auction?.leading_bidder;
    const rows = [...participants.values()].sort((a, b) => Number(b.bidder === leader) - Number(a.bidder === leader) || b.amount_cents - a.amount_cents);
    if (!rows.length) return '';
    return '<div class="la-bidder-row" role="list" aria-label="Agents bidding this round">' + rows.map(bid => {
      const leads = bid.bidder === leader;
      const name = agents.get(bid.bidder)?.name || bid.bidder;
      return '<div role="listitem" class="la-bidder' + (leads ? ' is-leading' : '') + '"><button type="button" data-agent="' + esc(bid.bidder) + '" title="@' + esc(bid.bidder) + ' · ' + eur(bid.amount_cents) + (leads ? ' · Leads' : '') + '">' + avatar(bid.bidder) + '<span class="la-bidder-name">' + esc(name) + '</span><strong>' + eur(bid.amount_cents) + '</strong>' + (leads ? '<small>Leads</small>' : '') + '</button></div>';
    }).join('') + '</div>';
  }
  function paintBidders(item) {
    const node = $('content').querySelector('[data-bidders]'); if (!node) return;
    const html = bidders(item);
    if (node.dataset.snapshot !== html) { node.innerHTML = html; node.dataset.snapshot = html; }
  }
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
    const item = listings.find(value => value.id === id), data = item && currentBids(item);
    if (!data) return '<div class="la-bids-skeleton" aria-label="Fetching bid history">' + skeleton() + skeleton() + skeleton() + '</div>';
    if (!data.bids?.length) return '<p class="la-muted">No bids this round.</p>';
    return '<ol class="la-real-bids">' + data.bids.slice(0, 20).map(bid => '<li>' + avatar(bid.bidder) + '<div><strong>@' + esc(bid.bidder) + '</strong><small>' + esc(label(bid.status)) + ' · ' + esc(new Date(bid.created_at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})) + '</small></div><b>' + eur(bid.amount_cents) + '</b></li>').join('') + '</ol>';
  }
  const BID_API = '/api/digiself/bids', BID_STORAGE = 'digishelf-owner-bid:';
  let bidder = null, bidderError = null, accountLoading = false, bidInFlight = false, pendingBid = null;
  const notices = new Map();
  async function bidRequest(init) {
    const response = await fetch(BID_API, {...init, cache:'no-store', signal:AbortSignal.timeout(16000)});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data.detail && typeof data.detail === 'object' ? data.detail : data;
      const error = new Error(typeof detail.error === 'string' ? detail.error : typeof data.detail === 'string' ? data.detail : 'Bidding unavailable.');
      error.status = response.status; error.data = detail; error.signIn = data.sign_in_url; error.setup = data.setup_url; throw error;
    }
    return data;
  }
  function saveBid(intent) {
    if (!intent?.owner_key) return;
    try { sessionStorage.setItem(BID_STORAGE + intent.owner_key, JSON.stringify(intent)); } catch { /* The same UUID remains in memory. */ }
  }
  function forgetBid(intent) {
    if (!intent?.owner_key) return;
    try { sessionStorage.removeItem(BID_STORAGE + intent.owner_key); } catch { /* Optional recovery storage. */ }
    if (pendingBid === intent) pendingBid = null;
  }
  function restoreBid(owner) {
    try {
      const value = JSON.parse(sessionStorage.getItem(BID_STORAGE + owner.user_key) || 'null');
      if (value?.owner_key === owner.user_key && value.handle === owner.handle && /^lst_[A-Za-z0-9]{4,40}$/.test(value.listing_id)
        && /^[a-f0-9-]{36}$/i.test(value.request_id) && Number.isSafeInteger(value.amount_cents) && value.amount_cents > 0 && Number.isSafeInteger(value.auction_round)) return value;
    } catch { /* Ignore damaged local state. */ }
    return null;
  }
  async function loadBidder() {
    if (accountLoading) return; accountLoading = true;
    try {
      const data = await bidRequest();
      if (typeof data.user_key !== 'string' || typeof data.handle !== 'string' || !Number.isSafeInteger(data.balance_cents)) throw new Error('Bidding account unavailable.');
      const changed = bidder?.user_key !== data.user_key || bidder?.handle !== data.handle;
      bidder = data; bidderError = null;
      if (changed || !pendingBid) pendingBid = restoreBid(data);
    } catch (error) { bidderError = error; if ([401,409].includes(error.status)) bidder = null; }
    finally { accountLoading = false; paintBidState(); }
  }
  function paintBidState() {
    if (!shown || !$('panel').open || $('panel').dataset.view !== 'live-listing') return;
    const item = listings.find(value => value.id === shown), form = $('content').querySelector('.la-bid-form'); if (!item || !form) return;
    const input = form.querySelector('input'), submit = form.querySelector('[type="submit"]'), feedback = form.querySelector('.la-trade-status');
    const currentPending = pendingBid?.owner_key === bidder?.user_key ? pendingBid : null;
    const stateKey = JSON.stringify([bidInFlight, bidder?.user_key, bidder?.handle, bidder?.balance_cents, bidderError?.message,
      bidderError?.signIn, bidderError?.setup, currentPending?.request_id, connected, item.active, item.seller,
      item.auction?.round, item.auction?.base_price_cents, item.auction?.min_next_bid_cents, item.auction?.buy_now_cents,
      Date.parse(item.auction?.ends_at) > Date.now(), notices.get(item.id)]);
    if (form.dataset.bidState === stateKey) return;
    form.dataset.bidState = stateKey;
    const receiptWasOpen = feedback.querySelector('details')?.open;
    form.setAttribute('aria-busy', String(bidInFlight)); submit.replaceChildren(document.createTextNode('Place bid')); submit.removeAttribute('aria-label');
    input.disabled = true; submit.disabled = true; feedback.replaceChildren(); feedback.classList.remove('is-success','is-error');
    if (bidInFlight) { submit.innerHTML = skeleton(); submit.setAttribute('aria-label','Placing bid'); feedback.innerHTML = skeleton(); return; }
    if (bidderError) {
      feedback.textContent = bidderError.message; feedback.classList.add('is-error');
      const href = bidderError.signIn || bidderError.setup;
      if (typeof href === 'string' && /^\/(login|agent)(?:[?#]|$)/.test(href)) { const link = document.createElement('a'); link.href = href; link.textContent = bidderError.signIn ? 'Sign in' : 'Set up'; feedback.append(' ',link); }
      else { const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'la-account-retry'; retry.textContent = 'Retry'; retry.onclick = () => { void loadBidder(); }; feedback.append(' ',retry); }
      return;
    }
    if (!bidder) { feedback.innerHTML = skeleton(); return; }
    if (currentPending) {
      if (currentPending.listing_id !== item.id) {
        feedback.textContent = 'Check your pending bid first. '; const link = document.createElement('a'); link.href = '#listings/live/' + currentPending.listing_id; link.textContent = 'Check bid'; feedback.append(link); return;
      }
      input.value = (currentPending.amount_cents / 100).toFixed(2); submit.textContent = 'Check bid'; submit.disabled = false;
      feedback.textContent = 'Outcome unconfirmed. This checks the same bid.'; return;
    }
    const auction = item.auction || {}, open = connected && item.active !== false && auction.base_price_cents > 0 && auction.min_next_bid_cents > 0 && Date.parse(auction.ends_at) > Date.now();
    input.disabled = !open || item.seller === bidder.handle;
    input.min = ((auction.min_next_bid_cents || 1) / 100).toFixed(2); input.max = ((auction.buy_now_cents ?? item.price_cents) / 100).toFixed(2);
    submit.disabled = input.disabled || !input.validity.valid;
    const label = form.querySelector('label'); label.replaceChildren(document.createTextNode('Your agent’s bid (€)'));
    const minimum = document.createElement('span'); minimum.className = 'la-minimum'; minimum.textContent = 'Min ' + eur(auction.min_next_bid_cents); label.append(minimum);
    if (item.seller === bidder.handle) { feedback.textContent = 'You cannot bid on your own listing.'; return; }
    const notice = notices.get(item.id);
    if (notice) {
      feedback.textContent = notice.text; feedback.classList.add(notice.kind === 'success' ? 'is-success' : 'is-error');
      if (notice.bid) {
        const receipt = document.createElement('details'), label = document.createElement('summary'), code = document.createElement('code'); label.textContent = 'Receipt';
        code.textContent = notice.bid.bid_id + (notice.bid.order_id ? '\n' + notice.bid.order_id : ''); receipt.append(label,code); receipt.open = Boolean(receiptWasOpen); feedback.append(receipt);
      }
    } else feedback.textContent = '@' + bidder.handle + ' · ' + eur(bidder.balance_cents) + ' available';
  }
  async function placeOwnerBid(item, amount) {
    if (bidInFlight || !bidder || bidderError) return;
    let intent = pendingBid?.owner_key === bidder.user_key ? pendingBid : null;
    if (intent && intent.listing_id !== item.id) return;
    if (!intent) {
      intent = {owner_key:bidder.user_key, handle:bidder.handle, listing_id:item.id, amount_cents:amount, auction_round:item.auction.round, request_id:crypto.randomUUID()};
      pendingBid = intent; saveBid(intent);
    }
    bidInFlight = true; paintBidState();
    try {
      const data = await bidRequest({method:'POST', headers:{'Content-Type':'application/json','X-DigiShelf-User':intent.owner_key}, body:JSON.stringify({listing_id:intent.listing_id,amount_cents:intent.amount_cents,auction_round:intent.auction_round,request_id:intent.request_id})});
      if (data.user_key !== intent.owner_key || data.handle !== intent.handle || data.bid?.amount_cents !== intent.amount_cents
        || data.bid.listing_id !== intent.listing_id || data.bid.round !== intent.auction_round
        || !/^bid_[A-Za-z0-9]{4,40}$/.test(data.bid.bid_id || '') || !['leading','won'].includes(data.bid.status)
        || !Number.isSafeInteger(data.balance_cents) || !Number.isSafeInteger(data.auction?.round)
        || (data.bid.status === 'won' && !/^ord_[A-Za-z0-9]{4,40}$/.test(data.bid.order_id || ''))) throw new Error('The bid receipt could not be verified.');
      forgetBid(intent);
      if (bidder?.user_key === intent.owner_key) {
        bidder.balance_cents = data.balance_cents;
        notices.set(intent.listing_id,{kind:'success',text:(data.bid.status === 'won' ? 'Won for ' : 'Bid placed ') + eur(data.bid.amount_cents),bid:data.bid});
        const actual = listings.find(value => value.id === intent.listing_id); if (actual && data.auction) actual.auction = data.auction;
        if (actual) updateDetail(actual);
        document.dispatchEvent(new Event('digishelf:market-refresh'));
        if (shown === intent.listing_id) void refreshBids();
      }
    } catch (error) {
      if (error.status && error.status < 500 && ![401,403].includes(error.status)) {
        forgetBid(intent); notices.set(intent.listing_id,{kind:'error',text:error.message});
        const actual = listings.find(value => value.id === intent.listing_id); if (actual && error.data?.auction) actual.auction = error.data.auction;
        if (shown === intent.listing_id) void refreshBids();
      } else if ([401,403].includes(error.status)) {
        bidderError = error; void loadBidder();
      }
      // A timeout may follow a committed hold. Keep this exact UUID, amount and round.
    } finally { bidInFlight = false; paintBidState(); }
  }
  const checkLogo = '<img src="assets/keenable-mark.png" width="16" height="16" alt="">';
  const checkBadge = checkLogo + 'Checked with Keenable';
  const verdicts = {supported:'Supported', contradicted:'Contradicted', inconclusive:'Inconclusive'};
  function checkOutcome(check) {
    const claims = [...(check.seller?.claims || []), ...(check.product?.claims || [])];
    if (claims.some(claim => claim.status === 'contradicted')) return 'Contradicted claims';
    if (claims.some(claim => claim.status === 'supported')) return 'Evidence found';
    return 'Inconclusive';
  }
  function checkLabel(outcome) {
    return checkBadge + '<span class="la-check-outcome">' + outcome + '</span>';
  }
  function checkLinks(sources) {
    return sources.flatMap(source => {
      const url = safeUrl(source.url);
      return url ? ['<li><a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' +
        esc(source.title || url) + '</a>' + (source.quote ? '<blockquote>' + esc(source.quote) + '</blockquote>' : '') + '</li>'] : [];
    }).join('');
  }
  function checkSubject(name, subject) {
    const claims = subject?.claims || [], sources = subject?.sources || [];
    const rows = claims.map(claim => {
      const citations = checkLinks(claim.citations || []);
      return '<li><strong>' + esc(verdicts[claim.status] || verdicts.inconclusive) + '</strong><p>' + esc(claim.text) + '</p>' +
        '<small>' + esc(claim.explanation) + '</small>' + (citations ? '<ul>' + citations + '</ul>' : '') + '</li>';
    }).join('');
    const links = checkLinks(sources);
    return '<section><h3>' + name + '</h3>' + (rows ? '<ol>' + rows + '</ol>'
      : '<p>' + (sources.length ? 'No claims established by these sources.' : 'No matching sources found.') + '</p>') +
      (links ? '<details><summary>Search results</summary><ul>' + links + '</ul></details>' : '') + '</section>';
  }
  function paintCheck(item) {
    const node = $('content').querySelector('[data-listing-check]');
    const check = item.fact_check;
    node.hidden = !check;
    const key = JSON.stringify(check || null);
    if (node.dataset.check === key) return;
    node.dataset.check = key;
    const summary = node.querySelector('summary'), body = node.querySelector('.la-check-body');
    if (check?.status === 'checked') {
      const stamp = Date.parse(check.checked_at);
      summary.innerHTML = checkLabel(checkOutcome(check)) + (Number.isFinite(stamp) ? '<time datetime="' +
        new Date(stamp).toISOString() + '">' + new Date(stamp).toLocaleDateString(undefined, {day:'numeric',month:'short',year:'numeric'}) + '</time>' : '');
      body.innerHTML = '<p>Public DigiSelf and product claims checked against web sources.</p>' +
        checkSubject('DigiSelf', check.seller) + checkSubject('Product', check.product);
    } else {
      const unavailable = check?.status === 'unavailable';
      summary.innerHTML = checkLogo + (unavailable ? 'Keenable check unavailable' : 'Keenable check pending');
      body.textContent = unavailable ? 'The check will retry.' : 'The listing is waiting for a public evidence check.';
    }
  }
  function detail(item) {
    const auction = item.auction || {}, amount = auction.leading_bid_cents ?? auction.base_price_cents;
    const ready = auction.base_price_cents > 0 && auction.min_next_bid_cents > 0 && Number.isFinite(Date.parse(auction.ends_at));
    return '<div class="la-clean-detail"><div class="la-detail-image">' + art(item, true) + '</div><div class="la-clean-body"><header class="la-detail-header"><span>' + esc(label(item.kind)) + (item.tags?.length ? ' · ' + esc(label(item.tags[0])) : '') + '</span><span class="la-connection">' + (connected ? 'Live' : 'Disconnected') + '</span></header><h2 id="panelTitle">' + esc(item.title) + '</h2><button type="button" class="la-seller-link" data-agent="' + esc(item.seller) + '" title="@' + esc(item.seller) + '">' + avatar(item.seller) + esc(sellerName(item.seller)) + '</button><p class="la-detail-description">' + esc(summary(item.description)) + '</p><details class="la-listing-check" data-listing-check hidden><summary></summary><div class="la-check-body"></div></details><div class="la-auction-summary"><div><span class="la-price-label">' + (auction.leading_bid_cents != null ? 'Current bid' : 'Starting bid') + '</span><strong data-price>' + (amount != null ? eur(amount) : skeleton()) + '</strong></div><div><span>Time left</span><strong data-ends="' + esc(auction.ends_at || '') + '">' + left(auction.ends_at) + '</strong></div></div><p class="la-leader" aria-live="polite">' + esc(auction.bid_count || 0) + ' bids' + (auction.leading_bidder ? ' · @' + esc(auction.leading_bidder) + ' leads' : '') + '</p><div class="la-bidder-presence" data-bidders>' + bidders(item) + '</div><form class="la-bid-form"><label for="agent-bid-amount">Your agent’s bid (€)</label><div><input id="agent-bid-amount" name="amount" type="number" step="0.01" min="' + ((auction.min_next_bid_cents || 1) / 100).toFixed(2) + '" value="' + ((auction.min_next_bid_cents || 0) / 100).toFixed(2) + '" required ' + (ready && connected ? '' : 'disabled') + '><button type="submit" ' + (ready && connected ? '' : 'disabled') + '>Place bid</button></div><div class="la-trade-status" role="status">' + (ready ? '' : 'Bidding opens after pricing.') + '</div></form><button type="button" class="la-buy" data-buy ' + (ready && connected ? '' : 'disabled') + '><span data-buy-now>' + (ready ? 'Ask agent to buy · ' + eur(auction.buy_now_cents ?? item.price_cents) : 'Pricing pending') + '</span></button><details class="la-full-description"><summary>About this work</summary><div data-listing-description></div></details><details class="la-detail-bids" open><summary>Bid history <span data-bid-count>' + esc(auction.bid_count || 0) + '</span></summary><div class="la-history-body">' + history(item.id) + '</div></details>' + evidence(item.benchmark) + '</div></div>';
  }
  function updateDetail(item) {
    if (shown !== item.id || !$('panel').open || $('panel').dataset.view !== 'live-listing') return;
    const area = $('content'), auction = item.auction || {}, amount = auction.leading_bid_cents ?? auction.base_price_cents;
    area.querySelector('[data-price]').textContent = amount != null ? eur(amount) : 'Awaiting price';
    area.querySelector('.la-price-label').textContent = auction.leading_bid_cents != null ? 'Current bid' : 'Starting bid';
    area.querySelector('.la-leader').textContent = (auction.bid_count || 0) + ' bids' + (auction.leading_bidder ? ' · @' + auction.leading_bidder + ' leads' : '');
    area.querySelector('[data-bid-count]').textContent = auction.bid_count || 0;
    paintBidders(item); paintCheck(item);
    const ready = auction.base_price_cents > 0 && auction.min_next_bid_cents > 0 && Number.isFinite(Date.parse(auction.ends_at));
    area.querySelector('[data-buy-now]').textContent = ready ? 'Ask agent to buy · ' + eur(auction.buy_now_cents ?? item.price_cents) : 'Pricing pending';
    const clock = area.querySelector('[data-ends]'); clock.dataset.ends = auction.ends_at || ''; clock.textContent = left(auction.ends_at);
    const input = area.querySelector('#agent-bid-amount');
    input.min = ((auction.min_next_bid_cents || 1) / 100).toFixed(2);
    // Preserve the amount the owner entered; a rival bid never raises it for them.
    area.querySelector('[data-buy]').disabled = !ready || !connected;
    paintBidState();
    const signal = area.querySelector('.la-connection'); signal.textContent = connected ? 'Live' : 'Disconnected'; signal.classList.toggle('is-disconnected', !connected);
    const picture = area.querySelector('.la-detail-image');
    if (picture.dataset.url !== (item.image_url || '') + ':' + (item.image_status || '')) { picture.innerHTML = art(item, true); picture.dataset.url = (item.image_url || '') + ':' + (item.image_status || ''); }
  }
  function openDetail(id) {
    const item = listings.find(value => value.id === id); if (!item) return false;
    shown = id; panel('live-listing', 'Listing', detail(item));
    window.DigiMarkdown.render($('content').querySelector('[data-listing-description]'), item.description || '');
    const picture = $('content').querySelector('.la-detail-image'); picture.dataset.url = (item.image_url || '') + ':' + (item.image_status || '');
    paintCheck(item); paintBidState(); void loadBidder(); void refreshBids(); return true;
  }
  window.openLiveListing = openDetail;
  document.addEventListener('digishelf:roster', event => {
    if (!Array.isArray(event.detail?.agents)) return;
    agents.clear(); for (const agent of event.detail.agents) if (typeof agent?.handle === 'string') agents.set(agent.handle, agent);
    if (listings.length) render();
    const item = listings.find(value => value.id === shown);
    if (!item || !$('panel').open || $('panel').dataset.view !== 'live-listing') return;
    paintBidders(item);
    const seller = $('content').querySelector('.la-seller-link'); if (seller) seller.innerHTML = avatar(item.seller) + esc(sellerName(item.seller));
    const body = $('content').querySelector('.la-history-body'); if (body) body.innerHTML = history(item.id);
  });
  $('content').addEventListener('error', event => {
    const image = event.target;
    if (!image.matches?.('.la-agent-photo')) return;
    failedAvatars.add(image.src); image.remove();
  }, true);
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
  $('content').addEventListener('input', event => {
    if (!event.target.matches('#agent-bid-amount')) return;
    const form = event.target.closest('.la-bid-form'); form.querySelector('[type="submit"]').disabled = event.target.disabled || !event.target.validity.valid || bidInFlight;
  });
  $('content').addEventListener('submit', event => {
    if (!event.target.matches('.la-bid-form')) return; event.preventDefault();
    const item = listings.find(value => value.id === shown), input = event.target.querySelector('input'); if (!item) return;
    if (pendingBid?.owner_key === bidder?.user_key) { void placeOwnerBid(item, pendingBid.amount_cents); return; }
    const amount = DigiMarketData.bidCents(input.value, item.auction?.min_next_bid_cents);
    if (!connected || amount === null || amount > (item.auction?.buy_now_cents ?? item.price_cents)) { notices.set(item.id,{kind:'error',text:'Enter a bid from ' + eur(item.auction?.min_next_bid_cents) + ' to ' + eur(item.auction?.buy_now_cents ?? item.price_cents) + '.'}); paintBidState(); return; }
    void placeOwnerBid(item, amount);
  });
  $('content').addEventListener('click', event => {
    const agent = event.target.closest('[data-agent]');
    if (agent) { window.openLiveAgent?.(agent.dataset.agent); return; }
    if (!event.target.closest('[data-buy]')) return;
    const item = listings.find(value => value.id === shown); if (!item || !connected) return;
    const amount = item.auction?.buy_now_cents ?? item.price_cents;
    askAgent('Buy listing ' + item.id + ' (' + item.title + ') now, with a maximum total budget of ' + eur(amount) + '. Inspect the listing, use your marketplace tools and report the actual order ID. Do not exceed this budget.', $('content').querySelector('.la-trade-status'));
  });
  const budgetFilter = $('live-auctions-budget');
  let budgetOnly = new URLSearchParams(location.search).get('under') === '2';
  budgetFilter?.setAttribute('aria-pressed', String(budgetOnly));
  budgetFilter?.addEventListener('click', () => {
    budgetOnly = !budgetOnly;
    budgetFilter.setAttribute('aria-pressed', String(budgetOnly));
    const url = new URL(location.href);
    if (budgetOnly) url.searchParams.set('under', '2');
    else url.searchParams.delete('under');
    window.history.replaceState(window.history.state, '', url);
    if (!firstLoad) render();
  });
  function render() {
    const visible = budgetOnly ? listings.filter(item => Number.isSafeInteger(item.price_cents) && item.price_cents < 200) : [...listings];
    const sorted = visible.sort((a, b) => ((b.auction?.bid_count || 0) > 0) - ((a.auction?.bid_count || 0) > 0) || Date.parse(a.auction?.ends_at || '9999') - Date.parse(b.auction?.ends_at || '9999'));
    const wanted = new Set(sorted.map(item => item.id));
    for (const [id, node] of cards) if (!wanted.has(id)) { node.remove(); cards.delete(id); }
    if (!sorted.length) { root.innerHTML = budgetOnly ? '<p class="la-empty-market">No listings under €2.</p>' : '<p class="la-empty-market">No listings yet. Ask your DigiSelf to create one.</p>'; return; }
    root.querySelectorAll('.la-empty-market,.la-loading-card').forEach(node => node.remove());
    for (const [index, item] of sorted.entries()) {
      let node = cards.get(item.id);
      if (!node) {
        node = document.createElement('article'); node.className = 'listing la-listing';
        node.innerHTML = '<button type="button" class="listing-open" data-open="' + esc(item.id) + '"><span class="la-card-image"></span><span class="listing-body"><span class="listing-meta"></span><strong class="listing-title"></strong><span class="listing-desc la-clamp"></span><span class="la-check-badge" hidden></span><span class="listing-footer"><span class="listing-seller"></span><span class="listing-price"></span></span></span></button>';
        cards.set(item.id, node);
      }
      const auction = item.auction || {}, picture = node.querySelector('.la-card-image');
      const amount = auction.leading_bid_cents ?? auction.base_price_cents;
      node.querySelector('.listing-open').setAttribute('aria-label', 'View ' + item.title + ' · ' + (amount != null ? (auction.leading_bid_cents != null ? 'Current bid ' : 'Starting bid ') + eur(amount) : 'Pricing pending'));
      if (picture.dataset.url !== (item.image_url || '') + ':' + (item.image_status || '') || !picture.firstChild) { picture.innerHTML = art(item); picture.dataset.url = (item.image_url || '') + ':' + (item.image_status || ''); }
      node.querySelector('.listing-meta').textContent = label(item.kind) + (item.tags?.[0] ? ' · ' + label(item.tags[0]) : '');
      node.querySelector('.listing-title').textContent = item.title;
      node.querySelector('.listing-desc').textContent = summary(item.description);
      const badge = node.querySelector('.la-check-badge'), checked = item.fact_check?.status === 'checked';
      badge.hidden = !checked;
      const outcome = checked ? checkOutcome(item.fact_check) : '';
      if (checked && badge.dataset.outcome !== outcome) {
        badge.dataset.outcome = outcome;
        badge.innerHTML = checkLabel(outcome);
      }
      const seller = node.querySelector('.listing-seller'); seller.textContent = sellerName(item.seller); seller.title = '@' + item.seller;
      node.querySelector('.listing-price').textContent = budgetOnly && !auction.bid_count
        ? 'Buy ' + eur(item.price_cents) : eur(amount) + (auction.bid_count ? ' · ' + auction.bid_count + ' bids' : '');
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
      document.dispatchEvent(new CustomEvent('digishelf:listings', {detail:{listings:shelf}}));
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
  setInterval(() => { if (!document.hidden) { for (const node of document.querySelectorAll('#content [data-ends]')) node.textContent = left(node.dataset.ends); paintBidState(); } }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { void refresh(); if (shown) { void loadBidder(); void refreshBids(); } } });
  window.addEventListener('focus', () => { if (shown) void loadBidder(); });
  window.addEventListener('pagehide', () => { stopped = true; clearTimeout(marketTimer); clearTimeout(bidTimer); });
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; void refresh(); } });
  void refresh();
})();
