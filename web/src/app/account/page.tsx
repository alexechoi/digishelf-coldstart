import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { publicOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";
import { revokeToken } from "./actions";
import { UploadCommand } from "./upload-command";

export const metadata: Metadata = { title: "Account · DigiShelf" };

export default function AccountPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-6 py-16">
      <Suspense fallback={<p className="text-sm text-zinc-500">Loading your account…</p>}>
        <Account />
      </Suspense>
    </main>
  );
}

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "never";
const fmtMb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

async function Account() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/account");
  const origin = publicOrigin(await headers());

  const [{ data: tokens }, { data: uploads }] = await Promise.all([
    supabase.from("cli_tokens").select("id, token_hint, created_at, last_used_at").order("created_at", { ascending: false }),
    supabase
      .from("session_uploads")
      .select("id, source, file_count, bytes, status, created_at")
      .order("created_at", { ascending: false })
      .limit(20),
  ]);

  return (
    <>
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">Signed in as {user.email}</p>
        </div>
        <form action="/auth/signout" method="post">
          <button className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium dark:border-zinc-700">
            Sign out
          </button>
        </form>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Upload your Claude Code sessions</h2>
        <p className="text-sm">
          To create and launch your agent, go to{" "}
          <a href="/agent" className="font-medium underline underline-offset-4">
            Your DigiSelf
          </a>
          .
        </p>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Your DigiSelf is built from how you actually work. One command packs your newest Claude Code session logs
          from <code className="font-mono">~/.claude/projects</code> and uploads them to your private storage.
        </p>
        <UploadCommand origin={origin} />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Uploads</h2>
        {uploads?.length ? (
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {uploads.map((u) => (
              <li key={u.id} className="flex justify-between gap-4 px-4 py-3 text-sm">
                <span>
                  {u.file_count} sessions · {fmtMb(u.bytes)} · {u.source}
                </span>
                <span className="text-zinc-500">
                  {u.status} · {fmtDate(u.created_at)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-500">No uploads yet.</p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Upload tokens</h2>
        {tokens?.length ? (
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <span className="font-mono">{t.token_hint}</span>
                <span className="text-zinc-500">last used {fmtDate(t.last_used_at)}</span>
                <form action={revokeToken}>
                  <input type="hidden" name="id" value={t.id} />
                  <button className="text-red-600 underline underline-offset-4 dark:text-red-400">Revoke</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-500">No tokens yet.</p>
        )}
      </section>
    </>
  );
}
