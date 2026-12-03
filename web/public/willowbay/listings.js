const listingsView = $('listings-view');
function switchView() {
  const section = location.hash.split('/')[0];
  const browsing = section === '#listings' || section === '#purchased';
  if ($('panel').open) $('panel').close();
  if ($('market-tools')?.matches(':popover-open')) $('market-tools').hidePopover();
  keys.clear(); pending = null;
  if (actors.you) halt(actors.you);
  $('target').hidden = true;
  $('camera').inert = browsing;
  $('camera').setAttribute('aria-hidden', String(browsing));
  listingsView.hidden = section !== '#listings';
  if ($('purchased-view')) $('purchased-view').hidden = section !== '#purchased';
  for (const [id, current] of [['village-link', !browsing], ['listings-link', section === '#listings'], ['purchased-link', section === '#purchased']]) {
    if (!$(id)) continue;
    if (current) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  document.dispatchEvent(new Event('willowbayviewchange'));
}
function meetInVillage(id) {
  if (!listingsView.hidden) { history.pushState(null, '', '#village'); switchView(); }
  conversation(id);
}
window.addEventListener('hashchange', switchView);
switchView();
