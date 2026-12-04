// Both headers use native disclosures. Keep focus on the trigger when dismissing with Escape.
(() => {
  const openGroups = () => document.querySelectorAll('.site-navigation details[open]');
  function dismissOutside(target) {
    for (const group of openGroups()) {
      if (!group.contains(target)) group.open = false;
    }
  }
  document.addEventListener('focusin', event => dismissOutside(event.target));
  document.addEventListener('click', event => {
    const link = event.target.closest('.site-navigation a');
    if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      if (link.hash && link.pathname === location.pathname) {
        link.closest('details')?.querySelector('summary').focus({preventScroll: true});
      }
      dismissOutside(null);
    } else {
      dismissOutside(event.target);
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const group = event.target.closest('.site-navigation details[open]');
    if (!group) return;
    group.open = false;
    group.querySelector('summary').focus();
    event.preventDefault();
  });
  window.addEventListener('popstate', () => dismissOutside(null));
  window.addEventListener('pagehide', () => dismissOutside(null));

  // The static village starts with working public links, then adds the verified owner's sections.
  const menu = document.getElementById('view-switch');
  if (!menu) return;
  const publicEntries = Array.from(menu.children);
  const publicByHref = new Map(publicEntries.map(entry => {
    const link = entry.matches('a') ? entry : entry.querySelector('a');
    return [link.hash || link.pathname, entry];
  }));
  function makeLink({href, label}) {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    if (href === "/account") link.title = label;
    return link;
  }
  function entryFor(item) {
    const url = new URL(item.href, location.href);
    const existing = publicByHref.get(url.hash || url.pathname);
    if (existing) return existing;
    if (!item.pages) return makeLink(item);
    const group = document.createElement('details');
    group.name = 'site-sections';
    const trigger = document.createElement('summary');
    trigger.textContent = item.label;
    const links = document.createElement('div');
    links.className = 'site-subtabs';
    links.setAttribute('role', 'group');
    links.setAttribute('aria-label', item.label);
    links.append(...item.pages.map(makeLink));
    group.append(trigger, links);
    return group;
  }
  function sync(entries) {
    // Leave existing public elements mounted so hydration preserves focus and an open menu.
    entries.forEach((entry, index) => {
      if (menu.children[index] !== entry) menu.insertBefore(entry, menu.children[index] || null);
    });
    while (menu.children.length > entries.length) menu.lastElementChild.remove();
  }
  let request;
  async function refresh() {
    request?.abort();
    request = new AbortController();
    try {
      const response = await fetch('/api/navigation', { cache: 'no-store', signal: request.signal });
      if (response.ok) sync((await response.json()).map(entryFor));
    } catch {
      // The public menu stays usable while offline.
    }
  }
  window.addEventListener('pagehide', () => {
    request?.abort();
    sync(publicEntries);
  });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  refresh();
})();
