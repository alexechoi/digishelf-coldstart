import { NavLink } from "./nav-link";
import type { NavigationItem } from "./navigation";

export function MainNavigation({ items }: { items: NavigationItem[] }) {
  return (
    <nav className="site-navigation" aria-label="Main navigation">
      {items.map(({ href, label, pages }) => pages ? (
        <details key={href} name="site-sections">
          <summary>{label}</summary>
          <div className="site-subtabs" role="group" aria-label={label}>
            {pages.map(page => <NavLink key={page.href} href={page.href}>{page.label}</NavLink>)}
          </div>
        </details>
      ) : <NavLink key={href} href={href}>{label}</NavLink>)}
    </nav>
  );
}
