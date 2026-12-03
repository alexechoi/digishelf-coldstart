"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import s from "./site-header.module.css";

export function NavLink({ href, className = "", prefetch, children }: { href: string; className?: string; prefetch?: boolean; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = pathname === href || pathname.startsWith(href + "/");
  return (
    <Link href={href} prefetch={prefetch} aria-current={active ? "page" : undefined} className={`${s.link} ${active ? s.active : ""} ${className}`}>
      {children}
    </Link>
  );
}
