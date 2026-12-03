(() => {
  const sidebar = document.getElementById('build-sidebar');
  const opener = document.getElementById('build-chat-open');
  const closer = document.getElementById('build-chat-close');
  const form = document.getElementById('build-form');
  const input = document.getElementById('build-brief');
  const send = document.getElementById('build-send');
  const welcome = document.getElementById('build-welcome');
  const messages = document.getElementById('build-messages');
  const scroll = document.getElementById('build-scroll');
  const api = '/api/digiself/chat';
  const prefix = 'digiself-live-chat:';
  const status = document.createElement('div'); status.className = 'build-chat-status'; status.setAttribute('role', 'status');
  const clear = document.createElement('button'); clear.type = 'button'; clear.id = 'build-chat-clear'; clear.textContent = 'Clear';
  closer.before(clear); sidebar.querySelector('header').after(status);
  let identity = null, ready = false, busy = false, current = null, pollTimer, retryTimer, connecting = false, opened = matchMedia('(min-width: 761px)').matches;
  let pendingElement = null, generation = 0, submitting = false, polling = false;
  const skeleton = () => {
    const el = document.createElement('div'); el.className = 'build-loading-skeleton'; el.setAttribute('aria-label', 'Agent working'); el.setAttribute('role', 'status');
    for (let i = 0; i < 4; i++) el.append(document.createElement('span'));
    return el;
  };
  function showStatus(text = '', href, label) {
    status.replaceChildren(document.createTextNode(text));
    if (href) { const a = document.createElement('a'); a.href = href; a.textContent = label; status.append(' ', a); }
    status.hidden = !text && !href;
  }
  function setOpen(open, focus = false) {
    opened = open; sidebar.hidden = !open; opener.hidden = open; opener.setAttribute('aria-expanded', String(open));
    document.body.dataset.buildChatOpen = String(open);
    if (focus) (open ? input : opener).focus({ preventScroll: true });
    if (open) scroll.scrollTop = scroll.scrollHeight;
  }
  function update() {
    send.disabled = !ready || busy || !input.value.trim(); clear.disabled = !ready || busy;
    send.classList.toggle('is-loading', busy); send.textContent = busy ? '' : '↑';
    send.setAttribute('aria-label', busy ? 'Agent working' : 'Send message');
    messages.setAttribute('aria-busy', String(busy));
  }
  function add(role, text) {
    const article = document.createElement('article'); article.className = 'build-message'; article.dataset.role = role;
    if (role === 'assistant') { const name = document.createElement('strong'); name.className = 'build-message-name'; name.textContent = '@' + (identity?.handle || 'DigiSelf'); article.append(name); }
    const p = document.createElement('p'); p.textContent = text; article.append(p);
    // Real IDs become safe in-app links; replies and purchased work never become executable HTML.
    if (role === 'assistant') {
      const ids = [...new Set(text.match(/\blst_[A-Za-z0-9]+\b/g) || [])].slice(0, 4);
      if (ids.length) { const links = document.createElement('div'); links.className = 'build-message-links';
        for (const id of ids) { const a = document.createElement('a'); a.textContent = 'View listing ↗'; a.href = '#listings/live/' + id; links.append(a); } article.append(links); }
      for (const match of text.matchAll(/https:\/\/[^\s<>"')]+/g)) {
        try { const u = new URL(match[0]); if (!/(^|\.)creem\.io$/.test(u.hostname)) continue;
          const a = document.createElement('a'); a.textContent = 'Review payment ↗'; a.href = u.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; article.append(a);
        } catch { /* Invalid links stay plain text. */ }
      }
    }
    messages.append(article); welcome.hidden = true; scroll.scrollTop = scroll.scrollHeight; return article;
  }
  function pending() { pendingElement?.remove(); pendingElement = skeleton(); messages.append(pendingElement); welcome.hidden = true; scroll.scrollTop = scroll.scrollHeight; }
  function key() { return identity ? prefix + identity.user + ':' + identity.handle : null; }
  function save() { try { const k = key(); if (k) current ? sessionStorage.setItem(k, JSON.stringify(current)) : sessionStorage.removeItem(k); } catch { /* Optional local recovery. */ } }
  async function request(url, init) {
    const response = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(25000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { const e = new Error(data.error || 'Connection interrupted.'); e.status = response.status; e.signIn = data.sign_in_url; throw e; }
    return data;
  }
  function signedOut(error) {
    generation++; clearTimeout(pollTimer); current = null; identity = null; ready = false; busy = false;
    messages.replaceChildren(); pendingElement = null; welcome.hidden = false;
    try { Object.keys(sessionStorage).filter(k => k.startsWith(prefix)).forEach(k => sessionStorage.removeItem(k)); } catch { /* Optional. */ }
    showStatus('Sign in to use your agent.', error?.signIn || '/login?next=%2Fwillowbay%2Findex.html', 'Sign in'); update();
  }
  async function poll() {
    if (!current?.task || !identity || polling) return;
    polling = true;
    const job = current, version = generation;
    try {
      const data = await request(api + '?task=' + encodeURIComponent(job.task));
      if (version !== generation || current !== job) return;
      if (data.status === 'working') { pollTimer = setTimeout(poll, 2500); return; }
      pendingElement?.remove(); pendingElement = null;
      if (data.status === 'completed') { add('assistant', data.message); showStatus(''); document.dispatchEvent(new Event('digishelf:market-refresh')); }
      else { add('status', data.error || 'Task stopped.'); showStatus('Check the result before retrying.'); }
      current = null; busy = false; save(); update();
    } catch (e) {
      if (version !== generation || current !== job) return;
      if (e.status === 401) return signedOut(e);
      if (e.status === 404 || e.status === 409) {
        pendingElement?.remove(); pendingElement = null;
        current.paused = true; showStatus(e.message);
        const check = document.createElement('button'); check.type = 'button'; check.textContent = 'Check again';
        const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = 'Dismiss task';
        check.onclick = () => { if (!current) return; current.paused = false; pending(); showStatus(''); void poll(); };
        dismiss.onclick = () => { current = null; busy = false; save(); showStatus(''); update(); void connect(); };
        status.append(' ', check, ' ', dismiss); update(); return;
      }
      // Keep the durable task and never re-submit a transaction after a lost response.
      showStatus('Reconnecting'); pollTimer = setTimeout(poll, 5000);
    } finally { polling = false; }
  }
  async function submitCurrent() {
    if (!current || current.task || submitting) return;
    submitting = true;
    const job = current, version = generation;
    try {
      const data = await request(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: job.message, request_id: job.requestId }) });
      if (version !== generation || job !== current) return;
      if (typeof data.task_id !== 'string') throw new Error('Missing task receipt.');
      job.task = data.task_id; save(); showStatus(''); pollTimer = setTimeout(poll, 1200);
    } catch (e) {
      if (version !== generation || current !== job) return;
      if (e.status === 401) return signedOut(e);
      if (!e.status || e.status >= 500 || e.status === 429) {
        showStatus('Reconnecting'); retryTimer = setTimeout(submitCurrent, e.status === 429 ? 5200 : 5000); return;
      }
      pendingElement?.remove(); pendingElement = null; busy = false; showStatus(e.message); current = null; save(); update();
    } finally { submitting = false; }
  }
  async function sendMessage(text) {
    const message = text.trim(); if (!ready || busy || !message || message.length > 1600) return false;
    busy = true; add('user', message); input.value = '';
    current = { requestId: crypto.randomUUID(), message, started: Date.now() }; save(); pending(); update();
    void submitCurrent(); return true;
  }
  async function connect() {
    if (connecting || busy) return; connecting = true;
    const version = generation; status.replaceChildren(skeleton()); status.hidden = false;
    try {
      const data = await request(api);
      if (version !== generation) return;
      const next = data.agent ? { user: data.user_key, handle: data.agent.handle } : null;
      if (identity?.user !== next?.user || identity?.handle !== next?.handle) { messages.replaceChildren(); current = null; }
      identity = next; ready = Boolean(data.ready);
      try { Object.keys(sessionStorage).filter(k => k.startsWith(prefix) && k !== key()).forEach(k => sessionStorage.removeItem(k)); } catch { /* Optional. */ }
      let saved;
      try { saved = JSON.parse(sessionStorage.getItem(key()) || 'null'); } catch { /* Optional. */ }
      messages.replaceChildren();
      (data.turns || []).forEach(t => { if (['user', 'assistant'].includes(t.role) && typeof t.text === 'string') add(t.role, t.text); });
      welcome.hidden = messages.children.length > 0;
      if (!data.agent) showStatus('Create your DigiSelf.', '/agent', 'Set up');
      else if (!ready) showStatus('@' + data.agent.handle + ' · ' + data.agent.status, '/agent', 'View agent');
      else showStatus(data.warning || '');
      if (ready && saved && typeof saved.message === 'string' && typeof saved.requestId === 'string' && Date.now() - saved.started < 86400000) {
        current = saved; busy = true;
        if (!(data.turns || []).some(t => t.role === 'user' && t.text === saved.message)) add('user', saved.message);
        pending(); saved.task ? void poll() : void submitCurrent();
      }
    } catch (e) {
      if (version !== generation) return;
      if (e.status === 401) signedOut(e);
      else { ready = false; showStatus('Connection unavailable.', '/agent', 'Your agent'); retryTimer = setTimeout(connect, 10000); }
    } finally { connecting = false; update(); }
  }
  clear.addEventListener('click', async () => {
    if (!ready || busy) return; busy = true; update(); status.replaceChildren(skeleton()); status.hidden = false;
    try { await request(api, { method: 'DELETE' }); generation++; messages.replaceChildren(); welcome.hidden = false; current = null; save(); showStatus(''); }
    catch (e) { showStatus(e.message); } finally { busy = false; update(); }
  });
  form.addEventListener('submit', e => { e.preventDefault(); void sendMessage(input.value); });
  input.addEventListener('input', update);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!send.disabled) form.requestSubmit(); } });
  welcome.addEventListener('click', e => { const b = e.target.closest('[data-brief]'); if (b) void sendMessage(b.dataset.brief); });
  opener.addEventListener('click', () => { setOpen(true, true); if (!ready) void connect(); });
  closer.addEventListener('click', () => setOpen(false, true));
  sidebar.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false, true); });
  window.addEventListener('digishelf:open-chat', () => { setOpen(true, true); if (!ready) void connect(); });
  window.addEventListener('digishelf:prompt', e => {
    if (typeof e.detail?.message !== 'string') return;
    setOpen(true); input.value = e.detail.message.slice(0, 1600); update(); input.focus({ preventScroll: true });
    // Caller can distinguish a prepared request from an executed bid.
    e.detail.prepared = true; e.detail.accepted = ready && !busy; e.detail.sent = false;
  });
  window.addEventListener('focus', () => { if (!busy) void connect(); });
  window.addEventListener('online', () => { clearTimeout(retryTimer); current?.task ? void poll() : current ? void submitCurrent() : void connect(); });
  setOpen(opened); update(); void connect();
})();
