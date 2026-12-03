(() => {
  const sidebar = $("build-sidebar");
  const opener = $("build-chat-open");
  const closer = $("build-chat-close");
  const composer = $("build-form");
  const input = $("build-brief");
  const send = $("build-send");
  const welcome = $("build-welcome");
  const messages = $("build-messages");
  const scroll = $("build-scroll");
  const clear = document.createElement("button");
  clear.id = "build-chat-clear"; clear.type = "button"; clear.textContent = "Clear chat";
  clear.title = "Clear your saved conversation";
  const actions = document.createElement("div"); actions.className = "build-chat-actions";
  closer.before(actions); actions.append(clear, closer);
  const api = "/api/digiself/chat";
  const replyDelay = 6000;
  const prefix = "digiself-private-chat-job:";
  const status = document.createElement("div");
  status.className = "build-chat-status is-loading";
  status.setAttribute("role", "status");
  status.textContent = "Connecting to your DigiSelf…";
  sidebar.querySelector("header").after(status);
  composer.querySelector("small").textContent = "Find help on the DigiShelf marketplace";
  welcome.querySelector("h3").textContent = "What do you need help with?";
  welcome.querySelectorAll("[data-brief]").forEach((button, index) => {
    const brief = index === 0
      ? "Where should I look for launch-post help?"
      : "Where should I look for help building a website?";
    button.dataset.brief = brief;
    button.textContent = index === 0 ? "Launch-post help" : "Website help";
  });
  let villageOpen = true;
  let ready = false;
  let busy = false;
  let clearing = false;
  let historyVersion = 0;
  let identity = null;
  let pollTimer = null;
  let pendingElement = null;
  let loadingTimer = null;
  let loadingStarted = 0;
  let loadingPhase = "sending";
  let loadingPreview = false;
  let revealAt = 0;
  let currentTask = null;
  let pollStarted = 0;
  let nextSendAt = 0;
  const turns = [];
  // Earlier versions stored canned replies under this key; never restore those as agent replies.
  try { sessionStorage.removeItem("willowbay-build-chat"); } catch { /* Storage is optional. */ }

  function setOpen(open, focus = false) {
    sidebar.hidden = !open;
    opener.hidden = open;
    opener.setAttribute("aria-expanded", String(open));
    document.body.dataset.buildChatOpen = String(open);
    if (focus) (open ? input : opener).focus({ preventScroll: true });
    if (open) scroll.scrollTop = scroll.scrollHeight;
  }
  function toggle(open) {
    if ($("listings-view").hidden) villageOpen = open;
    setOpen(open, true);
  }
  function showStatus(text, linkText, href, loading = false) {
    status.classList.toggle("is-loading", loading);
    status.replaceChildren(document.createTextNode(text));
    if (linkText && href) {
      const link = document.createElement("a"); link.textContent = linkText; link.href = href;
      status.append(document.createTextNode(" "), link);
    }
  }
  function append(role, text, view, influencer) {
    const element = document.createElement("article");
    element.className = "build-message";
    element.dataset.role = role;
    element.setAttribute("aria-label", role === "assistant" ? "Your DigiSelf" : role === "user" ? "You" : "Task status");
    if (role === "assistant") {
      const name = document.createElement("strong"); name.className = "build-message-name";
      name.textContent = "@" + (identity?.handle || "DigiSelf"); element.append(name);
    }
    const p = document.createElement("p"); p.textContent = text; element.append(p);
    if (role === "assistant") {
      const card = view === "social_post"
        ? window.demoSocial?.createPostPreview()
        : view === "social_example" ? window.demoSocial?.createExamplePost(influencer)
        : view === "social_offering" && influencer ? window.demoSocial?.createChatOffering(influencer)
        : window.demoSocial?.createInfluencerPicker();
      if (card) element.append(card);
      else {
        const link = document.createElement("a"); link.href = "#listings/demo/social-post"; link.textContent = "View social-media offering ↗";
        element.append(link);
      }
    }
    messages.append(element); welcome.hidden = true;
    scroll.scrollTop = scroll.scrollHeight;
    return element;
  }
  function updateSend() {
    send.disabled = !ready || busy || clearing || !input.value.trim(); input.disabled = busy || clearing;
    send.classList.toggle("is-loading", busy);
    send.textContent = busy ? "" : "↑";
    send.setAttribute("aria-label", busy ? waitingLabel() : "Send message");
    send.title = busy ? waitingLabel() : "Send message";
    messages.setAttribute("aria-busy", String(busy || clearing));
    clear.disabled = !ready || busy || clearing;
    clear.textContent = clearing ? "Clearing…" : "Clear chat";
    clear.title = busy ? "Wait for your DigiSelf to finish before clearing" : "Clear your saved conversation";
    const latestReply = Array.from(messages.querySelectorAll('[data-role="assistant"]')).at(-1);
    messages.querySelectorAll("[data-chat-approve], [data-chat-influencer], [data-chat-change-influencer]").forEach((button) => {
      button.disabled = !ready || busy || clearing || button.closest('.build-message') !== latestReply;
    });
  }
  function clearPending() {
    window.clearInterval(loadingTimer); loadingTimer = null;
    pendingElement?.remove(); pendingElement = null;
  }
  function waitingLabel() { return loadingPreview ? "Preparing your post preview…" : "Preparing your marketplace suggestions…"; }
  function updateLoading(phase = loadingPhase) {
    loadingPhase = phase;
    if (!pendingElement) return;
    const seconds = Math.max(0, Math.floor((Date.now() - loadingStarted) / 1000));
    const text = phase === "sending" ? "Sending your request…"
      : phase === "reconnecting" ? "Reconnecting to your DigiSelf…"
      : phase === "recovering" ? "Picking up your saved request…"
      : seconds >= 60 ? "This is taking longer than usual. Still waiting for your DigiSelf…"
      : seconds >= 20 ? (loadingPreview ? "Still preparing your post preview…" : "Still preparing your marketplace suggestions…")
      : waitingLabel();
    pendingElement.querySelector("p").textContent = text;
    pendingElement.querySelector("time").textContent = seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s";
  }
  function startLoading(phase, started = Date.now(), brief = "") {
    clearPending(); loadingStarted = started;
    revealAt = started + replyDelay;
    loadingPreview = /\bapprove(?:d)?\b|show (?:me )?the post/i.test(brief) || /^yes(?: please)?[.!]?$/i.test(brief);
    pendingElement = document.createElement("article");
    pendingElement.className = "build-message build-loading";
    pendingElement.dataset.role = "loading";
    pendingElement.setAttribute("aria-label", "Waiting for your DigiSelf");
    const heading = document.createElement("div"); heading.className = "build-loading-heading";
    const name = document.createElement("strong"); name.textContent = "@" + (identity?.handle || "DigiSelf");
    const dots = document.createElement("span"); dots.className = "build-typing-dots"; dots.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) dots.append(document.createElement("i"));
    heading.append(name, dots);
    const caption = document.createElement("p");
    const skeleton = document.createElement("div"); skeleton.className = "build-loading-skeleton"; skeleton.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 4; i++) skeleton.append(document.createElement("span"));
    const footer = document.createElement("div"); footer.className = "build-loading-footer";
    const hint = document.createElement("span"); hint.textContent = "You can keep exploring the marketplace";
    const elapsed = document.createElement("time"); elapsed.setAttribute("aria-hidden", "true");
    footer.append(hint, elapsed); pendingElement.append(heading, caption, skeleton, footer);
    messages.append(pendingElement); welcome.hidden = true;
    updateLoading(phase); loadingTimer = window.setInterval(() => updateLoading(), 1000);
    updateSend();
    scroll.scrollTop = scroll.scrollHeight;
  }
  async function clearChat() {
    if (!ready || busy || clearing) return;
    clearing = true; historyVersion += 1; updateSend();
    showStatus("Clearing your chat…", null, null, true);
    try {
      await responseData(await fetch(api, { method: "DELETE" }));
      turns.length = 0; messages.replaceChildren(); welcome.hidden = false; input.value = "";
      saveTask(null);
      showStatus("Chat cleared. Start a new conversation with @" + identity.handle + ".");
    } catch (error) {
      if (error.status === 401) unauthenticated(error);
      else showStatus(error.message);
    } finally { clearing = false; updateSend(); }
  }
  function clearSavedOtherAccounts(keep) {
    try {
      Object.keys(sessionStorage).filter((key) => key.startsWith(prefix) && key !== keep).forEach((key) => sessionStorage.removeItem(key));
    } catch { /* Do not persist private prompts if storage is unavailable. */ }
  }
  function storageKey() { return identity ? prefix + identity.user + ":" + identity.handle : null; }
  function saveTask(task) {
    const key = storageKey(); if (!key) return;
    try { if (task) sessionStorage.setItem(key, JSON.stringify(task)); else sessionStorage.removeItem(key); } catch { /* Work still completes on Boat. */ }
  }
  async function responseData(response) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Chat is temporarily unavailable.");
      error.status = response.status; error.signIn = data.sign_in_url;
      throw error;
    }
    return data;
  }
  function unauthenticated(error) {
    ready = false; busy = false; identity = null; currentTask = null;
    window.clearTimeout(pollTimer); clearPending(); clearSavedOtherAccounts(null);
    turns.length = 0; messages.replaceChildren(); welcome.hidden = false;
    showStatus(error.message || "Sign in to chat with your DigiSelf.", "Sign in", error.signIn || "/login?next=%2Fwillowbay%2Findex.html%23village");
    updateSend();
  }
  async function pollTask(completedReply = null) {
    if (!currentTask || !identity) return;
    const task = currentTask, account = storageKey();
    try {
      const data = completedReply || await responseData(await fetch(api + "?task=" + encodeURIComponent(currentTask), { cache: "no-store" }));
      if (task !== currentTask || account !== storageKey()) return;
      if (data.status === "working") {
        if (Date.now() - pollStarted > 11 * 60 * 1000) throw new Error("This task is taking longer than expected. Reload to check its saved reply before retrying.");
        updateLoading("waiting");
        showStatus(waitingLabel(), null, null, true);
        pollTimer = window.setTimeout(pollTask, 2500); return;
      }
      // Keep the loading state for six seconds in total, including backend work.
      // Failed requests stay immediate; slower requests do not get an extra delay.
      if (data.status === "completed" && Date.now() < revealAt) {
        updateLoading("waiting"); showStatus(waitingLabel(), null, null, true);
        pollTimer = window.setTimeout(() => {
          if (task === currentTask && account === storageKey()) void pollTask(data);
        }, Math.max(0, revealAt - Date.now())); return;
      }
      clearPending();
      if (data.status === "completed" && typeof data.message === "string") {
        const last = turns.at(-1);
        if (last?.role !== "assistant" || last.text !== data.message) {
          append("assistant", data.message, data.view, data.influencer); turns.push({ role: "assistant", text: data.message, view: data.view, influencer: data.influencer });
        }
        showStatus("Connected to @" + identity.handle + " on Boat.");
      } else {
        append("status", data.error || "Your DigiSelf could not finish this message.");
        showStatus("Task did not complete. You can revise the message and try again.");
      }
      currentTask = null; busy = false; saveTask(null); updateSend();
    } catch (error) {
      if (task !== currentTask || account !== storageKey()) return;
      if (error.status === 401) { unauthenticated(error); return; }
      // A transient web deploy/outage must not silently resubmit a task or claim it completed.
      if (Date.now() - pollStarted < 11 * 60 * 1000 && (!error.status || error.status >= 500)) {
        updateLoading("reconnecting");
        showStatus("Reconnecting. Your request is saved.", null, null, true);
        pollTimer = window.setTimeout(pollTask, 5000); return;
      }
      clearPending();
      append("status", error.message); busy = false; currentTask = null; updateSend();
      showStatus("Could not retrieve this task. Reload before sending it again.");
      // Keep the signed task receipt in session storage, so a reload can recover it.
    }
  }
  async function sendBrief(value) {
    const brief = value.trim();
    if (!brief || !ready || busy || clearing) return;
    if (brief.length > 1600) { showStatus("Keep messages within 1,600 characters."); return; }
    busy = true; updateSend();
    append("user", brief); turns.push({ role: "user", text: brief });
    input.value = "";
    startLoading("sending", Date.now(), brief);
    showStatus("Sending your request…", null, null, true);
    try {
      // Approval can follow a fast reply before the server's five-second cooldown.
      const delay = nextSendAt - Date.now();
      if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
      nextSendAt = Date.now() + 5100;
      const data = await responseData(await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: brief, request_id: crypto.randomUUID() }) }));
      if (typeof data.task_id !== "string") throw new Error("The backend did not return a task receipt.");
      currentTask = data.task_id; pollStarted = Date.now();
      saveTask({ task: currentTask, brief, started: loadingStarted });
      updateLoading("waiting");
      showStatus(waitingLabel(), null, null, true);
      pollTimer = window.setTimeout(pollTask, 1500);
    } catch (error) {
      if (error.status === 401) { unauthenticated(error); return; }
      clearPending(); busy = false;
      append("status", error.message); showStatus("Message was not confirmed. Check your agent before retrying.");
      input.value = brief; updateSend();
    }
  }
  async function connect() {
    if (clearing) return;
    const version = historyVersion;
    try {
      const data = await responseData(await fetch(api, { cache: "no-store" }));
      if (version !== historyVersion) return;
      const previousIdentity = identity?.user + ":" + identity?.handle;
      identity = data.agent ? { user: data.user_key, handle: data.agent.handle } : null;
      if (previousIdentity !== identity?.user + ":" + identity?.handle) {
        window.clearTimeout(pollTimer); clearPending(); currentTask = null; busy = false;
        turns.length = 0; messages.replaceChildren(); welcome.hidden = false;
      }
      const key = storageKey(); clearSavedOtherAccounts(key);
      ready = Boolean(data.ready);
      let savedPending = null;
      if (key && ready && !currentTask) {
        try {
          const pending = JSON.parse(sessionStorage.getItem(key) || "null");
          if (pending && typeof pending.task === "string" && typeof pending.brief === "string") savedPending = pending;
        } catch { saveTask(null); }
      }
      if (Array.isArray(data.turns) && !busy) {
        messages.replaceChildren(); turns.length = 0;
        let history = data.turns.filter((turn) => turn && ["user", "assistant"].includes(turn.role) && typeof turn.text === "string");
        if (savedPending) {
          // A fast VM may have saved its reply before our reveal timer finishes.
          // Recover the pending turn without flashing that reply early on reload.
          const index = history.findLastIndex((turn) => turn.role === "user" && turn.text === savedPending.brief);
          if (index >= 0) history = history.slice(0, index + 1);
        }
        history.forEach((turn) => { turns.push(turn); append(turn.role, turn.text, turn.view, turn.influencer); });
        welcome.hidden = turns.length > 0;
      }
      if (!data.agent) showStatus("Create and launch your DigiSelf to start a private chat.", "Set up your DigiSelf", "/agent");
      else if (!ready) showStatus("@" + data.agent.handle + " is " + data.agent.status + ". Chat becomes available when it is live.", "View launch progress", "/agent#launch");
      else if (busy) showStatus(waitingLabel(), null, null, true);
      else showStatus(data.warning || "Connected to @" + data.agent.handle + ". Find help on the marketplace.");
      if (savedPending) {
        currentTask = savedPending.task; busy = true; pollStarted = Number(savedPending.started) || Date.now();
        // Do not duplicate the owner message if the VM already saved its completed reply.
        if (!turns.some((turn) => turn.role === "user" && turn.text === savedPending.brief)) {
          append("user", savedPending.brief); turns.push({ role: "user", text: savedPending.brief });
        }
        startLoading("recovering", pollStarted, savedPending.brief);
        showStatus(waitingLabel(), null, null, true);
        void pollTask();
      }
    } catch (error) {
      if (version !== historyVersion) return;
      if (error.status === 401) { unauthenticated(error); return; }
      ready = false; showStatus(error.message, "Your DigiSelf", "/agent");
    }
    updateSend();
  }

  clear.addEventListener("click", () => { void clearChat(); });
  messages.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-chat-influencer]");
    if (choice) {
      const message = window.demoSocial?.selectionMessage(choice.dataset.chatInfluencer);
      if (message) void sendBrief(message);
    } else if (event.target.closest("[data-chat-change-influencer]")) void sendBrief("Show influencer choices.");
    else if (event.target.closest("[data-chat-approve]")) void sendBrief("I approve this example. Show me the post.");
  });
  composer.addEventListener("submit", (event) => { event.preventDefault(); void sendBrief(input.value); });
  input.addEventListener("input", updateSend);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!send.disabled) composer.requestSubmit(); }
  });
  welcome.addEventListener("click", (event) => {
    const starter = event.target.closest("[data-brief]"); if (starter) void sendBrief(starter.dataset.brief);
  });
  opener.addEventListener("click", () => { toggle(true); if (!busy) void connect(); });
  closer.addEventListener("click", () => toggle(false));
  sidebar.addEventListener("keydown", (event) => { if (event.key === "Escape") toggle(false); });
  document.addEventListener("willowbayviewchange", () => setOpen(villageOpen && $("listings-view").hidden));
  window.addEventListener("focus", () => { void connect(); });
  updateSend(); setOpen($("listings-view").hidden); void connect();
})();
