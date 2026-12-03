// Artwork remains a skeleton until a real image has downloaded and decoded.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const unavailable = new Set(['failed', 'error', 'unavailable']);
  const retries = new WeakMap();
  const delays = [1000, 3000, 8000];
  function markup(item, eager = false) {
    const url = DigiMarketData.imageUrl(item.image_url), title = esc(item.title || 'Listing');
    if (!url && unavailable.has(item.image_status)) return '<span class="listing-artwork is-unavailable" role="img" aria-label="' + title + ' artwork unavailable"><span>Artwork unavailable</span></span>';
    return '<span class="listing-artwork is-pending" data-image-state="pending"><span class="artwork-skeleton" aria-hidden="true"></span>' + (url ? '<img src="' + esc(url) + '" alt="' + title + '" loading="' + (eager ? 'eager' : 'lazy') + '" decoding="async" referrerpolicy="no-referrer">' : '<span class="sr-only">Artwork being generated</span>') + '</span>';
  }
  async function reveal(image) {
    const frame = image.closest('.listing-artwork'); if (!frame) return;
    try { if (typeof image.decode === 'function') await image.decode(); if (!image.naturalWidth) throw new Error('Empty image'); }
    catch { fail(image); return; }
    if (!image.isConnected) return;
    const state = retries.get(image); if (state?.timer) clearTimeout(state.timer);
    retries.delete(image);
    frame.classList.remove('is-pending'); frame.dataset.imageState = 'ready';
    frame.querySelector('.artwork-skeleton')?.remove();
  }
  function fail(image) {
    const frame = image.closest('.listing-artwork'); if (!frame) return;
    const state = retries.get(image) || { attempts: 0, timer: null };
    retries.set(image, state);
    if (state.timer) return;
    if (state.attempts < delays.length) {
      // Retrying the same asset never starts another paid image generation.
      // Keep its dimensions and skeleton while a transient deploy/network error clears.
      const delay = delays[state.attempts++];
      state.timer = setTimeout(() => {
        state.timer = null;
        if (!image.isConnected) return;
        const url = image.getAttribute('src');
        image.removeAttribute('src'); image.setAttribute('src', url);
      }, delay);
      return;
    }
    frame.classList.remove('is-pending'); frame.classList.add('is-unavailable'); frame.dataset.imageState = 'failed';
    frame.replaceChildren(); const note = document.createElement('span'); note.textContent = 'Artwork unavailable'; frame.append(note);
    // Cards are already buttons/links. Opening one makes a fresh image attempt
    // in the detail view, where an explicit retry can be a valid separate control.
    if (frame.closest('button, a')) return;
    const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'artwork-retry'; retry.textContent = 'Retry';
    retry.setAttribute('aria-label', 'Retry listing artwork');
    retry.addEventListener('click', event => {
      event.stopPropagation();
      retries.delete(image);
      const skeleton = document.createElement('span'); skeleton.className = 'artwork-skeleton'; skeleton.setAttribute('aria-hidden', 'true');
      frame.classList.remove('is-unavailable'); frame.classList.add('is-pending'); frame.dataset.imageState = 'pending';
      frame.replaceChildren(skeleton, image);
      const url = image.getAttribute('src'); image.removeAttribute('src'); image.setAttribute('src', url);
    });
    frame.append(retry);
  }
  document.addEventListener('load', event => { if (event.target instanceof HTMLImageElement && event.target.closest('.listing-artwork')) void reveal(event.target); }, true);
  document.addEventListener('error', event => { if (event.target instanceof HTMLImageElement && event.target.closest('.listing-artwork')) fail(event.target); }, true);
  window.DigiArtwork = { markup };
})();
