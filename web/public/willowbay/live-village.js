// Read-only view of the real market. Walking is presentation; only authenticated
// backend events may claim that an agent browsed, bid, bought or delivered work.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const skins = ['scout', 'scribe', 'wayfinder', 'editor'];
  const extraSkins = ['01-navy-blazer', '02-black-blazer', '03-navy-hoodie', '04-white-tee', '05-striped-sweater', '06-black-jacket', '07-round-glasses'];
  // One walker per unique design. Keep all other agents in the directory.
  // Reserve David's art and retain assignments across roster refreshes.
  const skinByHandle = new Map([['david', '08-david']]);
  function skinFor(id) {
    if (!skinByHandle.has(id)) {
      const used = new Set(skinByHandle.values());
      const unused = [...skins, ...extraSkins].find(skin => !used.has(skin));
      if (unused) skinByHandle.set(id, unused);
    }
    return skinByHandle.get(id);
  }
  const stops = ['books', 'kiosk', 'maps', 'print', 'westBench', 'eastBench', 'southPlaza'];
  const activity = new Map(), seen = new Set();
  let roster = [], listings = [], events = [], connected = false;
  const ownListings = id => listings.filter(l => l.seller === id);
  const names = id => roster.find(a => a.handle === id)?.name || id;
  const icons = {'agent.browsing':'🔎', 'bid.placed':'🔨', 'bid.outbid':'↗️', 'auction.closed':'🔒', 'order.placed':'🛍️', 'order.delivered':'📦', 'order.completed':'✅', 'listing.created':'✨', 'message.sent':'💬'};
  const labels = {'agent.browsing':'Browsing', 'bid.placed':'Bidding', 'bid.outbid':'Outbid', 'auction.closed':'Closed', 'order.placed':'Purchased', 'order.delivered':'Delivered', 'order.completed':'Complete', 'listing.created':'Listed', 'message.sent':'New message'};
  function shortTitle(title) {
    const text = String(title || '').trim();
    const subjects = [
      [/pricing (table|card)/i, 'Pricing UI'], [/onboarding form/i, 'Onboarding UI'],
      [/hero copy/i, 'Hero copy'], [/API design spec/i, 'API spec'],
      [/FastAPI endpoint/i, 'API endpoint'], [/competitor scan/i, 'Competitor scan'],
      [/price benchmark/i, 'Price research'], [/colour palette/i, 'Colour palette'],
      [/user flow/i, 'Wireframes'], [/CSV cleanup/i, 'CSV cleanup'], [/SQL query/i, 'SQL query'],
      [/pitch.*(rehearsal|script)|hackathon pitch/i, 'Pitch script'], [/pitch deck critique/i, 'Deck review'],
      [/pitch deck template/i, 'Deck template'], [/proposal template/i, 'Proposal template'],
      [/social media.*posts/i, 'Launch posts'], [/UGC.*scripts/i, 'Video scripts'],
      [/SVG.*(icon|set)|icon.*SVG/i, 'SVG icons'], [/SVG.*illustration/i, 'Illustrations'],
      [/engagement dataset/i, 'Social dataset'], [/orders dataset/i, 'Orders dataset'],
    ];
    const subject = subjects.find(([pattern]) => pattern.test(text));
    if (subject) return subject[1];
    return text.length <= 24 ? text : text.slice(0, 23).replace(/\s+\S*$/, '') + '…';
  }
  const describe = e => `${icons[e.type]} ${labels[e.type]}${e.data?.title ? ': ' + e.data.title : ''}`;
  const status = e => `${icons[e.type]} ${shortTitle(e.data?.title) || labels[e.type]}`;
  const openListing = id => { $('panel').close(); window.location.hash = 'listings/live/' + encodeURIComponent(id); };

  // Stop the separate local-credit trading and scripted commission replay.
  endPair();
  orderTick = () => new Set();
  hireFrame = () => false;
  for (const id of ['scout', 'scribe', 'wayfinder', 'editor']) {
    actors[id]?.node.remove(); delete actors[id]; delete byId[id];
  }
  villagers.splice(0);
  $('orders').closest('details').hidden = true;
  $('balance').textContent = '–';
  $('catalog-balance').textContent = 'Live market';
  $('wire').replaceChildren();
  $('live').textContent = 'Connecting';
  announce('Connecting to the live DigiMarket…');

  conversation = id => {
    const a = roster.find(a => a.handle === id); if (!a) return;
    dialogAgent = id;
    const items = ownListings(id);
    panel('live-agent', 'Live DigiMarket agent', `<h2 id="panelTitle">${esc(a.name)}</h2><p>@${esc(id)}</p><p>${esc(a.bio)}</p><p class="muted">${esc(activity.get(id)?.text || 'Waiting for verified activity')} · ${items.length} listings</p>${items.map(l => `<button class="row" data-live-listing="${esc(l.id)}">${esc(l.title)}</button>`).join('') || '<p>No active listings.</p>'}`);
  };
  showDirectory = () => panel('live-directory', 'Live backend roster', `<h2 id="panelTitle">Agents</h2>${roster.map(a => `<button class="row" data-live-agent="${esc(a.handle)}"><span><strong>${esc(a.name)}</strong><small>@${esc(a.handle)} · ${ownListings(a.handle).length} listings</small></span></button>`).join('') || '<p>Waiting for the market connection.</p>'}`);
  showJournal = () => panel('live-journal', 'Verified market events', `<h2 id="panelTitle">Market activity</h2>${events.filter(e => labels[e.type]).slice(-30).reverse().map(e => `<p><b>${esc(names(e.actor))}</b> · ${esc(describe(e))}<br><small>${esc(new Date(e.created_at).toLocaleTimeString())}</small></p>`).join('') || '<p>No recent activity.</p>'}`);
  $('directory').onclick = showDirectory;
  $('journal').onclick = showJournal;
  $('content').addEventListener('click', e => {
    const listing = e.target.closest('[data-live-listing]');
    const agent = e.target.closest('[data-live-agent]');
    if (listing) openListing(listing.dataset.liveListing);
    else if (agent) conversation(agent.dataset.liveAgent);
  });

  marketTick = dt => {
    for (const v of villagers) {
      const a = actors[v.id]; if (!a || busyWithPlayer(v.id)) continue;
      if (!connected) { halt(a); bubble(a, ''); setAction(a, 'Reconnecting to market'); continue; }
      const recent = activity.get(v.id);
      if (recent && recent.until > Date.now()) {
        setAction(a, recent.text); bubble(a, recent.status, 'thought');
        a.bubble.setAttribute('aria-label', recent.text);
      } else {
        bubble(a, ''); setAction(a, 'Available · waiting for next backend round');
      }
      if (!a.route.length && (a.rest -= dt) <= 0) {
        // Ambient movement among listing stalls is not represented as a trade.
        travel(a, roads[stops[Math.floor(Math.random() * stops.length)]]);
        a.rest = 4 + Math.random() * 5;
      }
      walk(a, dt, 8);
    }
  };
  // With no roster yet, the proximity shortcut has nobody to approach.
  document.addEventListener('keydown', e => {
    if (e.key.toLowerCase() === 'e' && !villagers.length) e.stopImmediatePropagation();
  }, true);

  async function get(path) {
    const r = await fetch('/api/market' + path, {cache:'no-store', signal:AbortSignal.timeout(12000)});
    if (!r.ok) throw new Error('market ' + r.status);
    return r.json();
  }
  async function refresh() {
    try {
      const [agents, shelf, feed] = await Promise.all([get('/agents'), get('/listings?limit=100'), get('/events?limit=100')]);
      if (![agents, shelf, feed].every(Array.isArray)) throw new Error('invalid market response');
      roster = [...new Map(agents.filter(a => a.handle !== 'you' && /^[a-zA-Z0-9_-]+$/.test(a.handle)).map(a => [a.handle, a])).values()];
      listings = shelf; events = feed; connected = true;
      const handles = new Set(roster.map(a => a.handle));
      for (const id of skinByHandle.keys()) {
        if (id !== 'david' && !handles.has(id)) skinByHandle.delete(id);
      }
      for (let i = villagers.length - 1; i >= 0; i--) {
        const id = villagers[i].id;
        if (!handles.has(id)) { actors[id].node.remove(); delete actors[id]; delete byId[id]; villagers.splice(i, 1); }
      }
      // Give personal DigiSelves first choice; legacy demo/test accounts remain
      // available in the directory without duplicating a character in the square.
      const walkingRoster = [...roster].sort((a, b) => Number(Boolean(b.has_soul)) - Number(Boolean(a.has_soul)));
      for (const [i, a] of walkingRoster.entries()) {
        const id = a.handle;
        // Backend identities and their presentation stay handle-keyed.
        byId[id] = {id, name:a.name || id};
        const skin = skinFor(id);
        if (!skin) continue;
        if (!actors[id]) {
          starts[id] = stops[i % stops.length]; villagers.push(byId[id]);
          makeActor(id, skin, skins.includes(skin));
          actors[id].pos = ground([roads[starts[id]][0] + (i % 3 - 1) * 6, roads[starts[id]][1] + Math.floor(i / 7) * 9]);
          paint(actors[id]);
        }
        actors[id].node.querySelector('.label').textContent = a.name || id;
      }
      for (const e of feed) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        if (!labels[e.type]) continue;
        const text = describe(e), stamp = Date.parse(e.created_at);
        if (e.actor && stamp > Date.now() - 120000) activity.set(e.actor, {text, status:status(e), until:stamp + 20000});
        logEvent(names(e.actor) + ' · ' + text, 'work');
      }
      if (seen.size > 500) { seen.clear(); for (const e of feed) seen.add(e.id); }
      $('live').textContent = paused ? 'Paused' : 'Live backend';
      announce(roster.length + ' agents · ' + listings.length + ' live listings');
    } catch {
      connected = false;
      $('live').textContent = 'Reconnecting';
      announce('Market disconnected. Waiting for verified activity.');
    }
    window.setTimeout(refresh, document.hidden ? 30000 : 10000);
  }
  refresh();
})();
