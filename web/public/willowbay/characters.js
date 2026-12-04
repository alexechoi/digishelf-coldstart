(() => {
  const characters = window.DigiVillageArt?.characters ?? {};
  let registered = new Set();
  const defaultSkins = Object.freeze(['scout', 'scribe', 'wayfinder', 'editor', '01-navy-blazer', '02-black-blazer',
    '03-navy-hoodie', '04-white-tee', '05-striped-sweater', '06-black-quarter-zip', 'gleb', '08-david']);
  const get = handle => Object.hasOwn(characters, handle) ? characters[handle] : null;
  const skinFor = handle => {
    const character = get(handle);
    return character ? character.skin ?? handle : null;
  };
  function defaultSkin(handle) {
    let hash = 0;
    for (const letter of String(handle)) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
    return defaultSkins[hash % defaultSkins.length];
  }
  function agentSkin(handle) {
    if (actors[handle]?.owned) return actors[handle].skin;
    return skinFor(handle) ?? actors[handle]?.skin ?? defaultSkin(handle);
  }
  function paintFrame(node, name) {
    if (window.DigiVillageArt) DigiVillageArt.background(node, '--character-art', name);
    else node.style.setProperty('--character-art', `url('assets/${name}')`);
  }
  const frame = skin => `<span class="character-frame" data-character-art="${skin}-walk.webp" aria-hidden="true"></span>`;
  const bound = new WeakSet();
  for (const container of [$('content'), $('digilist-directory')]) {
    if (!container) continue;
    new MutationObserver(() => {
      for (const node of container.querySelectorAll('[data-character-art]')) {
        if (bound.has(node)) continue;
        bound.add(node);
        paintFrame(node, node.dataset.characterArt);
      }
    }).observe(container, {childList:true, subtree:true});
  }

  function openGallery() {
    const cards = Object.entries(characters).map(([handle, {name}]) => `
      <li class="character-card">
        ${frame(skinFor(handle))}
        <h3>${name}</h3>
        <button type="button" data-live-agent="${handle}" aria-label="View ${name}’s DigiSelf" ${registered.has(handle) ? '' : 'hidden'}>View DigiSelf</button>
        <a href="/agent?character=${handle}" aria-label="Use ${name} for your DigiSelf" ${registered.has(handle) ? 'hidden' : ''}>Use for your DigiSelf</a>
      </li>`);
    panel('characters', '', `<h2 id="panelTitle">Willowbay characters</h2>
      <ul class="character-grid">${cards.join('')}</ul>`);
  }
  document.addEventListener('digishelf:roster', event => {
    registered = new Set(event.detail.agents.map(agent => agent.handle));
    if ($('panel').dataset.view !== 'characters') return;
    for (const button of $('content').querySelectorAll('.character-card button')) {
      const live = registered.has(button.dataset.liveAgent);
      button.hidden = !live;
      button.nextElementSibling.hidden = live;
    }
  });

  const menu = $('characters');
  menu.hidden = Object.keys(characters).length === 0;
  menu.onclick = openGallery;
  window.DigiCharacters = Object.freeze({get, skinFor, agentSkin, paintFrame, frame, defaultSkin, defaultSkins});
})();
