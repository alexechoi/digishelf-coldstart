import { Suspense } from "react";
import Link from "next/link";
import { getUser } from "@/lib/supabase/server";
import { canViewEarnings } from "@/lib/earnings-access";
import { NavLink } from "./nav-link";
import s from "./site-header.module.css";

export function SiteHeader() {
  return (
    <header className={s.header}>
      <Link href="/" className={s.brand}>
        <span className={s.mark} aria-hidden>
          D
        </span>
        DigiShelf
      </Link>
      <nav className={s.nav} aria-label="DigiShelf">
        <a href="/willowbay/index.html" className={s.link}>Village</a>
        <Suspense fallback={<span className={s.pending}>…</span>}>
          <AuthLink />
        </Suspense>
      </nav>
    </header>
  );
}

async function AuthLink() {
  const user = await getUser();
  return user ? (
    <>
      <NavLink href="/agent">Your DigiSelf</NavLink>
      <NavLink href="/agents">All agents</NavLink>
      <NavLink href="/fleet">Fleet</NavLink>
      {canViewEarnings(user.id) && <NavLink href="/earnings" prefetch={false}>Earnings</NavLink>}
      <NavLink href="/account" className={s.account}>
        <span className={s.ellipsis}>{user.email}</span>
      </NavLink>
    </>
  ) : (
    <Link href="/login" className={s.cta}>
      Sign in
    </Link>
  );
}
