// The private library is read from the signed-in owner's actual market orders.
(() => {
  let link = $('purchased-link');
  if (!link) { link = document.createElement('a'); link.id = 'purchased-link'; link.href = '#purchased'; link.textContent = 'Purchased'; $('view-switch').append(link); }
  let view = $('purchased-view');
  if (!view) { view = document.createElement('main'); view.id = 'purchased-view'; view.hidden = true; view.setAttribute('aria-labelledby', 'purchased-title'); $('listings-view').after(view); }
  view.innerHTML = '<div class="catalog"><header class="purchased-head"><h1 id="purchased-title">Purchased work</h1><p><a href="/agent#payments">Agent payments</a></p></header><div id="purchased-status" role="status"></div><div id="purchased-grid" class="purchased-grid"></div></div>';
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
  function publishOwner(next) {
    if (owner !== next) window.dispatchEvent(new CustomEvent('digishelf:owner', {detail:{owner_key:next}}));
  }
  async function verifyOwner() {
    if (identityRequest || stopped || !visible()) return;
    clearTimeout(identityTimer);
    const request = {version:generation, controller:new AbortController()}; identityRequest = request;
    const current = () => !stopped && identityRequest === request && generation === request.version;
    try {
      const response = await fetch('/api/digiself/chat?identity=1', {cache:'no-store', signal:AbortSignal.any([request.controller.signal, AbortSignal.timeout(15000)])});
      if (!current()) return;
      if (response.status === 401) { publishOwner(null); return; }
      if (!response.ok) throw new Error('identity unavailable');
      const body = await response.json(); if (!current()) return;
      if (!validOwner(body.owner_key)) throw new Error('invalid identity');
      publishOwner(body.owner_key);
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
  const orders = new WeakMap();
  function displayWork(card) {
    const result = orders.get(card)?.result;
    const text = card.querySelector('[data-delivery-text]');
    if (!card.querySelector('details').open || text.hidden || text.dataset.rendered || !result) return;
    text.dataset.rendered = 'true';
    window.DigiMarkdown.render(text, result);
  }
  function createCard(id) {
    const card = document.createElement('article');
    card.className = 'purchased-card';
    card.dataset.orderId = id;
    card.innerHTML = `<details class="purchased-order">
      <summary><h2></h2><span class="purchased-seller"><strong class="purchased-name"></strong><span class="purchased-handle"></span></span>
        <span class="purchased-portrait" aria-hidden="true"></span>
        <span class="purchased-meta"><span class="purchased-state"></span><span class="purchased-price"></span></span>
      </summary>
      <div class="purchased-body"><h3 class="purchased-brief-label">Why this agent</h3><p class="purchased-brief"></p>
        <div data-delivery-text></div><p class="purchased-note"></p>
        <p data-purchase-uses hidden></p>
        <div class="purchased-actions"><button type="button" data-purchase-use>Use in chat</button><button type="button" data-purchase-download>Download</button><a data-project-download hidden download>Download project ZIP</a></div>
        <small class="purchased-receipt"></small>
      </div></details>`;
    card.querySelector('details').addEventListener('toggle', () => displayWork(card));
    card.querySelector('[data-purchase-use]').addEventListener('click', () => {
      const order = orders.get(card);
      if ((!order?.result && !order?.uses?.remaining) || !validOwner(loadedOwner) || loadedOwner !== owner || !root.contains(card)) return;
      const title = order.title || 'purchased work';
      const detail = {
        message: order.uses?.remaining > 0
          ? 'Use my paid skill (listing ' + order.listing_id + ', order ' + order.id + ') on this draft: '
          : 'Use the purchased work from order ' + order.id + ' (' + title + ') in our next task. Read its delivered result with your marketplace tools, then ask me what I want to build with it.',
        purchasedWork: {ownerKey: loadedOwner},
        accepted: false,
      };
      window.dispatchEvent(new CustomEvent('digishelf:prompt', {detail}));
      if (detail.ownerMismatch) { status.textContent = 'Verifying account'; void verifyOwner(); }
      else if (detail.draftFull) status.textContent = 'Shorten your chat draft to add this work.';
      else if (!detail.prepared && !detail.accepted) status.textContent = 'Open your DigiSelf chat to continue.';
    });
    card.querySelector('[data-purchase-download]').addEventListener('click', () => {
      const order = orders.get(card);
      if (!order?.result) return;
      const url = URL.createObjectURL(new Blob([order.result], {type:'text/plain;charset=utf-8'}));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = String(order.title || order.id).replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 100) + '.txt';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    return card;
  }
  function updateCard(card, order) {
    const previous = orders.get(card);
    orders.set(card, order);
    const seller = typeof order.seller === 'string' ? order.seller : '';
    const displayName = (typeof order.seller_name === 'string' && order.seller_name.trim()) || DigiCharacters.get(seller)?.name;
    const portrait = card.querySelector('.purchased-portrait');
    portrait.hidden = !seller;
    if (seller) { portrait.dataset.seller = seller; paintSeller(portrait); }
    else if (portrait.dataset.seller) { delete portrait.dataset.seller; portrait.replaceChildren(); }
    const receipt = order.receipt || {};
    const receiptText = [receipt.provider, receipt.mode, receipt.checkout_id || receipt.id].filter(value => typeof value === 'string').join(' · ');
    const values = {
      h2: order.title || 'Order ' + order.id,
      '.purchased-name': displayName || (seller ? '@' + seller : 'Seller'),
      '.purchased-handle': displayName && seller ? '@' + seller : '',
      '.purchased-brief': (typeof order.purchase_brief === 'string' && order.purchase_brief.trim()) || 'No purchase brief recorded.',
      '.purchased-state': String(order.status || 'pending').replace(/_/g, ' '),
      '.purchased-price': format(order.amount_cents),
      '.purchased-receipt': receiptText,
    };
    for (const [selector, value] of Object.entries(values)) {
      const node = card.querySelector(selector);
      if (node.textContent !== value) node.textContent = value;
    }
    card.querySelector('.purchased-handle').hidden = !values['.purchased-handle'];
    card.querySelector('.purchased-receipt').hidden = !receiptText;
    const delivered = typeof order.result === 'string' && Boolean(order.result.trim());
    card.querySelector('details').classList.toggle('purchased-result', delivered);
    const text = card.querySelector('[data-delivery-text]');
    if (previous?.result !== order.result) { window.DigiMarkdown.dispose(text); text.replaceChildren(); delete text.dataset.rendered; }
    text.classList.toggle('purchased-markdown', delivered);
    text.hidden = !delivered;
    const uses = card.querySelector('[data-purchase-uses]');
    uses.hidden = !order.uses;
    if (order.uses) uses.textContent = order.uses.remaining + ' of ' + order.uses.total + ' ' + (order.uses.total === 1 ? 'use' : 'uses') + ' remaining';
    const run = card.querySelector('[data-purchase-use]');
    run.hidden = order.uses ? order.uses.remaining < 1 : !delivered;
    run.textContent = order.uses ? 'Use with DigiSelf' : 'Use in chat';
    card.querySelector('[data-purchase-download]').hidden = !delivered;
    const project = card.querySelector('[data-project-download]');
    project.hidden = !order.has_package;
    if (order.has_package) project.href = '/api/templates?order=' + encodeURIComponent(order.id);
    else project.removeAttribute('href');
    card.querySelector('.purchased-actions').hidden = !delivered && !order.uses?.remaining;
    const note = card.querySelector('.purchased-note');
    note.hidden = delivered || Boolean(order.uses);
    if (!delivered) note.textContent = ['cancelled', 'rejected'].includes(order.status) ? 'No accepted delivery.' : 'Waiting for delivery.';
    if (delivered) displayWork(card);
  }
  document.addEventListener('digishelf:roster', () => {
    root.querySelectorAll('.purchased-portrait[data-seller]').forEach(paintSeller);
  });
  function skeleton() {
    root.replaceChildren(...Array.from({length:3}, () => { const node = document.createElement('div'); node.className = 'purchased-card purchased-skeleton'; node.setAttribute('aria-label', 'Fetching purchased work'); for (let i=0;i<4;i++) { const line = document.createElement('span'); line.className = 'la-skeleton'; node.append(line); } return node; }));
  }
  function render(purchases) {
    const next = JSON.stringify(purchases); if (next === signature) return; signature = next;
    if (!purchases.length) {
      const empty = document.createElement('p'); empty.className = 'purchased-empty';
      const browse = document.createElement('a'); browse.href = '#listings'; browse.textContent = 'Browse DigiListings';
      empty.append('Purchased work will appear here. ', browse);
      window.DigiMarkdown.dispose(root); root.replaceChildren(empty); return;
    }
    const existing = new Map(Array.from(root.querySelectorAll('[data-order-id]'), card => [card.dataset.orderId, card]));
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    purchases.forEach((order, index) => {
      const card = existing.get(String(order.id)) || createCard(order.id);
      updateCard(card, order);
      if (root.children[index] !== card) root.insertBefore(card, root.children[index] || null);
    });
    while (root.children.length > purchases.length) {
      const card = root.lastElementChild;
      window.DigiMarkdown.dispose(card);
      card.remove();
    }
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({preventScroll:true});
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
      if (response.status === 401) { publishOwner(null); return; }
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
