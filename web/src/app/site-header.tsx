import { Suspense } from "react";
import { navigationItems } from "./navigation";
import "../../public/willowbay/site-navigation.css";
import localFont from "next/font/local";
import { getUser } from "@/lib/supabase/server";
import Script from "next/script";
import { MainNavigation } from "./main-navigation";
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
        <img src="/willowbay/assets/digilist-logo.jpg" width={52} height={52} alt="" className={s.logo} />
        DigiShelf
      </a>
      <Suspense fallback={<span className={s.pending} role="status" aria-label="Checking sign-in" />}>
        <AuthLink />
      </Suspense>
      <Script src="/willowbay/site-navigation.js?v=grouped-navigation" />
    </header>
  );
}

async function AuthLink() {
  const user = await getUser();
  return <MainNavigation items={navigationItems(Boolean(user))} />;
}
