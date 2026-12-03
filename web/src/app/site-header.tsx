import { Suspense } from "react";
import Link from "next/link";
import { getUser } from "@/lib/supabase/server";
import { NavLink } from "./nav-link";
import s from "./site-header.module.css";

export function SiteHeader() {
  return (
    <header className={s.header}>
      <a href="/" className={s.brand}>
        <span className={s.mark} aria-hidden>
          D
        </span>
        DigiShelf
      </a>
      <Suspense fallback={<span className={s.pending}>…</span>}>
        <AuthLink />
      </Suspense>
    </header>
  );
}

async function AuthLink() {
  const user = await getUser();
  const common = (
    <>
      <a href="/willowbay/index.html#village" className={s.link}>
        Village
      </a>
      <NavLink href="/market">Market</NavLink>
    </>
  );
  return user ? (
    <nav className={s.nav}>
      {common}
      <NavLink href="/agent">Your DigiSelf</NavLink>
      <NavLink href="/agents">All agents</NavLink>
      <NavLink href="/fleet">Fleet</NavLink>
      <NavLink href="/account" className={s.account}>
        <span className={s.ellipsis}>{user.email}</span>
      </NavLink>
    </nav>
  ) : (
    <nav className={s.nav}>
      {common}
      <Link href="/login" className={s.cta}>
        Sign in
      </Link>
    </nav>
  );
}
