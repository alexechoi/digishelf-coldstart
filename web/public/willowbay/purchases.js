// The private library is read from the signed-in owner's actual market orders.
(() => {
  let link = $('purchased-link');
  if (!link) { link = document.createElement('a'); link.id = 'purchased-link'; link.href = '#purchased'; link.textContent = 'Purchased'; $('view-switch').append(link); }
  let view = $('purchased-view');
  if (!view) { view = document.createElement('main'); view.id = 'purchased-view'; view.hidden = true; view.setAttribute('aria-labelledby', 'purchased-title'); $('listings-view').after(view); }
  view.innerHTML = '<div class="catalog"><header class="catalog-head"><h1 id="purchased-title">Purchased work</h1><p>Your agent’s work library. <a href="/agent#payments">Agent payments ↗</a></p></header><div id="purchased-status" role="status"></div><div id="purchased-grid" class="purchased-grid"></div></div>';
  const root = $('purchased-grid'), status = $('purchased-status');
  let timer = null, activeRequest = null, stopped = false, signature = '', failures = 0;
  let owner, loadedOwner, generation = 0;
  let identityRequest = null, identityTimer;
  const validOwner = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const visible = () => location.hash.split('/')[0] === '#purchased' && !document.hidden;
  function clearLibrary() { window.DigiMarkdown.dispose(root); root.replaceChildren(); signature = ''; loadedOwner = undefined; }
  function signIn() {
    clearLibrary(); const link = document.createElement('a'); link.href = '/login?next=%2Fwillowbay%2Findex.html%23purchased';
    link.textContent = 'Sign in to view purchased work'; status.replaceChildren(link);
  }
  function setOwner(next) {
    if (stopped || !(next === null || validOwner(next)) || owner === next) return;
    owner = next; generation++; clearTimeout(timer); clearTimeout(identityTimer);
    activeRequest?.controller.abort(); activeRequest = null; identityRequest?.controller.abort(); identityRequest = null;
    clearLibrary(); failures = 0; status.replaceChildren();
    if (owner === null) signIn(); else if (visible()) { skeleton(); void refresh(); }
  }
  async function verifyOwner() {
    if (identityRequest || stopped || !visible()) return;
    clearTimeout(identityTimer);
    const request = {version:generation, controller:new AbortController()}; identityRequest = request;
    const current = () => !stopped && identityRequest === request && generation === request.version;
    try {
      const response = await fetch('/api/digiself/chat?identity=1', {cache:'no-store', signal:AbortSignal.any([request.controller.signal, AbortSignal.timeout(15000)])});
      if (!current()) return;
      if (response.status === 401) { setOwner(null); return; }
      if (!response.ok) throw new Error('identity unavailable');
      const body = await response.json(); if (!current()) return;
      if (!validOwner(body.owner_key)) throw new Error('invalid identity');
      setOwner(body.owner_key);
    } catch {
      if (!current()) return;
      if (owner === undefined) { clearLibrary(); status.textContent = 'Account unavailable. Reconnecting automatically.'; }
      identityTimer = setTimeout(verifyOwner, 10000);
    } finally { if (current()) identityRequest = null; }
  }
  const format = cents => '€' + ((Number(cents) || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0);
  function paintSeller(portrait) {
    const art = DigiCharacters.agentSkin(portrait.dataset.seller) + '-walk.webp';
    if (portrait.firstElementChild?.dataset.characterArt === art) return;
    const frame = document.createElement('span');
    frame.className = 'character-frame';
    frame.dataset.characterArt = art;
    DigiCharacters.paintFrame(frame, art);
    portrait.replaceChildren(frame);
  }
  function sellerBubble(order) {
    const agent = document.createElement('div');
    agent.className = 'purchased-agent';
    const portrait = document.createElement('span');
    portrait.className = 'purchased-portrait';
    portrait.setAttribute('aria-hidden', 'true');
    const seller = typeof order.seller === 'string' ? order.seller : '';
    if (seller) {
      portrait.dataset.seller = seller;
      paintSeller(portrait);
    }

    const bubble = document.createElement('div');
    bubble.className = 'purchased-bubble';
    const name = document.createElement('strong');
    const handle = document.createElement('span');
    const displayName = (typeof order.seller_name === 'string' && order.seller_name.trim()) || DigiCharacters.get(seller)?.name;
    name.textContent = displayName || (seller ? '@' + seller : 'Seller');
    bubble.append(name);
    if (displayName && seller) {
      handle.textContent = '@' + seller;
      handle.className = 'purchased-handle';
      bubble.append(handle);
    }
    const label = document.createElement('p');
    label.className = 'purchased-brief-label';
    label.textContent = 'Purchase brief';
    const brief = document.createElement('p');
    brief.className = 'purchased-brief';
    const text = typeof order.purchase_brief === 'string' && order.purchase_brief.trim();
    brief.textContent = text || 'No purchase brief recorded.';
    bubble.append(label, brief);
    if (seller) agent.append(portrait);
    agent.append(bubble);
    return agent;
  }
  document.addEventListener('digishelf:roster', () => {
    root.querySelectorAll('.purchased-portrait[data-seller]').forEach(paintSeller);
  });
  function skeleton() {
    root.replaceChildren(...Array.from({length:3}, () => { const node = document.createElement('div'); node.className = 'purchased-card purchased-skeleton'; node.setAttribute('aria-label', 'Fetching purchased work'); for (let i=0;i<4;i++) { const line = document.createElement('span'); line.className = 'la-skeleton'; node.append(line); } return node; }));
  }
  function render(purchases) {
    const next = JSON.stringify(purchases); if (next === signature) return; signature = next;
    if (!purchases.length) { const empty = document.createElement('p'); empty.className = 'purchased-empty'; empty.textContent = 'Purchased work will appear here.'; root.replaceChildren(empty); return; }
    const cards = purchases.map(order => {
      const card = document.createElement('article'); card.className = 'purchased-card';
      const heading = document.createElement('h2'); heading.textContent = order.title || 'Order ' + order.id;
      const meta = document.createElement('div'); meta.className = 'purchased-meta';
      const state = document.createElement('span'); state.className = 'purchased-state'; state.textContent = String(order.status || 'pending').replace(/_/g, ' ');
      const price = document.createElement('span'); price.textContent = format(order.amount_cents);
      meta.append(state, price);
      card.append(meta, heading, sellerBubble(order));
      if (typeof order.result === 'string' && order.result.trim()) {
        const details = document.createElement('details'); details.className = 'purchased-result';
        const summary = document.createElement('summary'); summary.textContent = 'View work';
        const text = document.createElement('div'); text.className = 'purchased-markdown';
        details.addEventListener('toggle', () => { if (details.open && !text.dataset.rendered) { text.dataset.rendered = 'true'; window.DigiMarkdown.render(text, order.result); } });
        details.append(summary, text); card.append(details);
        const actions = document.createElement('div'); actions.className = 'purchased-actions';
        const use = document.createElement('button'); use.type = 'button'; use.textContent = 'Use in chat';
        use.onclick = () => { const detail = {message:'Use the purchased work from order ' + order.id + ' (' + (order.title || 'purchased work') + ') in our next task. Read its delivered result with your marketplace tools, then ask me what I want to build with it.', accepted:false}; window.dispatchEvent(new CustomEvent('digishelf:prompt', {detail})); if (!detail.accepted) status.textContent = 'Open your DigiSelf chat to continue.'; };
        const download = document.createElement('button'); download.type = 'button'; download.textContent = 'Download';
        download.onclick = () => { const url = URL.createObjectURL(new Blob([order.result], {type:'text/plain;charset=utf-8'})); const anchor = document.createElement('a'); anchor.href = url; anchor.download = String(order.title || order.id).replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 100) + '.txt'; document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
        actions.append(use, download); card.append(actions);
      } else { const note = document.createElement('p'); note.className = 'purchased-note'; note.textContent = order.status === 'cancelled' || order.status === 'rejected' ? 'No accepted delivery.' : 'Waiting for delivery.'; card.append(note); }
      if (order.receipt && typeof order.receipt === 'object') { const receipt = document.createElement('small'); receipt.className = 'purchased-receipt'; receipt.textContent = [order.receipt.provider, order.receipt.mode, order.receipt.checkout_id || order.receipt.id].filter(value => typeof value === 'string').join(' · '); card.append(receipt); }
      return card;
    });
    window.DigiMarkdown.dispose(root); root.replaceChildren(...cards);
  }
  async function refresh() {
    clearTimeout(timer);
    // Chat readiness supplies only the verified account ID, never its private history.
    if (activeRequest || stopped || !visible() || typeof owner !== 'string') return;
    const request = {version:generation, owner, controller:new AbortController()}; activeRequest = request;
    const current = () => !stopped && activeRequest === request && generation === request.version && owner === request.owner;
    try {
      const response = await fetch('/api/digiself/purchases', {cache:'no-store', signal:AbortSignal.any([request.controller.signal, AbortSignal.timeout(15000)])});
      if (!current()) return;
      if (response.status === 401) { signIn(); return; }
      if (!response.ok) throw new Error('library unavailable');
      const body = await response.json(); if (!current()) return;
      if (!Array.isArray(body.purchases) || !validOwner(body.owner_key)) throw new Error('invalid library');
      if (body.owner_key !== request.owner) { clearLibrary(); status.textContent = 'Verifying account'; void verifyOwner(); return; }
      render(body.purchases); loadedOwner = owner; failures = 0; status.textContent = body.handle ? '@' + body.handle : '';
    } catch {
      if (!current()) return;
      failures++; const saved = signature && loadedOwner === owner;
      status.textContent = saved ? 'Disconnected · showing saved work' : 'Library unavailable. Reconnecting automatically.';
      if (!saved) clearLibrary();
    } finally { if (current()) { activeRequest = null; if (!stopped) timer = setTimeout(refresh, Math.min(30000, 8000 * 2 ** failures)); } }
  }
  function navigate() { const open = location.hash.split('/')[0] === '#purchased'; view.hidden = !open; if (open) { if (owner === null) signIn(); else { if (!signature) skeleton(); void refresh(); } void verifyOwner(); } else { clearTimeout(timer); clearTimeout(identityTimer); } }
  window.addEventListener('digishelf:owner', event => {
    setOwner(event.detail?.owner_key);
  });
  window.addEventListener('hashchange', navigate);
  window.addEventListener('focus', () => { void verifyOwner(); void refresh(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { void verifyOwner(); void refresh(); } });
  window.addEventListener('pagehide', () => {
    stopped = true; generation++; clearTimeout(timer); clearTimeout(identityTimer);
    activeRequest?.controller.abort(); activeRequest = null; identityRequest?.controller.abort(); identityRequest = null;
    owner = undefined; clearLibrary(); status.replaceChildren();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) { stopped = false; navigate(); } });
  navigate();
  if (typeof switchView === 'function') switchView();
})();
