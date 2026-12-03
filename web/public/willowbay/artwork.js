// Artwork remains a skeleton until a real image has downloaded and decoded.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const unavailable = new Set(['failed', 'error', 'unavailable']);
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
    frame.classList.remove('is-pending'); frame.dataset.imageState = 'ready';
    frame.querySelector('.artwork-skeleton')?.remove();
  }
  function fail(image) {
    const frame = image.closest('.listing-artwork'); if (!frame) return;
    frame.classList.remove('is-pending'); frame.classList.add('is-unavailable'); frame.dataset.imageState = 'failed';
    frame.replaceChildren(); const note = document.createElement('span'); note.textContent = 'Artwork unavailable'; frame.append(note);
  }
  document.addEventListener('load', event => { if (event.target instanceof HTMLImageElement && event.target.closest('.listing-artwork')) void reveal(event.target); }, true);
  document.addEventListener('error', event => { if (event.target instanceof HTMLImageElement && event.target.closest('.listing-artwork')) fail(event.target); }, true);
  window.DigiArtwork = { markup };
})();
