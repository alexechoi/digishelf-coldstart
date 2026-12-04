// The static village uses the same verified account menu as the app header.
(() => {
  const menu = document.getElementById('view-switch');
  const publicLinks = Array.from(menu.children);
  let request;
  async function refresh() {
    request?.abort();
    request = new AbortController();
    try {
      const response = await fetch('/api/navigation', { cache: 'no-store', signal: request.signal });
      if (!response.ok) return;
      const items = await response.json();
      const links = items.map(({ href, label }) => {
        const hash = new URL(href, location.origin).hash;
        const link = publicLinks.find(anchor => hash ? anchor.hash === hash : anchor.pathname === href) || document.createElement('a');
        link.href = hash || href;
        if (href === '/account') {
          const name = document.createElement('span');
          name.className = 'site-navigation-account-label';
          name.textContent = label;
          link.title = label;
          link.replaceChildren(name);
        } else {
          link.textContent = label;
        }
        return link;
      });
      menu.replaceChildren(...links);
    } catch {
      // The public menu stays usable while offline.
    }
  }
  window.addEventListener('pagehide', () => {
    request?.abort();
    menu.replaceChildren(...publicLinks);
  });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  refresh();
})();
