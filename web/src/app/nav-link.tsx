"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const active = pathname === href || pathname.startsWith(href + "/");
  if (href.includes("#")) return <a href={href}>{children}</a>;
  // Reopen Profile inside the mounted editor, preserving unfinished edits in its tabs.
  if (href === "/agent" && pathname === href && !search.size) {
    return <a href="#profile" aria-current="page">{children}</a>;
  }
  return (
    <Link href={href} aria-current={active ? "page" : undefined} title={href === "/account" ? "Account settings" : undefined}>
      {children}
    </Link>
  );
}
