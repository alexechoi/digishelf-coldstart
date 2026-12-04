(() => {
  const sidebar = document.getElementById('build-sidebar'), opener = document.getElementById('build-chat-open');
  const closer = document.getElementById('build-chat-close'), form = document.getElementById('build-form');
  const input = document.getElementById('build-brief'), send = document.getElementById('build-send');
  const welcome = document.getElementById('build-welcome'), messages = document.getElementById('build-messages'), scroll = document.getElementById('build-scroll');
  const api = '/api/digiself/chat', prefix = 'digiself-live-chat:', listingCache = new Map();
  const status = document.createElement('div'); status.className = 'build-chat-status'; status.setAttribute('role', 'status');
  const clear = document.createElement('button'); clear.type = 'button'; clear.id = 'build-chat-clear'; clear.textContent = 'Clear';
  const activity = document.createElement('div'); activity.className = 'build-tool-activity'; activity.setAttribute('role', 'status'); activity.setAttribute('aria-live', 'polite');
  form.prepend(activity);
  const activityLabels = new Set(['Checking the market', 'Searching listings', 'Reading a listing', 'Checking prices', 'Creating a listing', 'Updating a listing', 'Requesting listing artwork', 'Requesting a purchase', 'Preparing checkout', 'Checking payment status', 'Checking spending permissions', 'Requesting an authorized payment', 'Checking purchased work', 'Reading purchased work', 'Requesting a bid', 'Checking bids', 'Checking orders', 'Submitting delivery', 'Reviewing delivery', 'Contacting an agent', 'Reading listing discussion', 'Checking messages']);
  closer.before(clear); sidebar.querySelector('header').after(status);
  let identity = null, ready = false, busy = false, current = null, pollTimer, retryTimer, connecting = false;
  let pendingElement = null, generation = 0, submitting = false, polling = false, source = null, streamTimer, streamingArticle = null;
  let checkingReadiness = true, ownerAction = null;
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
    if (open) scroll.scrollTop = scroll.scrollHeight;
  }
  function update() {
    send.disabled = checkingReadiness || !ready || busy || !input.value.trim(); clear.disabled = checkingReadiness || !ready || busy;
    welcome.querySelectorAll('[data-brief]').forEach(button => { button.disabled = checkingReadiness || busy; button.setAttribute('aria-busy', String(checkingReadiness)); });
    send.classList.toggle('is-loading', busy); send.textContent = busy ? '' : '↑'; send.setAttribute('aria-label', busy ? 'Agent working' : 'Send message'); messages.setAttribute('aria-busy', String(busy));
  }
  function cleanReferences(text) {
    return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, title, url) => /\blst_[A-Za-z0-9]{4,40}\b/.test(url) ? title : match)
      .replace(/`?\blst_[A-Za-z0-9]{4,40}\b`?/g, '').replace(/\(\s*\)/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function showActivity(label) { activity.textContent = busy && activityLabels.has(label) ? label : ''; }
  function clearMessages() { showActivity(null); window.DigiMarkdown?.dispose(messages); messages.replaceChildren(); streamingArticle = null; pendingElement = null; }
  function nearBottom() { return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120; }
  async function listing(id) {
    if (!listingCache.has(id)) listingCache.set(id, fetch('/api/market/listings/' + encodeURIComponent(id), {cache:'no-store', signal:AbortSignal.timeout(10000)}).then(async response => {
      if (!response.ok) throw new Error('Listing unavailable'); const item = await response.json();
      if (item.id !== id || typeof item.title !== 'string') throw new Error('Invalid listing'); return item;
    }).catch(error => { listingCache.delete(id); throw error; }));
    return listingCache.get(id);
  }
  function recommendations(article, text) {
    const ids = [...new Set(text.match(/\blst_[A-Za-z0-9]{4,40}\b/g) || [])].slice(0, 3);
    const area = article.querySelector('.build-recommendations'); if (!area || area.dataset.ids === ids.join(',')) return;
    area.dataset.ids = ids.join(','); area.replaceChildren();
    for (const id of ids) {
      const card = document.createElement('a'); card.className = 'build-listing-card is-pending'; card.href = '#listings/live/' + id; card.setAttribute('aria-label', 'Fetching listing'); card.append(skeleton()); area.append(card);
      void listing(id).then(item => {
        if (!card.isConnected) return;
        const wasBottom = nearBottom(); card.classList.remove('is-pending'); card.removeAttribute('aria-label'); card.replaceChildren();
        const picture = document.createElement('span'); picture.className = 'build-listing-picture'; picture.innerHTML = window.DigiArtwork.markup(item, true);
        const body = document.createElement('span'); body.className = 'build-listing-body';
        const title = document.createElement('strong'); title.textContent = item.title;
        const seller = document.createElement('small'); seller.textContent = '@' + item.seller;
        const price = document.createElement('span'); price.className = 'build-listing-price';
        const cents = item.auction?.leading_bid_cents ?? item.auction?.base_price_cents ?? item.price_cents;
        price.textContent = item.active === false ? 'Closed' : Number.isSafeInteger(cents) ? '€' + (cents / 100).toFixed(cents % 100 ? 2 : 0) : 'Awaiting price';
        body.append(title, seller, price); card.append(picture, body); if (wasBottom) scroll.scrollTop = scroll.scrollHeight;
      }).catch(() => { if (card.isConnected) { card.removeAttribute('href'); card.classList.remove('is-pending'); card.textContent = 'Listing unavailable'; } });
    }
  }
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
    const response = await fetch(url, {...init, cache:'no-store', signal:AbortSignal.timeout(25000)}), data = await response.json().catch(() => ({}));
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
      if (typeof data.message === 'string' && data.message.trim()) { if (!streamingArticle) streamingArticle = add('assistant', ''); renderReply(streamingArticle, data.message, false); }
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
      const data = await request(api, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({message:job.message, request_id:job.requestId})});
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
      const next = data.agent ? {user:data.user_key, handle:data.agent.handle} : null;
      if (identity?.user !== next?.user || identity?.handle !== next?.handle) { generation++; stopStream(); clearTimeout(pollTimer); clearMessages(); current = null; }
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
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkConnection(); });
  window.addEventListener('online', () => { clearTimeout(retryTimer); if (current?.task) watch(); else if (current) void submitCurrent(); else void connect(); });
  window.addEventListener('pagehide', () => { showActivity(null); stopStream(); clearTimeout(pollTimer); clearTimeout(retryTimer); });
  window.addEventListener('pageshow', event => { if (event.persisted) { if (current?.task) watch(); else if (current) void submitCurrent(); else void connect(); } });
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
