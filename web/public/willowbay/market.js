// Shared village UI. All market data comes from the authenticated backend.
const $ = id => document.getElementById(id);
const villagers = [];
const byId = Object.create(null);
const nameOf = id => id === 'you' ? 'You' : byId[id]?.name || id;
let dialogAgent = null;
function panel(view, kicker, html) {
  const menu = $('market-tools');
  if (menu?.matches(':popover-open')) menu.hidePopover();
  $('panel').dataset.view = view;
  $('eyebrow').textContent = kicker;
  $('content').innerHTML = html;
  if (!$('panel').open) $('panel').showModal();
  document.dispatchEvent(new CustomEvent('willowbaypanelchange', {detail:{view}}));
}
function announce(text) { if ($('activity')) $('activity').textContent = text; }
function conversation() { /* Installed by live-village after the first real roster read. */ }
function showDirectory() { window.location.hash = 'listings'; }
function showJournal() { /* Installed by live-village. */ }
$('close').onclick = () => $('panel').close();
if ($('directory')) $('directory').onclick = () => showDirectory();
if ($('journal')) $('journal').onclick = () => showJournal();
$('panel').addEventListener('close', () => { dialogAgent = null; });
