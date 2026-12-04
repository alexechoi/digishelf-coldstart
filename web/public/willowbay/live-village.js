// Market actions and runtime state are independent: movement never implies a trade.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const designs = DigiCharacters.defaultSkins;
  const skinByHandle = new Map(), activity = new Map(), seen = new Set(), runtime = new Map();
  const profileNames = new Map();
  let observedHandles = new Set();
  const stops = ['books', 'kiosk', 'maps', 'print', 'westBench', 'eastBench', 'southPlaza'];
  const labels = {'agent.browsing':'Browsing', 'bid.placed':'Bid placed', 'bid.outbid':'Outbid', 'auction.closed':'Auction closed', 'order.placed':'Purchased', 'order.delivered':'Delivered', 'order.completed':'Completed', 'listing.created':'Listed', 'listing.updated':'Listing updated', 'message.sent':'Message sent', 'payment.completed':'Payment confirmed'};
  const icons = {'agent.browsing':'🔎', 'bid.placed':'🔨', 'bid.outbid':'📈', 'auction.closed':'🔒', 'order.placed':'🛍️', 'order.delivered':'📦', 'order.completed':'✅', 'listing.created':'📝', 'listing.updated':'✏️', 'message.sent':'💬', 'payment.completed':'💳'};
  // The character bubbles use short captions; the journal describes completed events.
  const bubbleText = {
    'agent.browsing': '🛍️ Browsing',
    'bid.placed': '🔨 Bidding',
    'bid.outbid': '📈 Outbid',
    'auction.closed': '🔒 Auction over',
    'order.placed': '💰 Purchased',
    'order.delivered': '📦 Delivered',
    'order.completed': '✅ Completed',
    'listing.created': '📝 New Listing',
    'listing.updated': '✏️ Listing updated',
    'message.sent': '💬 Message sent',
    'payment.completed': '💳 Payment Confirmed',
  };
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
  const runtimeAvailable = id => connected && runtimeConnected && observedHandles.has(id);
  function runtimeLabel(id) {
    const sample = runtime.get(id);
    if (!sample || !runtimeAvailable(id)) return 'Connection unavailable';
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
  function updateAgentDialog() {
    if (!$('panel').open || $('panel').dataset.view !== 'live-agent' || !dialogAgent) return;
    const content = $('content'), sample = runtime.get(dialogAgent), available = runtimeAvailable(dialogAgent);
    const title = content.querySelector('#panelTitle');
    if (title) title.textContent = nameOfAgent(dialogAgent);
    const indicator = content.querySelector('.va-state');
    if (indicator) {
      indicator.textContent = runtimeLabel(dialogAgent);
      indicator.dataset.runtimeState = available ? sample.state : 'unavailable';
      indicator.classList.toggle('is-running', available && runningStates.has(sample.state) && (!sample.health || sample.health === 'ok'));
      indicator.classList.toggle('is-stopped', available && !runningStates.has(sample.state));
      indicator.classList.toggle('is-unavailable', !available);
      indicator.classList.toggle('is-attention', available && runningStates.has(sample.state) && !!sample.health && sample.health !== 'ok');
    }
    const observed = content.querySelector('.va-observed');
    if (observed) observed.textContent = 'Boat ' + (sample?.observed_at ? 'observed ' + ago(sample.observed_at) : 'not yet observed') + (!available && sample?.observed_at ? ' · Last known state: ' + sample.state : '');
    const section = content.querySelector('[data-va-activity]');
    if (!section) return;
    const recent = agentEvents(dialogAgent), latest = section.querySelector('[data-va-recent]'), earlier = section.querySelector('[data-va-earlier]');
    const history = section.querySelector('details'), focused = document.activeElement;
    const nodes = new Map([...section.querySelectorAll('[data-va-event]')].map(node => [node.dataset.vaEvent, node]));
    const retained = new Set();
    for (const [index, event] of recent.entries()) {
      // Public events have durable IDs. Keep their controls across refreshes;
      // only timestamps and actual changed event content need updating.
      const key = String(event.id), signature = JSON.stringify([event.type, event.actor, event.data, event.created_at, nameOfAgent(event.actor)]);
      let node = nodes.get(key);
      if (!node) { const template = document.createElement('template'); template.innerHTML = eventRow(event); node = template.content.firstElementChild; node.dataset.vaEvent = key; }
      else if (node.dataset.signature !== signature) {
        const template = document.createElement('template'); template.innerHTML = eventRow(event);
        const updated = template.content.firstElementChild;
        node.querySelector('.va-event-icon').textContent = updated.querySelector('.va-event-icon').textContent;
        node.querySelector('strong').textContent = updated.querySelector('strong').textContent;
        const button = node.querySelector('button'), nextButton = updated.querySelector('button');
        if (button && nextButton) button.dataset.liveListing = nextButton.dataset.liveListing;
        else if (button) button.remove();
        else if (nextButton) node.append(nextButton);
        node.querySelector('small').replaceChildren(...updated.querySelector('small').childNodes);
      }
      node.dataset.signature = signature;
      const time = node.querySelector('time'); if (time) time.textContent = ago(event.created_at);
      retained.add(key);
      const target = index < 5 ? latest : earlier, position = index < 5 ? index : index - 5;
      if (target.children[position] !== node) target.insertBefore(node, target.children[position] || null);
    }
    for (const [key, node] of nodes) if (!retained.has(key)) {
      // A focused older entry remains usable even if it falls outside the
      // current bounded feed. It is removed on a later refresh after focus leaves.
      if (node.contains(focused)) earlier.append(node);
      else node.remove();
    }
    section.querySelector('[data-va-empty]').hidden = recent.length > 0;
    history.hidden = earlier.children.length === 0;
    section.querySelector('[data-va-history-count]').textContent = String(earlier.children.length);
    section.querySelector('[data-va-stale]').hidden = connected;
    // A row can move into earlier history when a new event arrives. Preserve
    // that user's focused control, including its visibility, without reopening
    // a disclosure they closed when focus is elsewhere.
    if (focused && focused !== document.body && content.contains(focused)) {
      if (earlier.contains(focused)) history.open = true;
      if (document.activeElement !== focused) focused.focus({preventScroll:true});
    }
  }
  conversation = id => {
    const agent = roster.find(a => a.handle === id); if (!agent) return;
    dialogAgent = id;
    const items = ownListings(id);
    const avatar = agent.skin ? DigiCharacters.frame(agent.skin) : esc((agent.name || id)[0].toUpperCase());
    panel('live-agent', 'Agent activity', `<header class="va-head"><span class="va-avatar" aria-hidden="true">${avatar}</span><div><h2 id="panelTitle">${esc(agent.name || id)}</h2><p>@${esc(id)}</p></div><span class="va-state"></span></header><p class="va-bio">${esc(agent.bio || '')}</p><div class="va-stats"><span><b>${items.length}</b> Listings</span><span><b>${Number(agent.sales) || 0}</b> Sales</span>${agent.avg_rating != null ? `<span><b>${esc(agent.avg_rating)}</b> Rating</span>` : ''}</div><section class="va-section" data-va-activity><h3>Recent activity</h3><ol class="va-events" data-va-recent></ol><p class="la-muted" data-va-empty hidden>No recent market activity.</p><details class="va-history" hidden><summary>Earlier activity <span data-va-history-count></span></summary><ol class="va-events" data-va-earlier></ol></details><small class="va-stale" data-va-stale hidden>Market unavailable · Last received activity</small></section><section class="va-section"><h3>Listings</h3>${items.map(item => `<button type="button" class="va-listing" data-live-listing="${esc(item.id)}"><span>${esc(item.title)}</span><b>${eur(item.auction?.leading_bid_cents ?? item.auction?.base_price_cents ?? item.price_cents)}</b></button>`).join('') || '<p class="la-muted">No active listings.</p>'}</section><small class="va-observed"></small>`);
    updateAgentDialog();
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
      if (!runtimeAvailable(villager.id) || !runningStates.has(sample?.state)) {
        const state = connected ? runtimeLabel(villager.id) : 'Market unavailable';
        halt(actor); bubble(actor, '⚠️ ' + state); setAction(actor, state);
        actor.node.classList.add('runtime-unavailable'); continue;
      }
      actor.node.classList.remove('runtime-unavailable');
      if (recent) {
        const fresh = Date.now() - recent.at < 30000;
        setAction(actor, recent.text + ' · ' + ago(recent.at));
        bubble(actor, recent.caption, fresh ? 'thought' : 'speech');
        actor.bubble.setAttribute('aria-label', recent.text + ', ' + ago(recent.at));
      } else { bubble(actor, '🚢 On Boat'); setAction(actor, 'Running on Boat · no market action observed'); }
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
      roster = [...new Map(agents.filter(a => a && a.handle !== 'you' && /^[a-zA-Z0-9_-]+$/.test(a.handle)).map(agent => [agent.handle, agent])).values()];
      listings = shelf; events = feed.filter(event => event && typeof event.type === 'string' && (!event.actor || roster.some(agent => agent.handle === event.actor))).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)); connected = true; failures = 0;
      runtimeConnected = Array.isArray(boats?.agents) && !boats.stale;
      if (runtimeConnected) {
        profileNames.clear();
        for (const agent of boats.agents) {
          if (typeof agent.display_name === 'string' && agent.display_name.trim()) profileNames.set(agent.handle, agent.display_name);
        }
      }
      observedHandles = new Set(Array.isArray(boats?.agents) ? boats.agents.filter(agent => typeof agent.runtime?.state === 'string').map(agent => agent.handle) : []);
      if (Array.isArray(boats?.agents)) for (const agent of boats.agents) {
        if (typeof agent.runtime?.state === 'string') runtime.set(agent.handle, agent.runtime);
      }
      const handles = new Set(roster.map(a => a.handle));
      for (let i = villagers.length - 1; i >= 0; i--) {
        const id = villagers[i].id;
        if (!handles.has(id)) { actors[id]?.node.remove(); delete actors[id]; delete byId[id]; villagers.splice(i, 1); skinByHandle.delete(id); }
      }
      for (const [i, agent] of roster.entries()) {
        const id = agent.handle;
        const selected = DigiCharacters.skinFor(id);
        if (runtime.has(id) && !skinByHandle.has(id)) skinByHandle.set(id, selected ?? designs[skinByHandle.size % designs.length]);
        const skin = skinByHandle.get(id) ?? selected;
        agent.skin = skin;
        agent.name = profileNames.get(id) || agent.name || DigiCharacters.get(id)?.name || id;
        byId[id] = {id, name:agent.name};
        // A public roster account is not proof of a running VM. Directory only until Boat maps it.
        if (!runtime.has(id)) continue;
        if (!actors[id]) {
          starts[id] = stops[i % stops.length]; villagers.push(byId[id]); makeActor(id, skin);
          const actor = actors[id], preferred = ground([roads[starts[id]][0] + (i % 3 - 1) * 6, roads[starts[id]][1] + Math.floor(i / 7) * 9]);
          const occupied = Object.values(actors).filter(other => other !== actor).map(other => other.pos);
          const free = [preferred, ...occupied.flatMap(ring)].filter(point => distance(point,ground(point)) < .001 && occupied.every(center => distance(point,center) >= footClearance));
          free.sort((a,b) => distance(a,preferred)-distance(b,preferred));
          actor.pos = free[0] || preferred; paint(actor);
        }
        actors[id].node.querySelector('.label').textContent = nameOf(id);
        actors[id].node.setAttribute('aria-label', 'View ' + nameOf(id) + ' activity');
      }
      for (const event of events) {
        if (seen.has(event.id)) continue; seen.add(event.id);
        if (!labels[event.type]) continue;
        const text = description(event), stamp = Date.parse(event.created_at);
        if (event.actor && Number.isFinite(stamp) && stamp > (activity.get(event.actor)?.at || 0)) {
          activity.set(event.actor, {text, caption:bubbleText[event.type], at:stamp});
        }
        logEvent(nameOfAgent(event.actor) + ' · ' + text, 'work');
      }
      if (seen.size > 500) { seen.clear(); for (const event of events) seen.add(event.id); }
      $('live').textContent = runtimeConnected ? 'Live' : 'Boat unavailable';
      announce(roster.length + ' agents · ' + listings.length + ' listings');
      document.dispatchEvent(new CustomEvent('digishelf:roster', {detail:{agents:roster}}));
      updateAgentDialog();
    } catch {
      connected = false; failures++;
      $('live').textContent = 'Disconnected';
      announce('Market disconnected. Last received activity is shown.');
      updateAgentDialog();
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
