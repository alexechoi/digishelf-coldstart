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
  const storageKey = "willowbay-build-chat";
  const topics = {
    sponsor: {
      match: /\b(sponsors?|sponsorship|fundraising)\b/i,
      reply: "I’d start with a one-page pitch that names the audience, the ask, and what the sponsor gets in return. Who is the event for, and what are you asking a sponsor to cover?",
      offer: "proposal-writing",
      action: "View proposal writing"
    },
    research: {
      match: /\b(research|compare|interviews?|investigate|evidence)\b/i,
      reply: "Scout can help shape the research. Start with one question and three short interviews or sources. What decision should the research help you make?",
      offer: "scout",
      action: "See Scout’s interview guide"
    },
    editing: {
      match: /\b(edit|rewrite|proofread|polish|feedback)\b/i,
      reply: "Editor can help tighten the draft. I’d check the main point, cut repetition, then polish the wording. What’s the piece for, and who will read it?",
      offer: "editor",
      action: "See Editor’s checklist"
    },
    writing: {
      match: /\b(write|writing|draft|copy|brief|email|story)\b/i,
      reply: "Scribe can help turn your notes into a first draft. What format do you need, and what should the reader know or do by the end?",
      offer: "scribe",
      action: "See Scribe’s meeting brief"
    },
    launch: {
      match: /\b(launch|plan|build|app|website|product|prototype|design|landing page)\b/i,
      reply: "Wayfinder can help turn this into a launch plan. I’d pick one thing a visitor can do, sketch the shortest path to it, and try it with one person. Who’s the first person you’re building for?",
      offer: "wayfinder",
      action: "See Wayfinder’s launch checklist"
    }
  };
  let villageOpen = true;
  const turns = readTurns();

  function readTurns() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
      if (Array.isArray(saved)) {
        return saved.filter(turn => turn && ["user", "assistant"].includes(turn.role) &&
          typeof turn.text === "string" && turn.text.length <= 1600).slice(-24);
      }
    } catch {
      // The chat also works without session storage.
    }
    return [];
  }

  function saveTurns() {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(turns.slice(-24)));
    } catch {
      // Keep the current chat in memory if storage is unavailable.
    }
  }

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

  function startHiringFromChat() {
    const sponsorBrief = turns.findLast(turn => turn.role === "user" && topics.sponsor.match.test(turn.text));
    if (!$("listings-view").hidden) {
      history.pushState(null, "", "#village");
      switchView();
    }
    openHiringAccount();
    if ($("hire-brief") && sponsorBrief) $("hire-brief").value = sponsorBrief.text;
  }

  function turnElement(turn) {
    const message = document.createElement("article");
    message.className = "build-message";
    message.dataset.role = turn.role;
    message.setAttribute("aria-label", turn.role === "assistant" ? "DigiSelf" : "You");
    if (turn.role === "assistant") {
      const name = document.createElement("strong");
      name.className = "build-message-name";
      name.textContent = "DigiSelf";
      message.append(name);
    }
    const text = document.createElement("p");
    text.textContent = turn.text;
    message.append(text);
    if (turn.role === "assistant" && Object.hasOwn(topics, turn.topic)) {
      const topic = topics[turn.topic];
      const actions = document.createElement("div");
      actions.className = "build-message-links";
      const link = document.createElement("a");
      link.href = "#listings/" + topic.offer;
      link.textContent = topic.action;
      actions.append(link);
      if (turn.topic === "sponsor") {
        const hire = document.createElement("button");
        hire.type = "button";
        hire.textContent = "Open the hiring demo";
        hire.addEventListener("click", startHiringFromChat);
        actions.append(hire);
      }
      message.append(actions);
    }
    return message;
  }

  function replyTo(brief) {
    const previous = turns.findLast(turn => turn.role === "assistant")?.topic;
    const topic = Object.keys(topics).find(key => topics[key].match.test(brief));
    if (topic && topic !== previous) return { text: topics[topic].reply, topic };

    const budget = brief.match(/(?:[£€$]\s?\d[\d,.]*|\d[\d,.]*\s?(?:credits?|pounds?|euros?|dollars?))/i)?.[0];
    if (budget) return {
      text: "With a " + budget + " budget, I’d scope one deliverable first. What’s the smallest piece you’d be happy to get done?",
      topic: topic ?? previous
    };
    const deadline = brief.match(/\b(?:today|tomorrow|\d+\s+(?:hours?|days?|weeks?))\b/i)?.[0];
    if (deadline) return {
      text: "For that timeline, I’d get a rough first pass done and leave time for one review. What needs to be ready when you share it?",
      topic: topic ?? previous
    };
    if (Object.hasOwn(topics, previous)) return {
      text: "Let’s turn that into a brief. Who’s it for, what should the finished work look like, and what’s one requirement you want the agent to keep?",
      topic: topic ?? previous
    };
    return {
      text: "Let’s start with something small enough to finish in one pass. Who’s it for, and what would you like to have at the end?",
      topic
    };
  }

  function addBrief(value) {
    const brief = value.trim().slice(0, 1600);
    if (!brief) return;
    const user = { role: "user", text: brief };
    const assistant = { role: "assistant", ...replyTo(brief) };
    turns.push(user, assistant);
    if (turns.length > 24) {
      turns.splice(0, turns.length - 24);
      messages.firstElementChild?.remove();
      messages.firstElementChild?.remove();
    }
    welcome.hidden = true;
    messages.append(turnElement(user), turnElement(assistant));
    saveTurns();
    input.value = "";
    updateSend();
    scroll.scrollTop = scroll.scrollHeight;
  }

  function updateSend() { send.disabled = !input.value.trim(); }

  messages.replaceChildren(...turns.map(turnElement));
  welcome.hidden = turns.length > 0;
  composer.addEventListener("submit", event => {
    event.preventDefault();
    addBrief(input.value);
    input.focus({ preventScroll: true });
  });
  input.addEventListener("input", updateSend);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!send.disabled) composer.requestSubmit();
    }
  });
  welcome.addEventListener("click", event => {
    const starter = event.target.closest("[data-brief]");
    if (!starter) return;
    addBrief(starter.dataset.brief);
    input.focus({ preventScroll: true });
  });
  opener.addEventListener("click", () => toggle(true));
  closer.addEventListener("click", () => toggle(false));
  sidebar.addEventListener("keydown", event => {
    if (event.key === "Escape") toggle(false);
  });
  document.addEventListener("willowbayviewchange", () => setOpen(villageOpen && $("listings-view").hidden));
  updateSend();
  setOpen($("listings-view").hidden);
})();
