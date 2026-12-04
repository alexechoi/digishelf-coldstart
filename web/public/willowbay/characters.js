(() => {
  const characters = window.DigiVillageArt?.characters ?? {};
  const defaults = new Map(Object.values(characters).filter(character => character.skin).map(character => [character.skin, character.name]));
  const defaultSkins = Object.freeze(['scout', 'scribe', 'wayfinder', 'editor', '01-navy-blazer', '02-black-blazer',
    '03-navy-hoodie', '04-white-tee', '05-striped-sweater', '06-black-quarter-zip', 'gleb', '08-david']);
  const get = handle => Object.hasOwn(characters, handle) ? characters[handle] : null;
  const skinFor = handle => {
    const character = get(handle);
    return character ? character.skin ?? handle : null;
  };
  const frame = skin => `<span class="character-frame" data-character-art="${skin}-walk.webp" aria-hidden="true"></span>`;
  const bound = new WeakSet();
  for (const container of [$('content'), $('digilist-directory')]) {
    if (!container) continue;
    new MutationObserver(() => {
      for (const node of container.querySelectorAll('[data-character-art]')) {
        if (bound.has(node)) continue;
        bound.add(node);
        const name = node.dataset.characterArt;
        if (window.DigiVillageArt) DigiVillageArt.background(node, '--character-art', name);
        else node.style.setProperty('--character-art', `url('assets/${name}')`);
      }
    }).observe(container, {childList:true, subtree:true});
  }

  const menu = $('characters');
  menu.hidden = Object.keys(characters).length === 0;
  menu.onclick = () => {
    const cards = Object.entries(characters).map(([handle, {name}]) => `
      <li class="character-card">
        ${frame(skinFor(handle))}
        <h3>${name}</h3>
        <a href="/agent?character=${handle}">Use for your DigiSelf</a>
      </li>`);
    panel('characters', '', `<h2 id="panelTitle">Willowbay characters</h2>
      <ul class="character-grid">${cards.join('')}</ul>`);
  };
  window.DigiCharacters = Object.freeze({get, skinFor, frame, defaultSkins, defaultName:skin => defaults.get(skin)});
})();
