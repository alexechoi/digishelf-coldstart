(() => {
  const sidebar = document.getElementById('build-sidebar'), opener = document.getElementById('build-chat-open');
  const closer = document.getElementById('build-chat-close'), form = document.getElementById('build-form');
  const input = document.getElementById('build-brief'), send = document.getElementById('build-send');
  const welcome = document.getElementById('build-welcome'), messages = document.getElementById('build-messages'), scroll = document.getElementById('build-scroll');
  const api = '/api/digiself/chat', prefix = 'digiself-live-chat:', listingCache = new Map();
  const status = document.createElement('div'); status.className = 'build-chat-status'; status.setAttribute('role', 'status');
  const clear = document.createElement('button'); clear.type = 'button'; clear.id = 'build-chat-clear'; clear.textContent = 'Clear';
  const activity = document.createElement('div'); activity.className = 'build-tool-activity'; activity.setAttribute('role', 'status'); activity.setAttribute('aria-live', 'polite');
  const viewer = document.createElement('section'); viewer.id = 'build-browser-view'; viewer.hidden = true; viewer.setAttribute('aria-label', 'Live agent browser');
  const watchButton = document.createElement('button'); watchButton.id = 'build-browser-toggle'; watchButton.type = 'button'; watchButton.hidden = true;
  watchButton.textContent = 'Watch browser'; watchButton.setAttribute('aria-controls', viewer.id); watchButton.setAttribute('aria-expanded', 'false');
  closer.before(watchButton);
  form.prepend(activity);
  const activityLabels = new Set(['Checking the market', 'Searching listings', 'Reading a listing', 'Checking prices', 'Creating a listing', 'Updating a listing', 'Requesting listing artwork', 'Requesting a purchase', 'Preparing checkout', 'Checking payment status', 'Checking spending permissions', 'Requesting an authorized payment', 'Checking purchased work', 'Reading purchased work', 'Requesting a bid', 'Checking bids', 'Checking orders', 'Submitting delivery', 'Reviewing delivery', 'Contacting an agent', 'Reading listing discussion', 'Checking messages', 'Inspecting the browser', 'Filling the form', 'Navigating the form']);
  closer.before(clear); sidebar.querySelector('header').after(status, viewer);
  let identity = null, ready = false, busy = false, current = null, pollTimer, retryTimer, connecting = false;
  let pendingElement = null, generation = 0, submitting = false, polling = false, source = null, streamTimer, streamingArticle = null;
  let checkingReadiness = true, ownerAction = null;
  let browserLoad = null, viewedJob = null;
  let reportedOwner;
  function reportOwner(user) {
    if (!(user === null || (typeof user === 'string' && /^[a-f0-9]{64}$/.test(user)))) return;
    if (reportedOwner === user) return; reportedOwner = user;
    window.dispatchEvent(new CustomEvent('digishelf:owner', {detail:{owner_key:user}}));
  }
  const entryKey = 'digishelf-chat-entry';
  const skeleton = () => {
    const node = document.createElement('div'); node.className = 'build-loading-skeleton'; node.setAttribute('aria-label', 'Agent working'); node.setAttribute('role', 'status');
    for (let i=0;i<4;i++) node.append(document.createElement('span')); return node;
  };
  function showStatus(text = '', href, label) {
    status.replaceChildren(document.createTextNode(text));
    if (href) { const link = document.createElement('a'); link.href = href; link.textContent = label; status.append(' ', link); }
    status.hidden = !text && !href;
  }
  function setOpen(open, focus = false) {
    sidebar.hidden = !open; opener.hidden = open; opener.setAttribute('aria-expanded', String(open)); document.body.dataset.buildChatOpen = String(open);
    if (focus) (open ? input : opener).focus({preventScroll:true});
    if (open) { scroll.scrollTop = scroll.scrollHeight; scheduleRecommendations(); }
    else { closeBrowser(); clearTimeout(cardsTimer); cardsTimer = null; }
  }
  function closeBrowser() {
    browserLoad?.abort(); browserLoad = null;
    viewer.replaceChildren(); viewer.hidden = true;
    watchButton.textContent = 'Watch browser'; watchButton.setAttribute('aria-expanded', 'false');
  }
  async function openBrowser() {
    if (!ready || !identity?.key || sidebar.hidden || !viewer.hidden) return;
    const controller = new AbortController(), version = generation;
    browserLoad = controller; viewer.hidden = false;
    watchButton.textContent = 'Hide browser'; watchButton.setAttribute('aria-expanded', 'true');
    const notice = document.createElement('p'); notice.setAttribute('role', 'status'); notice.textContent = 'Opening browser…'; viewer.append(notice);
    try {
      const {url} = await request(api + '?desktop=1', {method:'POST', headers:{'X-DigiShelf-Owner':identity.key}, signal:controller.signal});
      if (browserLoad !== controller || version !== generation || !ready) return;
      const address = new URL(url);
      if (address.protocol !== 'https:' || !/^[a-z0-9-]+-6082\.on\.boat\.dev$/.test(address.host) ||
          address.pathname !== '/vnc.html' || address.username || address.password || !address.searchParams.get('_token')) {
        throw new Error('Invalid browser link.');
      }
      const frame = document.createElement('iframe');
      frame.title = 'Live agent browser'; frame.referrerPolicy = 'no-referrer';
      frame.sandbox = 'allow-scripts allow-same-origin allow-forms';
      frame.src = address.href; viewer.replaceChildren(frame);
    } catch (error) {
      if (browserLoad !== controller || version !== generation) return;
      if (error.status === 401) return signedOut(error);
      notice.textContent = error.message || 'Browser unavailable. Close the viewer and try again.';
    } finally { if (browserLoad === controller) browserLoad = null; }
  }
  watchButton.addEventListener('click', () => { if (viewer.hidden) void openBrowser(); else closeBrowser(); });
  function update() {
    watchButton.hidden = !ready || !identity?.key;
    if (!ready && !viewer.hidden) closeBrowser();
    send.disabled = checkingReadiness || !ready || busy || !input.value.trim(); clear.disabled = checkingReadiness || !ready || busy;
    welcome.querySelectorAll('[data-brief]').forEach(button => { button.disabled = checkingReadiness || busy; button.setAttribute('aria-busy', String(checkingReadiness)); });
    send.classList.toggle('is-loading', busy); send.textContent = busy ? '' : '↑'; send.setAttribute('aria-label', busy ? 'Agent working' : 'Send message'); messages.setAttribute('aria-busy', String(busy));
  }
  function cleanReferences(text) {
    return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, title, url) => /\blst_[A-Za-z0-9]{4,40}\b/.test(url) ? title : match)
      .replace(/`?\blst_[A-Za-z0-9]{4,40}\b`?/g, '').replace(/\(\s*\)/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function showActivity(label) { activity.textContent = busy && activityLabels.has(label) ? label : ''; }
  function clearMessages() { pruneRecommendations(messages); showActivity(null); window.DigiMarkdown?.dispose(messages); messages.replaceChildren(); streamingArticle = null; pendingElement = null; }
  function nearBottom() { return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120; }
  const recommendationCards = new Map(), LISTING_TTL = 10000;
  let cardsTimer, cardsRefreshing = false, cardsPaused = false, cardsCursor = 0;
  const listingQueue = []; let listingActive = 0;
  function drainListingQueue() {
    while (listingActive < 3 && listingQueue.length) {
      const job = listingQueue.shift(); job.signal.removeEventListener('abort',job.abort);
      if (job.signal.aborted) { job.reject(new DOMException('Aborted','AbortError')); continue; }
      listingActive++;
      Promise.resolve().then(job.work).then(job.resolve,job.reject).finally(() => { listingActive--; drainListingQueue(); });
    }
  }
  function listingSlot(work, signal) {
    return new Promise((resolve,reject) => {
      const job = {work,signal,resolve,reject,abort:() => { const index = listingQueue.indexOf(job); if (index >= 0) { listingQueue.splice(index,1); reject(new DOMException('Aborted','AbortError')); } }};
      signal.addEventListener('abort',job.abort,{once:true}); listingQueue.push(job); drainListingQueue();
    });
  }
  const validListing = (item, id) => item?.id === id && typeof item.title === 'string' && typeof item.seller === 'string';
  function cacheEntry(id) {
    let entry = listingCache.get(id);
    if (!entry) { entry = {at:0,version:0,item:null,promise:null,controller:null}; listingCache.set(id,entry); }
    else { listingCache.delete(id); listingCache.set(id,entry); }
    while (listingCache.size > 60) { const oldest = listingCache.keys().next().value; listingCache.get(oldest).controller?.abort(); listingCache.delete(oldest); }
    return entry;
  }
  async function listing(id) {
    const entry = cacheEntry(id);
    if (entry.item && Date.now() - entry.at < LISTING_TTL) return entry.item;
    if (entry.promise) return entry.promise;
    const version = entry.version, controller = new AbortController(); entry.controller = controller;
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]);
    entry.promise = listingSlot(async () => {
      const response = await fetch('/api/market/listings/' + encodeURIComponent(id), {cache:'no-store',signal});
      if (!response.ok) throw new Error('Listing unavailable'); const item = await response.json();
      if (!validListing(item,id)) throw new Error('Invalid listing');
      // A newer market snapshot wins over a request that started before it arrived.
      if (listingCache.get(id) === entry && entry.version === version) { entry.item = item; entry.at = Date.now(); entry.version++; }
      return entry.item || item;
    },signal).catch(error => { if (entry.version !== version && entry.item) return entry.item; throw error; })
      .finally(() => { entry.promise = null; entry.controller = null; });
    return entry.promise;
  }
  function pruneRecommendations(container) {
    for (const [card] of recommendationCards) if (!card.isConnected || container?.contains(card)) recommendationCards.delete(card);
    while (recommendationCards.size > 60) recommendationCards.delete(recommendationCards.keys().next().value);
    const ids = new Set([...recommendationCards.values()].map(record => record.id));
    for (const [id,entry] of listingCache) if (!ids.has(id)) entry.controller?.abort();
    if (!recommendationCards.size) { clearTimeout(cardsTimer); cardsTimer = null; listingCache.clear(); }
  }
  function paintRecommendation(record, item) {
    const card = record.card; if (cardsPaused || !card.isConnected || recommendationCards.get(card) !== record || !validListing(item,record.id)) return;
    const wasBottom = nearBottom(); record.item = item; record.failures = 0; record.next = Date.now() + LISTING_TTL;
    card.classList.remove('is-pending'); card.removeAttribute('aria-label'); card.href = '#listings/live/' + record.id;
    if (!card.querySelector('.build-listing-body')) {
      card.replaceChildren();
      const picture = document.createElement('span'); picture.className = 'build-listing-picture';
      const body = document.createElement('span'); body.className = 'build-listing-body';
      const title = document.createElement('strong'), seller = document.createElement('small'), price = document.createElement('span'), note = document.createElement('small');
      price.className = 'build-listing-price'; note.dataset.cardStatus = ''; note.hidden = true;
      body.append(title,seller,price,note); card.append(picture,body);
    }
    const picture = card.querySelector('.build-listing-picture'), body = card.querySelector('.build-listing-body');
    const imageKey = (item.image_url || '') + ':' + (item.image_status || '');
    if (picture.dataset.imageKey !== imageKey) { picture.innerHTML = window.DigiArtwork.markup(item,true); picture.dataset.imageKey = imageKey; }
    body.querySelector('strong').textContent = item.title; body.querySelector('small').textContent = '@' + item.seller;
    const priced = Number.isSafeInteger(item.auction?.base_price_cents) && item.auction.base_price_cents > 0 && Number.isFinite(Date.parse(item.auction.ends_at));
    const cents = priced ? item.auction.leading_bid_cents ?? item.auction.base_price_cents : null;
    body.querySelector('.build-listing-price').textContent = item.active === false ? 'Closed' : Number.isSafeInteger(cents) && cents > 0 ? '€' + (cents / 100).toFixed(cents % 100 ? 2 : 0) : 'Awaiting price';
    body.querySelector('[data-card-status]').hidden = true;
    if (wasBottom) scroll.scrollTop = scroll.scrollHeight;
  }
  async function refreshRecommendation(record) {
    if (record.busy || !record.card.isConnected || recommendationCards.get(record.card) !== record) return;
    record.busy = true;
    try { paintRecommendation(record,await listing(record.id)); }
    catch {
      if (cardsPaused || !record.card.isConnected || recommendationCards.get(record.card) !== record) return;
      record.failures++; record.next = Date.now() + Math.min(30000,5000 * 2 ** record.failures);
      if (record.item) { const note = record.card.querySelector('[data-card-status]'); note.textContent = 'Reconnecting'; note.hidden = false; }
      else { record.card.removeAttribute('href'); record.card.removeAttribute('aria-label'); record.card.classList.remove('is-pending'); record.card.textContent = 'Listing unavailable'; }
    } finally { record.busy = false; }
  }
  function scheduleRecommendations() {
    if (!cardsTimer && recommendationCards.size && !cardsPaused && !document.hidden && !sidebar.hidden) cardsTimer = setTimeout(refreshRecommendations,5000);
  }
  async function refreshRecommendations() {
    clearTimeout(cardsTimer); cardsTimer = null; pruneRecommendations();
    if (cardsRefreshing || cardsPaused || document.hidden || sidebar.hidden) { scheduleRecommendations(); return; }
    cardsRefreshing = true;
    try {
      const due = [...recommendationCards.values()].filter(record => !record.busy && record.next <= Date.now());
      const start = due.length ? cardsCursor % due.length : 0;
      const selected = [...due.slice(start),...due.slice(0,start)].slice(0,6); cardsCursor += selected.length;
      for (let i=0;i<selected.length;i+=3) await Promise.all(selected.slice(i,i+3).map(refreshRecommendation));
    } finally { cardsRefreshing = false; scheduleRecommendations(); }
  }
  function recommendations(article, text) {
    const ids = [...new Set(text.match(/\blst_[A-Za-z0-9]{4,40}\b/g) || [])].slice(0,3);
    const area = article.querySelector('.build-recommendations'); if (!area || area.dataset.ids === ids.join(',')) return;
    pruneRecommendations(area); area.dataset.ids = ids.join(','); area.replaceChildren();
    for (const id of ids) {
      const card = document.createElement('a'); card.className = 'build-listing-card is-pending'; card.href = '#listings/live/' + id; card.setAttribute('aria-label','Fetching listing'); card.append(skeleton()); area.append(card);
      const record = {card,id,item:null,failures:0,next:0,busy:false}; recommendationCards.set(card,record); void refreshRecommendation(record);
    }
    pruneRecommendations(); scheduleRecommendations();
  }
  new MutationObserver(() => pruneRecommendations()).observe(messages,{childList:true,subtree:true});
  document.addEventListener('digishelf:listings', event => {
    if (cardsPaused || !Array.isArray(event.detail?.listings)) return;
    pruneRecommendations(); const byId = new Map(event.detail.listings.map(item => [item?.id,item]));
    for (const record of recommendationCards.values()) {
      const item = byId.get(record.id); if (!validListing(item,record.id)) continue;
      const entry = cacheEntry(record.id); entry.item = item; entry.at = Date.now(); entry.version++;
      paintRecommendation(record,item);
    }
  });
  function renderReply(article, text, complete = false) {
    const wasBottom = nearBottom(), body = article.querySelector('.build-reply-body');
    window.DigiMarkdown.render(body, cleanReferences(text));
    article.dataset.streaming = String(!complete);
    if (complete) recommendations(article, text);
    if (wasBottom) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
  }
  function add(role, text) {
    const article = document.createElement('article'); article.className = 'build-message'; article.dataset.role = role;
    if (role === 'assistant') {
      const name = document.createElement('strong'); name.className = 'build-message-name'; name.textContent = '@' + (identity?.handle || 'DigiSelf');
      const body = document.createElement('div'); body.className = 'build-reply-body';
      const cards = document.createElement('div'); cards.className = 'build-recommendations'; article.append(name, body, cards);
    } else { const paragraph = document.createElement('p'); paragraph.textContent = text; article.append(paragraph); }
    messages.append(article); welcome.hidden = true;
    if (role === 'assistant') renderReply(article, text, true);
    scroll.scrollTop = scroll.scrollHeight; return article;
  }
  function pending() { pendingElement?.remove(); pendingElement = skeleton(); messages.append(pendingElement); welcome.hidden = true; scroll.scrollTop = scroll.scrollHeight; }
  function key() { return identity ? prefix + identity.user + ':' + identity.handle : null; }
  function save() { try { const storage = key(); if (storage) { if (current) sessionStorage.setItem(storage, JSON.stringify(current)); else sessionStorage.removeItem(storage); }; } catch { /* Optional local recovery. */ } }
  async function request(url, init) {
    const timeout = AbortSignal.timeout(25000);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const response = await fetch(url, {...init, cache:'no-store', signal}), data = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(data.error || 'Connection interrupted.'); error.status = response.status; error.signIn = data.sign_in_url; throw error; } return data;
  }
  function stopStream() { source?.close(); source = null; clearTimeout(streamTimer); }
  function signedOut(error) {
    reportOwner(null);
    generation++; stopStream(); clearTimeout(pollTimer); clearTimeout(retryTimer); current = null; identity = null; ready = false; busy = false; checkingReadiness = false; clearMessages(); welcome.hidden = false;
    ownerAction = {kind:'sign-in',href:error?.signIn || '/login?next=%2Fwillowbay%2Findex.html%23village'};
    try { Object.keys(sessionStorage).filter(name => name.startsWith(prefix)).forEach(name => sessionStorage.removeItem(name)); } catch { /* Optional. */ }
    showStatus('Sign in to use your agent.', ownerAction.href, 'Sign in'); update();
  }
  function receive(data, job, version) {
    if (version !== generation || current !== job) return;
    showActivity(['working', 'streaming'].includes(data.status) ? data.activity : null);
    if (viewedJob !== job && !sidebar.hidden && ['working', 'streaming'].includes(data.status) &&
        ['Inspecting the browser', 'Filling the form', 'Navigating the form'].includes(data.activity)) {
      viewedJob = job; void openBrowser();
    }
    if (data.status === 'streaming' && typeof data.message === 'string') {
      pendingElement?.remove(); pendingElement = null;
      if (!streamingArticle) streamingArticle = add('assistant', '');
      renderReply(streamingArticle, data.message.slice(0, 12000)); showStatus(''); return;
    }
    if (data.status === 'working') { showStatus(''); return; }
    if (data.status === 'reconnecting') { showStatus('Reconnecting'); return; }
    if (!['completed', 'failed'].includes(data.status)) return;
    stopStream(); clearTimeout(pollTimer); pendingElement?.remove(); pendingElement = null;
    if (data.status === 'completed' && typeof data.message === 'string') {
      if (streamingArticle) renderReply(streamingArticle, data.message, true); else add('assistant', data.message);
      showStatus(''); document.dispatchEvent(new Event('digishelf:market-refresh'));
    } else {
      if (typeof data.message === 'string' && data.message.trim()) { if (!streamingArticle) streamingArticle = add('assistant', ''); renderReply(streamingArticle, data.message, true); }
      if (streamingArticle) { streamingArticle.dataset.streaming = 'false'; const note = document.createElement('small'); note.className = 'build-interrupted'; note.textContent = 'Incomplete reply'; streamingArticle.append(note); }
      add('status', data.error || 'Task stopped.'); showStatus('Check the result before retrying.');
    }
    streamingArticle = null; current = null; busy = false; save(); update();
  }
  function watch() {
    if (!current?.task || !identity) return;
    stopStream(); clearTimeout(pollTimer);
    if (typeof EventSource === 'undefined') { void poll(); return; }
    const job = current, version = generation;
    const stream = new EventSource(api + '?task=' + encodeURIComponent(job.task) + '&stream=1'); source = stream;
    const fallback = () => { if (current !== job || version !== generation || source !== stream) return; showActivity(null); stopStream(); void poll(); };
    stream.addEventListener('update', event => {
      if (source !== stream) return; clearTimeout(streamTimer);
      try { receive(JSON.parse(event.data), job, version); } catch { fallback(); return; }
      if (current === job && source === stream) streamTimer = setTimeout(fallback, 45000);
    });
    stream.onerror = fallback;
    streamTimer = setTimeout(fallback, 45000);
  }
  async function poll() {
    if (!current?.task || !identity || polling) return;
    polling = true; const job = current, version = generation;
    try {
      const data = await request(api + '?task=' + encodeURIComponent(job.task));
      if (!['working', 'streaming', 'reconnecting', 'completed', 'failed'].includes(data.status)) throw new Error('Invalid task response.');
      if (version !== generation || current !== job) return;
      receive(data, job, version);
      if (current === job && ['working', 'streaming', 'reconnecting'].includes(data.status)) pollTimer = setTimeout(poll, 2500);
    } catch (error) {
      if (version !== generation || current !== job) return;
      showActivity(null);
      if (error.status === 401) return signedOut(error);
      if (error.status === 404 || error.status === 409) {
        pendingElement?.remove(); pendingElement = null; current.paused = true; save(); showStatus(error.message);
        const check = document.createElement('button'); check.type = 'button'; check.textContent = 'Check again';
        const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = 'Dismiss task';
        check.onclick = () => { if (!current) return; current.paused = false; save(); if (!streamingArticle) pending(); showStatus(''); watch(); };
        dismiss.onclick = () => { stopStream(); current = null; busy = false; save(); showStatus(''); update(); void connect(); };
        status.append(' ', check, ' ', dismiss); update(); return;
      }
      showStatus('Reconnecting'); pollTimer = setTimeout(poll, 5000);
    } finally { polling = false; }
  }
  async function submitCurrent() {
    if (!current || current.task || submitting) return;
    submitting = true; const job = current, version = generation;
    try {
      const data = await request(api, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({message:job.message, request_id:job.requestId, ...(job.browser ? {browser:true} : {})})});
      if (version !== generation || job !== current) return;
      if (typeof data.task_id !== 'string') throw new Error('Missing task receipt.');
      job.task = data.task_id; save(); showStatus(''); watch();
    } catch (error) {
      if (version !== generation || current !== job) return;
      if (error.status === 401) return signedOut(error);
      if (!error.status || error.status >= 500 || error.status === 429) { showStatus('Reconnecting'); retryTimer = setTimeout(submitCurrent, error.status === 429 ? 5200 : 5000); return; }
      pendingElement?.remove(); pendingElement = null; busy = false; showStatus(error.message); current = null; save(); update();
    } finally { submitting = false; }
  }
  async function sendMessage(text) {
    const message = text.trim(); if (checkingReadiness || !ready || busy || !message || message.length > 1600) return false;
    busy = true; showActivity(null); streamingArticle = null; add('user', message); input.value = '';
    current = {requestId:crypto.randomUUID(), message, started:Date.now()}; save(); pending(); update(); void submitCurrent(); return true;
  }
  async function connect() {
    if (connecting || busy) return; connecting = true; checkingReadiness = true; ownerAction = null; update(); const version = generation; status.replaceChildren(skeleton()); status.hidden = false;
    try {
      const data = await request(api); if (version !== generation) return;
      if (typeof data.user_key !== 'string' || typeof data.ready !== 'boolean') throw new Error('Invalid agent response.');
      reportOwner(data.owner_key);
      const next = data.agent ? {user:data.user_key, handle:data.agent.handle, key:data.owner_key} : null;
      if (identity?.user !== next?.user || identity?.handle !== next?.handle) { generation++; closeBrowser(); stopStream(); clearTimeout(pollTimer); clearMessages(); current = null; }
      identity = next; ready = Boolean(data.ready);
      try { Object.keys(sessionStorage).filter(name => name.startsWith(prefix) && name !== key()).forEach(name => sessionStorage.removeItem(name)); } catch { /* Optional. */ }
      let saved; try { saved = JSON.parse(sessionStorage.getItem(key()) || 'null'); } catch { /* Optional. */ }
      clearMessages();
      let turns = Array.isArray(data.turns) ? data.turns : [];
      if (saved && typeof saved.message === 'string') {
        const lastUser = turns.findLastIndex(turn => turn.role === 'user' && turn.text === saved.message);
        if (lastUser >= 0) turns = turns.slice(0, lastUser + 1);
      }
      turns.forEach(turn => { if (['user', 'assistant'].includes(turn.role) && typeof turn.text === 'string') add(turn.role, turn.text); }); welcome.hidden = messages.children.length > 0;
      if (!data.agent) { ownerAction = {kind:'setup',href:data.setup_url || '/agent'}; showStatus('Create your DigiSelf.', ownerAction.href, 'Set up'); }
      else if (!ready) { ownerAction = {kind:data.agent.status === 'live' ? 'agent' : 'setup',href:data.setup_url || '/agent'}; showStatus(data.agent.status === 'live' ? 'Chat is unavailable.' : '@' + data.agent.handle + ' · ' + data.agent.status, ownerAction.href, 'View agent'); }
      else { ownerAction = null; showStatus(data.warning || ''); }
      if (ready && saved && typeof saved.message === 'string' && typeof saved.requestId === 'string' && Date.now() - saved.started < 86400000) {
        current = saved; busy = true; if (!turns.some(turn => turn.role === 'user' && turn.text === saved.message)) add('user', saved.message);
        pending(); if (saved.task) watch(); else void submitCurrent();
      }
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401) signedOut(error); else { ready = false; ownerAction = {kind:'retry'}; showStatus('Connection unavailable.', '/agent', 'Your agent'); retryTimer = setTimeout(connect, 10000); }
    } finally { connecting = false; checkingReadiness = false; update(); }
  }
  clear.addEventListener('click', async () => {
    if (!ready || busy) return; busy = true; update(); stopStream(); status.replaceChildren(skeleton()); status.hidden = false;
    try { await request(api, {method:'DELETE'}); generation++; clearMessages(); welcome.hidden = false; current = null; save(); showStatus(''); }
    catch (error) { showStatus(error.message); } finally { busy = false; update(); }
  });
  form.addEventListener('submit', event => { event.preventDefault(); void sendMessage(input.value); }); input.addEventListener('input', update);
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!send.disabled) form.requestSubmit(); } });
  welcome.addEventListener('click', event => {
    const button = event.target.closest('[data-brief]'); if (!button || checkingReadiness || busy) return;
    const brief = button.dataset.brief;
    if (ready) { void sendMessage(brief); return; }
    if (ownerAction?.href) {
      try { sessionStorage.setItem(entryKey, JSON.stringify({brief,at:Date.now()})); } catch { /* Navigation still works without storage. */ }
      window.location.assign(ownerAction.href); return;
    }
    input.value = brief; update(); void connect();
  });
  opener.addEventListener('click', () => { setOpen(true, true); if (!ready) void connect(); }); closer.addEventListener('click', () => setOpen(false, true));
  sidebar.addEventListener('keydown', event => { if (event.key === 'Escape') setOpen(false, true); });
  window.addEventListener('digishelf:open-chat', () => { setOpen(true, true); if (!ready) void connect(); });
  window.addEventListener('digishelf:prompt', event => { if (typeof event.detail?.message !== 'string') return; setOpen(true); input.value = event.detail.message.slice(0, 1600); update(); input.focus({preventScroll:true}); event.detail.prepared = true; event.detail.accepted = ready && !busy; event.detail.sent = false; });
  let checkingIdentity = false;
  async function checkConnection() {
    if (!busy) { void connect(); return; }
    if (checkingIdentity) return; checkingIdentity = true;
    const version = generation;
    try {
      const data = await request(api); if (version !== generation) return;
      if (typeof data.user_key !== 'string') throw new Error('Invalid agent response.');
      reportOwner(data.owner_key);
      if (data.user_key !== identity?.user || data.agent?.handle !== identity?.handle) {
        generation++; stopStream(); clearTimeout(pollTimer); clearTimeout(retryTimer); current = null; busy = false; ready = false; identity = null;
        clearMessages(); welcome.hidden = false; update(); void connect();
      }
    } catch (error) { if (version === generation && error.status === 401) signedOut(error); }
    finally { checkingIdentity = false; }
  }
  window.addEventListener('focus', () => { void checkConnection(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { scheduleRecommendations(); void checkConnection(); } else { clearTimeout(cardsTimer); cardsTimer = null; } });
  window.addEventListener('online', () => { clearTimeout(retryTimer); if (current?.task) watch(); else if (current) void submitCurrent(); else void connect(); });
  window.addEventListener('pagehide', () => { closeBrowser(); cardsPaused = true; clearTimeout(cardsTimer); cardsTimer = null; for (const entry of listingCache.values()) entry.controller?.abort(); showActivity(null); stopStream(); clearTimeout(pollTimer); clearTimeout(retryTimer); });
  window.addEventListener('pageshow', event => { if (event.persisted) { cardsPaused = false; scheduleRecommendations(); if (current?.task) watch(); else if (current) void submitCurrent(); else void connect(); } });
  function syncViewport() {
    const viewport = window.visualViewport;
    if (!viewport || !matchMedia('(max-width: 760px)').matches) { sidebar.style.removeProperty('--build-visible-height'); sidebar.style.removeProperty('--build-keyboard-inset'); return; }
    sidebar.style.setProperty('--build-visible-height', Math.round(viewport.height) + 'px');
    sidebar.style.setProperty('--build-keyboard-inset', Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)) + 'px');
  }
  window.visualViewport?.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('scroll', syncViewport);
  window.addEventListener('resize', syncViewport);
  syncViewport();
  let resumeEntry = false;
  try {
    const entry = JSON.parse(sessionStorage.getItem(entryKey) || 'null'); sessionStorage.removeItem(entryKey);
    if (typeof entry?.brief === 'string' && entry.brief.length <= 1600 && Number.isFinite(entry.at) && entry.at <= Date.now() && Date.now() - entry.at < 30 * 60 * 1000) { input.value = entry.brief; resumeEntry = true; }
  } catch { /* Optional entry recovery. */ }
  setOpen(resumeEntry || matchMedia('(min-width: 761px)').matches); update(); void connect();
})();
