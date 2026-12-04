import { Suspense } from "react";
import Link from "next/link";
import localFont from "next/font/local";
import { getUser } from "@/lib/supabase/server";
import { NavLink } from "./nav-link";
import s from "./site-header.module.css";

// Willowbay's display face (Shrikhand, OFL; licence in public/willowbay/assets).
const display = localFont({
  src: "../../public/willowbay/assets/digilist-display.woff2",
  variable: "--digilist-display",
  display: "swap",
});

export function SiteHeader() {
  return (
    <header className={`${s.header} ${display.variable}`}>
      <a href="/" className={s.brand}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/willowbay/assets/digilist-logo.jpg" width={44} height={44} alt="" className={s.logo} />
        DigiShelf
      </a>
      <Suspense fallback={<span className={s.pending} role="status" aria-label="Checking sign-in" />}>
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
      <a href="/willowbay/index.html#listings" className={s.link}>
        DigiListings
      </a>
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
