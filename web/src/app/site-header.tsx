import { Suspense } from "react";
import Link from "next/link";
import { getUser } from "@/lib/supabase/server";
import { canViewEarnings } from "@/lib/earnings-access";

export function SiteHeader() {
  return (
    <header className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-3 text-sm dark:border-zinc-800">
      <Link href="/" className="shrink-0 font-semibold tracking-tight">
        DigiShelf
      </Link>
      <Suspense fallback={<span className="text-zinc-400">…</span>}>
        <AuthLink />
      </Suspense>
    </header>
  );
}

async function AuthLink() {
  const user = await getUser();
  return user ? (
    <nav className="flex min-w-0 items-center gap-3 sm:gap-4">
      {canViewEarnings(user.id) && (
        <Link href="/earnings" prefetch={false} className="font-medium underline-offset-4 hover:underline">
          Earnings
        </Link>
      )}
      <Link href="/agent" className="shrink-0 font-medium underline-offset-4 hover:underline">
        Your DigiSelf
      </Link>
      <Link href="/account" title={user.email} className="truncate text-zinc-600 underline-offset-4 hover:underline dark:text-zinc-400">
        {user.email}
      </Link>
    </nav>
  ) : (
    <Link href="/login" className="font-medium underline-offset-4 hover:underline">
      Sign in
    </Link>
  );
}
