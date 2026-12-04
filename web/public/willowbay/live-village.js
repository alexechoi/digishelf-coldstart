// Market actions and runtime state are independent: movement never implies a trade.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const designs = DigiCharacters.defaultSkins;
  const skinByHandle = new Map(), activity = new Map(), seen = new Set(), runtime = new Map();
  const profileNames = new Map();
  let observedHandles = new Set();
  const stops = ['books', 'kiosk', 'maps', 'print', 'westBench', 'eastBench', 'southPlaza'];
  const eventCopy = {
    'agent.browsing': {icon:'🛒', label:'Browsing', iconOnly:true},
    'bid.placed': {icon:'🔨', label:'Bidding'},
    'bid.outbid': {icon:'📈', label:'Outbid'},
    'auction.closed': {icon:'🔒', label:'Auction over'},
    'order.placed': {icon:'💰', label:'Purchased'},
    'order.delivered': {icon:'📦', label:'Delivered'},
    'order.completed': {icon:'✅', label:'Completed'},
    'listing.created': {icon:'📝', label:'New Listing'},
    'listing.updated': {icon:'✏️', label:'Listing updated'},
    'message.sent': {icon:'💬', label:'Message sent'},
    'payment.completed': {icon:'💳', label:'Payment Confirmed'},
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
  const eventDetails = e => [
    e.data?.title,
    Number.isSafeInteger(e.data?.amount_cents) ? eur(e.data.amount_cents) : '',
  ].filter(Boolean).join(' · ');
  function eventRow(e) {
    const {icon, label, iconOnly} = eventCopy[e.type];
    const details = eventDetails(e);
    const heading = iconOnly ? details : [label, details].filter(Boolean).join(' · ');
    const iconAttributes = iconOnly ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"';
    return `<li><span class="va-event-icon" ${iconAttributes}>${icon}</span><div><strong>${esc(heading)}</strong><small>${esc(nameOfAgent(e.actor))} · <time datetime="${esc(e.created_at)}">${esc(ago(e.created_at))}</time></small></div>${e.data?.listing_id ? `<button type="button" class="va-link" data-live-listing="${esc(e.data.listing_id)}">View</button>` : ''}</li>`;
  }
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
    return events.filter(e => e.actor === id || e.data?.seller === id || e.data?.buyer === id || e.data?.bidder === id).slice(-20).reverse();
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
        node.querySelector('.va-event-icon').replaceWith(updated.querySelector('.va-event-icon'));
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
    const listingRow = (item, featured = false) => {
      const price = eur(item.auction?.leading_bid_cents ?? item.auction?.base_price_cents ?? item.price_cents);
      return `<button type="button" class="va-listing${featured ? ' va-featured' : ''}" data-live-listing="${esc(item.id)}">
        <span><strong>${esc(item.title)}</strong>${featured ? '<small>View listing →</small>' : ''}</span><b>${price}</b>
      </button>`;
    };
    const [latest, ...others] = items;
    panel('live-agent', 'Agent activity', `
      <header class="va-head"><span class="va-avatar" aria-hidden="true">${avatar}</span><div><h2 id="panelTitle">${esc(agent.name || id)}</h2><p>@${esc(id)}</p></div><span class="va-state"></span></header><p class="va-bio">${esc(agent.bio || '')}</p>
      ${latest ? `<section class="va-section"><h3>Latest listing</h3>${listingRow(latest, true)}</section>` : '<p class="la-muted va-empty-listings">No active listings.</p>'}
      <div class="va-stats"><span><b>${items.length}</b> Listings</span><span><b>${Number(agent.sales) || 0}</b> Sales</span>${agent.avg_rating != null ? `<span><b>${esc(agent.avg_rating)}</b> Rating</span>` : ''}</div>
      <section class="va-section" data-va-activity><h3>Recent activity</h3><ol class="va-events" data-va-recent></ol><p class="la-muted" data-va-empty hidden>No recent market activity.</p><details class="va-history" hidden><summary>Earlier activity <span data-va-history-count></span></summary><ol class="va-events" data-va-earlier></ol></details><small class="va-stale" data-va-stale hidden>Market unavailable · Last received activity</small></section>
      ${others.length ? `<section class="va-section"><h3>More listings</h3>${others.map(item => listingRow(item)).join('')}</section>` : ''}
      <small class="va-observed"></small>`);
    updateAgentDialog();
  };
  window.openLiveAgent = conversation;
  showDirectory = () => panel('live-directory', 'Market agents', `<h2 id="panelTitle">Agents</h2>${roster.map(a => `<button type="button" class="va-listing" data-live-agent="${esc(a.handle)}"><span><strong>${esc(a.name || a.handle)}</strong><small>@${esc(a.handle)}</small></span><span>${esc(runtimeLabel(a.handle))}</span></button>`).join('') || '<div class="va-skeleton" aria-label="Fetching agents"><span></span><span></span><span></span></div>'}`);
  showJournal = () => panel('live-journal', 'Market activity', `<h2 id="panelTitle">Activity</h2>${events.length ? `<ol class="va-events">${events.slice(-40).reverse().map(eventRow).join('')}</ol>` : '<p class="la-muted">No recent market activity.</p>'}`);
  $('content').addEventListener('click', event => {
    const listing = event.target.closest('[data-live-listing]'), agent = event.target.closest('[data-live-agent]');
    if (listing) openListing(listing.dataset.liveListing);
    else if (agent) conversation(agent.dataset.liveAgent);
  });
  // Browsing telemetry can repeat while an agent reads the same market. Only a
  // new episode gets a cart; polling the existing feed never extends its life.
  const browsingPause = 60_000, activityDuration = 10_000;
  let ownerAvatar = null;
  const agentOperations = new Set(['bid.placed', 'listing.created', 'listing.updated', 'order.delivered', 'order.completed', 'message.sent']);
  const workByHandle = new Map();
  const conversationChecks = new Map();
  let conversationRequest = null, conversationRetry = null, conversationUntil = 0;
  function resetConversationChecks() {
    conversationRequest?.controller.abort(); conversationRequest = null;
    clearTimeout(conversationRetry); conversationRetry = null;
    conversationChecks.clear(); conversationUntil = 0;
  }
  async function checkConversation(retry = false) {
    if (conversationRequest || !ownerAvatar || stopped || document.hidden) return;
    const now = Date.now();
    for (const [id, check] of conversationChecks) if (check.until <= now) conversationChecks.delete(id);
    // Public events identify only the sender. A fresh message is a reason to check
    // this owner's inbox timestamp, never a reason to assume they were its recipient.
    const cues = events.filter(event => {
      if (event.type !== 'message.sent' || !event.actor || event.actor === ownerAvatar.id) return false;
      const at = Date.parse(event.created_at), tried = conversationChecks.get(event.id);
      return at <= now && at + activityDuration > now && (!tried || (retry && tried.attempts < 2));
    });
    if (!cues.length) return;
    for (const cue of cues) conversationChecks.set(cue.id, {
      attempts: (conversationChecks.get(cue.id)?.attempts || 0) + 1, until: Date.parse(cue.created_at) + activityDuration,
    });
    const request = {key:ownerAvatar.key, id:ownerAvatar.id, controller:new AbortController()};
    conversationRequest = request;
    const current = () => conversationRequest === request && ownerAvatar?.key === request.key && ownerAvatar.id === request.id;
    try {
      const response = await fetch('/api/digiself/village-conversation?' + new URLSearchParams({handle:request.id}), {
        cache:'no-store', headers:{'x-digishelf-owner':request.key},
        signal:AbortSignal.any([request.controller.signal, AbortSignal.timeout(3500)]),
      });
      if (!current()) return;
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500) throw Error('Conversation status unavailable');
        return;
      }
      const result = await response.json();
      if (!current() || result.owner_key !== request.key || result.handle !== request.id) return;
      const stamp = typeof result.last_message_at === 'string' ? Date.parse(result.last_message_at) : NaN;
      if (Number.isFinite(stamp) && stamp <= Date.now()) {
        conversationUntil = Math.max(conversationUntil, stamp + activityDuration);
        applyControl(playerActor);
      }
    } catch {
      if (current() && cues.some(cue => {
        const check = conversationChecks.get(cue.id);
        return check?.attempts < 2 && check.until > Date.now() + 1000;
      })) {
        clearTimeout(conversationRetry);
        conversationRetry = setTimeout(() => { void checkConversation(true); }, 1000);
      }
    } finally {
      if (current()) {
        conversationRequest = null;
        void checkConversation(); // A newer signal may have arrived while this request was in flight.
      }
    }
  }
  function controlHint() {
    if (ownerAvatar.working) return 'Working';
    if (conversationUntil > Date.now()) return 'In conversation';
    const work = workByHandle.get(ownerAvatar.id);
    return work?.until > Date.now() ? work.label : '';
  }
  function applyControl(actor, name) {
    const hint = ownerAvatar ? controlHint() : '';
    if (!name && actor.controlHint === hint) return;
    setPlayerActor(actor, Boolean(ownerAvatar), !hint);
    if (actor.controlHint !== hint) {
      actor.controlHint = hint;
      actor.controlHintUntil = hint ? Date.now() + 2500 : 0;
    }
    const label = name || actor.node.querySelector('.label').textContent;
    const description = hint ? label + (hint === 'In conversation' ? ' is in a conversation.' : ' is working on a task.')
      + ' Movement will resume afterward.' : ownerAvatar ? label : '';
    if (description && actor.node.getAttribute('aria-description') !== description) {
      actor.node.setAttribute('aria-description', description); actor.node.title = description;
    } else if (!description && actor.node.hasAttribute('aria-description')) {
      actor.node.removeAttribute('aria-description'); actor.node.removeAttribute('title');
    }
  }
  function ownerSkin() {
    return DigiCharacters.skinFor(ownerAvatar.handle) || skinByHandle.get(ownerAvatar.id)
      || DigiCharacters.skinFor(ownerAvatar.id) || DigiCharacters.defaultSkin(ownerAvatar.id);
  }
  function placeActor(actor, preferred, replacing = null) {
    const occupied = Object.values(actors).filter(other => other !== actor && other !== replacing).map(other => other.pos);
    const free = [preferred, ...occupied.flatMap(ring)].filter(point =>
      distance(point,ground(point)) < .001 && occupied.every(center => distance(point,center) >= footClearance));
    free.sort((a,b) => distance(a,preferred)-distance(b,preferred));
    actor.pos = free[0] || preferred; paint(actor);
  }
  function reconcilePlayer() {
    const previous = playerActor, id = ownerAvatar?.id || 'you';
    const skin = ownerAvatar ? ownerSkin() : 'you';
    let actor = actors[id];
    if (!actor) {
      actor = makeActor(id, skin);
      placeActor(actor, roads.gate, previous?.id === 'you' ? previous : null);
    } else {
      if (id === 'you' && actor.owned !== Boolean(ownerAvatar)) {
        stopManualWalk(); bubble(actor, ''); placeActor(actor, roads.gate);
      }
      setActorSkin(actor, skin);
    }
    const publicAgent = roster.find(agent => agent.handle === id);
    const name = ownerAvatar ? ownerAvatar.name || publicAgent?.name || DigiCharacters.get(ownerAvatar.handle)?.name || id : 'You';
    applyControl(actor, name);
    if (actor.node.querySelector('.label').textContent !== name) actor.node.querySelector('.label').textContent = name;
    if (previous && previous !== actor) {
      const previousAgent = roster.find(agent => agent.handle === previous.id);
      if (previousAgent && runtime.has(previous.id)) {
        const original = skinByHandle.get(previous.id) || DigiCharacters.skinFor(previous.id) || previous.skin;
        setActorSkin(previous, original);
        previousAgent.skin = original;
        previous.node.querySelector('.label').textContent = previousAgent.name;
      } else {
        previous.node.remove(); delete actors[previous.id];
      }
    }
    if (publicAgent) publicAgent.skin = skin;
  }
  window.addEventListener('digishelf:avatar', event => {
    const data = event.detail;
    if (!data) return;
    if (data.handle == null || data.owner_key === null) {
      resetConversationChecks(); ownerAvatar = null;
    } else {
      const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
      if (!valid(data.handle) || !/^[a-f0-9]{64}$/.test(data.owner_key)) return;
      const id = valid(data.market_handle) ? data.market_handle : data.handle;
      // Changing accounts must also cancel a pending click or held movement key
      // when the two snapshots happen to resolve to the same drawn character.
      if (ownerAvatar && (ownerAvatar.key !== data.owner_key || ownerAvatar.id !== id || ownerAvatar.handle !== data.handle)) {
        stopManualWalk(); resetConversationChecks();
      }
      ownerAvatar = {
        key:data.owner_key, id, handle:data.handle,
        name:data.name, working:data.working === true,
      };
    }
    reconcilePlayer(); void checkConversation();
  });
  function showMarketBubble(actor, recent) {
    if (actor.listener) return;
    const now = Date.now();
    if (!recent || now < recent.at || now >= recent.visibleUntil) {
      if (actor.controlHint && now < actor.controlHintUntil) {
        if (actor.bubble.hidden || actor.bubble.textContent !== actor.controlHint) bubble(actor, actor.controlHint, 'thought');
        return;
      }
      if (!actor.bubble.hidden) bubble(actor, '');
      return;
    }
    if (actor.bubble.hidden || actor.bubble.textContent !== recent.caption || actor.bubble.dataset.kind !== 'thought') {
      bubble(actor, recent.caption, 'thought');
    }
    const label = recent.spoken + ', ' + ago(recent.at);
    if (actor.bubble.getAttribute('aria-label') !== label) actor.bubble.setAttribute('aria-label', label);
  }
  marketTick = dt => {
    if (ownerAvatar) applyControl(playerActor);
    ambientElapsed += dt;
    if (ambientElapsed < (reducedMotion.matches ? 1 : 1 / 12)) return;
    dt = ambientElapsed; ambientElapsed = 0;
    if (ownerAvatar && !villagers.some(villager => villager.id === ownerAvatar.id)) {
      showMarketBubble(playerActor, activity.get(ownerAvatar.id));
    }
    for (const villager of villagers) {
      const actor = actors[villager.id]; if (!actor) continue;
      const sample = runtime.get(villager.id), recent = activity.get(villager.id);
      if (!runtimeAvailable(villager.id) || !runningStates.has(sample?.state)) {
        const state = connected ? runtimeLabel(villager.id) : 'Market unavailable';
        if (actor !== playerActor) halt(actor);
        bubble(actor, '⚠️ ' + state); setAction(actor, state);
        actor.node.classList.add('runtime-unavailable'); continue;
      }
      actor.node.classList.remove('runtime-unavailable');
      showMarketBubble(actor, recent);
      setAction(actor, recent ? recent.text + ' · ' + ago(recent.at) : 'Running on Boat · no market action observed');
      if (actor === playerActor || busyWithPlayer(villager.id)) continue;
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
      listings = shelf; events = feed.filter(event => event && typeof event.type === 'string' && Object.hasOwn(eventCopy, event.type) && (!event.actor || roster.some(agent => agent.handle === event.actor) || (event.actor === 'you' && ownerAvatar?.id === 'you'))).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)); connected = true; failures = 0;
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
        if (!handles.has(id)) {
          if (actors[id] !== playerActor) { actors[id]?.node.remove(); delete actors[id]; }
          else { playerActor.node.classList.remove('runtime-unavailable'); bubble(playerActor, ''); }
          delete byId[id]; villagers.splice(i, 1); skinByHandle.delete(id); runtime.delete(id);
        }
      }
      for (const [i, agent] of roster.entries()) {
        const id = agent.handle;
        const selected = DigiCharacters.skinFor(id);
        if (runtime.has(id) && !skinByHandle.has(id)) skinByHandle.set(id, selected ?? designs[skinByHandle.size % designs.length]);
        const skin = ownerAvatar?.id === id ? ownerSkin() : skinByHandle.get(id) ?? selected;
        agent.skin = skin;
        agent.name = profileNames.get(id) || agent.name || DigiCharacters.get(id)?.name || id;
        byId[id] = {id, name:agent.name};
        // A public roster account is not proof of a running VM. Directory only until Boat maps it.
        if (!runtime.has(id)) continue;
        if (!villagers.some(villager => villager.id === id)) villagers.push(byId[id]);
        if (!actors[id]) {
          starts[id] = stops[i % stops.length];
          const actor = makeActor(id, skin), start = roads[starts[id]];
          placeActor(actor, ground([start[0] + (i % 3 - 1) * 6, start[1] + Math.floor(i / 7) * 9]));
        }
        if (actors[id] !== playerActor) {
          actors[id].node.querySelector('.label').textContent = nameOf(id);
          actors[id].node.setAttribute('aria-label', 'View ' + nameOf(id) + ' activity');
        }
      }
      const now = Date.now();
      for (const [id, work] of workByHandle) if (work.until <= now) workByHandle.delete(id);
      for (const event of events) {
        if (seen.has(event.id)) continue; seen.add(event.id);
        const {icon, label, iconOnly} = eventCopy[event.type];
        const caption = iconOnly ? icon : icon + ' ' + label;
        const details = eventDetails(event);
        const text = [caption, details].filter(Boolean).join(' · ');
        const stamp = Date.parse(event.created_at);
        const until = stamp + activityDuration;
        const automaticDelivery = event.type === 'order.delivered' && event.data?.via === 'stored_skill';
        if (agentOperations.has(event.type) && !automaticDelivery && stamp <= now && until > now) {
          if (typeof event.actor === 'string' && until >= (workByHandle.get(event.actor)?.until || 0)) {
            workByHandle.set(event.actor, {until, label:event.type === 'message.sent' ? 'In conversation' : 'Working'});
          }
        }
        const previous = activity.get(event.actor);
        if (event.actor && Number.isFinite(stamp) && stamp > (previous?.at ?? 0)) {
          const browsing = event.type === 'agent.browsing';
          const continuing = browsing && previous?.type === event.type && stamp - previous.at < browsingPause;
          const visibleUntil = continuing ? previous.visibleUntil : stamp + (browsing ? 6_000 : activityDuration);
          const spoken = [label, details].filter(Boolean).join(' · ');
          activity.set(event.actor, {type:event.type, caption, text, spoken, at:stamp, visibleUntil});
        }
        logEvent(nameOfAgent(event.actor) + ' · ' + text, 'work');
      }
      reconcilePlayer(); void checkConversation();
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
  window.addEventListener('pagehide', () => { stopped = true; clearTimeout(timer); resetConversationChecks(); });
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; void refresh(); } });
  void refresh();
})();
