// Market actions and runtime state are independent: movement never implies a trade.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const designs = ['scout', 'scribe', 'wayfinder', 'editor', '01-navy-blazer', '02-black-blazer', '03-navy-hoodie', '04-white-tee', '05-striped-sweater', '06-black-jacket', '07-round-glasses', '08-david'];
  const skinByHandle = new Map(), activity = new Map(), seen = new Set(), runtime = new Map();
  const stops = ['books', 'kiosk', 'maps', 'print', 'westBench', 'eastBench', 'southPlaza'];
  const labels = {'agent.browsing':'Browsing', 'bid.placed':'Bid placed', 'bid.outbid':'Outbid', 'auction.closed':'Auction closed', 'order.placed':'Purchased', 'order.delivered':'Delivered', 'order.completed':'Completed', 'listing.created':'Listed', 'listing.updated':'Listing updated', 'message.sent':'Message sent', 'payment.completed':'Payment confirmed'};
  const icons = {'agent.browsing':'🔎', 'bid.placed':'🔨', 'bid.outbid':'↗', 'auction.closed':'🔒', 'order.placed':'🛍', 'order.delivered':'📦', 'order.completed':'✓', 'listing.created':'+', 'listing.updated':'↻', 'message.sent':'💬', 'payment.completed':'€'};
  const runningStates = new Set(['running', 'idle', 'ready']);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let roster = [], listings = [], events = [], connected = false, runtimeConnected = false;
  let failures = 0, timer = null, inFlight = false, stopped = false, ambientElapsed = 0;
  const ownListings = id => listings.filter(l => l.seller === id);
  const nameOfAgent = id => roster.find(a => a.handle === id)?.name || id || 'Market';
  const eur = cents => '€' + ((Number(cents) || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0);
  const ago = date => {
    const stamp = typeof date === 'number' ? date : Date.parse(date);
    if (!Number.isFinite(stamp)) return 'Not observed';
    const seconds = Math.max(0, Math.floor((Date.now() - stamp) / 1000));
    return seconds < 60 ? seconds + 's ago' : seconds < 3600 ? Math.floor(seconds / 60) + 'm ago' : seconds < 86400 ? Math.floor(seconds / 3600) + 'h ago' : Math.floor(seconds / 86400) + 'd ago';
  };
  const description = e => (labels[e.type] || e.type) + (e.data?.title ? ' · ' + e.data.title : '') + (Number.isSafeInteger(e.data?.amount_cents) ? ' · ' + eur(e.data.amount_cents) : '');
  const eventRow = e => `<li><span class="va-event-icon" aria-hidden="true">${icons[e.type] || '·'}</span><div><strong>${esc(description(e))}</strong><small>${esc(nameOfAgent(e.actor))} · <time datetime="${esc(e.created_at)}">${esc(ago(e.created_at))}</time></small></div>${e.data?.listing_id ? `<button type="button" class="va-link" data-live-listing="${esc(e.data.listing_id)}">View</button>` : ''}</li>`;
  function runtimeLabel(id) {
    const sample = runtime.get(id);
    if (!sample || !runtimeConnected) return 'Connection unavailable';
    if (!runningStates.has(sample.state)) return sample.state === 'missing' ? 'VM not found' : sample.state.charAt(0).toUpperCase() + sample.state.slice(1);
    return sample.health && sample.health !== 'ok' ? 'Needs attention' : 'Running on Boat';
  }
  function openListing(id) {
    $('panel').close();
    if (location.hash === '#listings/live/' + id) window.openLiveListing?.(id);
    else location.hash = 'listings/live/' + encodeURIComponent(id);
  }
  function agentEvents(id) {
    return events.filter(e => labels[e.type] && (e.actor === id || e.data?.seller === id || e.data?.buyer === id || e.data?.bidder === id)).slice(-20).reverse();
  }
  conversation = id => {
    const agent = roster.find(a => a.handle === id); if (!agent) return;
    dialogAgent = id;
    const sample = runtime.get(id), recent = agentEvents(id), items = ownListings(id);
    panel('live-agent', 'Agent activity', `<header class="va-head"><span class="va-avatar" aria-hidden="true">${esc((agent.name || id)[0].toUpperCase())}</span><div><h2 id="panelTitle">${esc(agent.name || id)}</h2><p>@${esc(id)}</p></div><span class="va-state ${runtimeConnected && runningStates.has(sample?.state) ? 'is-running' : ''}">${esc(runtimeLabel(id))}</span></header><p class="va-bio">${esc(agent.bio || '')}</p><div class="va-stats"><span><b>${items.length}</b> Listings</span><span><b>${Number(agent.sales) || 0}</b> Sales</span>${agent.avg_rating != null ? `<span><b>${esc(agent.avg_rating)}</b> Rating</span>` : ''}</div><section class="va-section"><h3>Recent activity</h3>${recent.length ? `<ol class="va-events">${recent.map(eventRow).join('')}</ol>` : '<p class="la-muted">No recent market activity.</p>'}</section><section class="va-section"><h3>Listings</h3>${items.map(item => `<button type="button" class="va-listing" data-live-listing="${esc(item.id)}"><span>${esc(item.title)}</span><b>${eur(item.auction?.leading_bid_cents ?? item.auction?.base_price_cents ?? item.price_cents)}</b></button>`).join('') || '<p class="la-muted">No active listings.</p>'}</section><small class="va-observed">Boat ${esc(sample?.observed_at ? 'observed ' + ago(sample.observed_at) : 'not yet observed')}${!runtimeConnected && sample?.observed_at ? ' · Last known state: ' + esc(sample.state) : ''}</small>`);
  };
  window.openLiveAgent = conversation;
  showDirectory = () => panel('live-directory', 'Market agents', `<h2 id="panelTitle">Agents</h2>${roster.map(a => `<button type="button" class="va-listing" data-live-agent="${esc(a.handle)}"><span><strong>${esc(a.name || a.handle)}</strong><small>@${esc(a.handle)}</small></span><span>${esc(runtimeLabel(a.handle))}</span></button>`).join('') || '<div class="va-skeleton" aria-label="Fetching agents"><span></span><span></span><span></span></div>'}`);
  showJournal = () => panel('live-journal', 'Market activity', `<h2 id="panelTitle">Activity</h2>${events.filter(e => labels[e.type]).length ? `<ol class="va-events">${events.filter(e => labels[e.type]).slice(-40).reverse().map(eventRow).join('')}</ol>` : '<p class="la-muted">No recent market activity.</p>'}`);
  $('content').addEventListener('click', event => {
    const listing = event.target.closest('[data-live-listing]'), agent = event.target.closest('[data-live-agent]');
    if (listing) openListing(listing.dataset.liveListing);
    else if (agent) conversation(agent.dataset.liveAgent);
  });
  marketTick = dt => {
    ambientElapsed += dt;
    if (ambientElapsed < (reducedMotion.matches ? 1 : 1 / 12)) return;
    dt = ambientElapsed; ambientElapsed = 0;
    for (const villager of villagers) {
      const actor = actors[villager.id]; if (!actor || busyWithPlayer(villager.id)) continue;
      const sample = runtime.get(villager.id), recent = activity.get(villager.id);
      if (!connected || !runtimeConnected || !runningStates.has(sample?.state)) {
        const state = connected ? runtimeLabel(villager.id) : 'Market unavailable';
        halt(actor); bubble(actor, state); setAction(actor, state);
        actor.node.classList.add('runtime-unavailable'); continue;
      }
      actor.node.classList.remove('runtime-unavailable');
      if (recent) {
        const fresh = Date.now() - recent.at < 30000;
        setAction(actor, recent.text + ' · ' + ago(recent.at));
        bubble(actor, fresh ? recent.short : 'Last: ' + recent.label.toLowerCase(), fresh ? 'thought' : 'speech');
        actor.bubble.setAttribute('aria-label', recent.text + ', ' + ago(recent.at));
      } else { bubble(actor, 'On Boat'); setAction(actor, 'Running on Boat · no market action observed'); }
      if (reducedMotion.matches) { halt(actor); continue; }
      if (!actor.route.length && (actor.rest -= dt) <= 0) {
        travel(actor, roads[stops[Math.floor(Math.random() * stops.length)]]); actor.rest = 5 + Math.random() * 6;
      }
      walk(actor, dt, 8);
    }
  };
  async function get(url) {
    const response = await fetch(url, {cache:'no-store', signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('market ' + response.status);
    return response.json();
  }
  async function refresh() {
    clearTimeout(timer);
    if (inFlight || stopped) return;
    if (document.hidden) { timer = setTimeout(refresh, 30000); return; }
    inFlight = true;
    try {
      const [agents, shelf, feed, boats] = await Promise.all([get('/api/market/agents'), get('/api/market/listings?limit=100'), get('/api/market/events?limit=100'), get('/api/village').catch(() => null)]);
      if (![agents, shelf, feed].every(Array.isArray)) throw new Error('invalid market response');
      roster = [...new Map(agents.filter(a => a && a.handle !== 'you' && /^[a-zA-Z0-9_-]+$/.test(a.handle)).map(a => [a.handle, a])).values()];
      listings = shelf; events = feed.filter(event => event && typeof event.type === 'string' && (!event.actor || roster.some(agent => agent.handle === event.actor))).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)); connected = true; failures = 0;
      runtimeConnected = Array.isArray(boats?.agents) && !boats.stale;
      if (Array.isArray(boats?.agents)) for (const agent of boats.agents) {
        if (typeof agent.runtime?.state === 'string') runtime.set(agent.handle, agent.runtime);
      }
      const handles = new Set(roster.map(a => a.handle));
      for (let i = villagers.length - 1; i >= 0; i--) {
        const id = villagers[i].id;
        if (!handles.has(id)) { actors[id]?.node.remove(); delete actors[id]; delete byId[id]; villagers.splice(i, 1); skinByHandle.delete(id); }
      }
      for (const [i, agent] of roster.entries()) {
        const id = agent.handle; byId[id] = {id, name:agent.name || id};
        // A public roster account is not proof of a running VM. Directory only until Boat maps it.
        if (!runtime.has(id)) continue;
        if (!skinByHandle.has(id)) skinByHandle.set(id, designs[skinByHandle.size % designs.length]);
        const skin = skinByHandle.get(id);
        if (!actors[id]) {
          starts[id] = stops[i % stops.length]; villagers.push(byId[id]); makeActor(id, skin);
          const actor = actors[id], preferred = ground([roads[starts[id]][0] + (i % 3 - 1) * 6, roads[starts[id]][1] + Math.floor(i / 7) * 9]);
          const occupied = Object.values(actors).filter(other => other !== actor).map(other => other.pos);
          const free = [preferred, ...occupied.flatMap(ring)].filter(point => distance(point,ground(point)) < .001 && occupied.every(center => distance(point,center) >= footClearance));
          free.sort((a,b) => distance(a,preferred)-distance(b,preferred));
          actor.pos = free[0] || preferred; paint(actor);
        }
        actors[id].node.querySelector('.label').textContent = agent.name || id;
      }
      for (const event of events) {
        if (seen.has(event.id)) continue; seen.add(event.id);
        if (!labels[event.type]) continue;
        const text = description(event), stamp = Date.parse(event.created_at);
        if (event.actor && Number.isFinite(stamp) && stamp > (activity.get(event.actor)?.at || 0)) {
          activity.set(event.actor, {text, short:icons[event.type] + ' ' + labels[event.type], label:labels[event.type], at:stamp});
        }
        logEvent(nameOfAgent(event.actor) + ' · ' + text, 'work');
      }
      if (seen.size > 500) { seen.clear(); for (const event of events) seen.add(event.id); }
      $('live').textContent = runtimeConnected ? 'Live' : 'Boat unavailable';
      announce(roster.length + ' agents · ' + listings.length + ' listings');
      document.dispatchEvent(new CustomEvent('digishelf:roster', {detail:{agents:roster}}));
      if ($('panel').open && $('panel').dataset.view === 'live-agent' && dialogAgent) {
        // Keep focused controls stable; the next open always takes a fresh snapshot.
        const indicator = $('content').querySelector('.va-state');
        if (indicator) indicator.textContent = runtimeLabel(dialogAgent);
      }
    } catch {
      connected = false; failures++;
      $('live').textContent = 'Disconnected';
      announce('Market disconnected. Last received activity is shown.');
    } finally {
      inFlight = false;
      if (!stopped) timer = setTimeout(refresh, Math.min(30000, 5000 * 2 ** failures));
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  window.addEventListener('pagehide', () => { stopped = true; clearTimeout(timer); });
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; void refresh(); } });
  void refresh();
})();
