"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import s from "./site-header.module.css";

export function NavLink({ href, className = "", children }: { href: string; className?: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = pathname === href || pathname.startsWith(href + "/");
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`${s.link} ${active ? s.active : ""} ${className}`}>
      {children}
    </Link>
  );
}
