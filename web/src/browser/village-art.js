/* global __VILLAGE_ART__ */
import characters from '../../public/willowbay/characters.json';

// Only build-time public filenames/URLs exist here; no market/owner data or runtime proxy.
(() => {
  const assets = __VILLAGE_ART__.assets, failed = new Set(), watched = new Map();
  const local = name => 'assets/' + name;
  const url = name => Object.hasOwn(assets, name) && assets[name] && !failed.has(assets[name]) ? assets[name] : local(name);
  function background(node, property, name) {
    const value = url(name);
    const apply = candidate => node.style.setProperty(property, 'url("' + candidate + '")');
    if (value === local(name)) { apply(value); return; }
    let state = watched.get(value);
    if (state?.ready) { apply(value); return; }
    // One preload owns the network attempt. Do not also start a CSS fetch: a
    // fast uncached 404 can otherwise produce two cross-origin requests.
    node.style.setProperty(property, 'none');
    const callbacks = {ready:() => apply(value), fallback:() => apply(local(name))};
    if (state) { state.callbacks.add(callbacks); return; }
    state = {ready:false,callbacks:new Set([callbacks])}; watched.set(value,state);
    const image = new Image();
    if (name === 'christmas-market.webp') image.fetchPriority = 'high';
    let failedOnce = false;
    const fail = () => {
      if (failedOnce || state.ready) return;
      failedOnce = true; clearTimeout(timer); failed.add(value);
      for (const item of state.callbacks) item.fallback();
      state.callbacks.clear(); watched.delete(value); image.removeAttribute('src');
    };
    const timer = setTimeout(fail, 8000);
    image.onload = () => {
      if (failedOnce) return;
      clearTimeout(timer); state.ready = true;
      for (const item of state.callbacks) item.ready();
      state.callbacks.clear();
    };
    image.onerror = fail;
    image.src = value;
  }
  function bindImage(image, name) {
    const fallback = () => {
      clearTimeout(timer);
      if (image.getAttribute('src') === local(name)) return;
      failed.add(assets[name]); image.src = local(name);
    };
    const timer = url(name) === local(name) ? null : setTimeout(fallback, 8000);
    image.addEventListener('error', fallback);
    image.addEventListener('load', () => clearTimeout(timer));
    image.src = url(name);
  }
  window.DigiVillageArt = Object.freeze({url,background,bindImage,characters:Object.freeze(characters)});
  // Runs before styles and actor creation, so the local map is never downloaded
  // just to be replaced by its immutable URL on a normal configured deployment.
  background(document.documentElement,'--village-map-art','christmas-market.webp');
  background(document.documentElement,'--player-idle-art','you-sprite.webp');
})();
