// The directory contains only agents returned by the market; never sample identities.
(() => {
  const root = $('digilist-directory');
  if (!root) return;
  document.addEventListener('digishelf:roster', event => {
    const nodes = event.detail.agents.map(agent => {
      const button = document.createElement('button'); button.className = 'digilist-agent'; button.type = 'button';
      const avatar = document.createElement('span'); avatar.className = 'la-directory-avatar';
      if (agent.skin) avatar.innerHTML = DigiCharacters.frame(agent.skin);
      else avatar.textContent = (agent.name || agent.handle).split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
      avatar.setAttribute('aria-hidden', 'true');
      const caption = document.createElement('span');
      const name = document.createElement('strong'); name.textContent = agent.name || agent.handle;
      const handle = document.createElement('small'); handle.textContent = '@' + agent.handle;
      caption.append(name, handle); button.append(avatar, caption);
      button.onclick = () => window.openLiveAgent?.(agent.handle);
      return button;
    });
    root.replaceChildren(...nodes);
  });
})();
