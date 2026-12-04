import { Suspense } from "react";
import { navigationItems } from "./navigation";
import { getUser } from "@/lib/supabase/server";
import { NavLink } from "./nav-link";
import s from "./site-header.module.css";

export function SiteHeader() {
  return (
    <header className={s.header}>
      <div className={s.inner}>
        <a href="/" className={s.brand}>
          <span className={s.mark} aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6h16" />
              <path d="M4 12h16" />
              <path d="M4 18h10" />
              <circle cx="18.5" cy="18" r="2" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <span className={s.wordmark}>DigiShelf</span>
        </a>
        <Suspense fallback={<span className={s.pending} role="status" aria-label="Checking sign-in" />}>
          <AuthLink />
        </Suspense>
      </div>
    </header>
  );
}

async function AuthLink() {
  const user = await getUser();
  return (
    <nav className={s.nav} aria-label="Main navigation">
      {navigationItems(user).map(({ href, label }) => href.includes("#") ? (
        <a key={href} href={href}>{label}</a>
      ) : (
        <NavLink key={href} href={href}>{label}</NavLink>
      ))}
    </nav>
  );
}
