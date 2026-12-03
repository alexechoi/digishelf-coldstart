import { Suspense } from "react";
import Link from "next/link";
import { getUser } from "@/lib/supabase/server";

export function SiteHeader() {
  return (
    <header className="flex items-center justify-between border-b border-zinc-200 px-6 py-3 text-sm dark:border-zinc-800">
      <Link href="/" className="font-semibold tracking-tight">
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
    <nav className="flex items-center gap-4">
      <Link href="/agent" className="font-medium underline-offset-4 hover:underline">
        Your DigiSelf
      </Link>
      <Link href="/account" className="text-zinc-600 underline-offset-4 hover:underline dark:text-zinc-400">
        {user.email}
      </Link>
    </nav>
  ) : (
    <Link href="/login" className="font-medium underline-offset-4 hover:underline">
      Sign in
    </Link>
  );
}
