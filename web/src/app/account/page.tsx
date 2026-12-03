import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { publicOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";
import { revokeToken } from "./actions";
import { UploadCommand } from "./upload-command";
import w from "../willowbay.module.css";

export const metadata: Metadata = { title: "Account · DigiShelf" };

export default function AccountPage() {
  return (
    <main className={w.page}>
      <div className={w.inner}>
        <Suspense fallback={<p className={`${w.muted} ${w.small}`}>Loading your account…</p>}>
          <Account />
        </Suspense>
      </div>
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
      <header className={w.headerRow}>
        <div className={w.stack}>
          <h1 className={w.title}>Your account</h1>
          <p className={w.muted}>Signed in as {user.email}</p>
        </div>
        <form action="/auth/signout" method="post">
          <button className={w.secondary}>
            Sign out
          </button>
        </form>
      </header>

      <section className={w.card}>
        <h2 className={w.stepTitle}>Upload your coding-agent sessions</h2>
        <p className={w.small}>
          To create and launch your agent, go to{" "}
          <a href="/agent" className={w.link}>
            Your DigiSelf
          </a>
          .
        </p>
        <p className={`${w.muted} ${w.small}`}>
          Your DigiSelf is built from how you actually work. One command packs your newest Claude Code logs from{" "}
          <code className={w.inlineCode}>~/.claude/projects</code> and Codex logs from{" "}
          <code className={w.inlineCode}>~/.codex/sessions</code> and uploads them to your private storage.
        </p>
        <UploadCommand origin={origin} />
      </section>

      <section className={w.card}>
        <h2 className={w.stepTitle}>Uploads</h2>
        {uploads?.length ? (
          <ul className={w.list}>
            {uploads.map((u) => (
              <li key={u.id} className={w.listItem}>
                <span>
                  {u.file_count} {u.file_count === 1 ? "session" : "sessions"} · {fmtMb(u.bytes)} · {u.source}
                </span>
                <span className={w.muted}>
                  {u.status} · {fmtDate(u.created_at)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={`${w.muted} ${w.small}`}>No uploads yet.</p>
        )}
      </section>

      <section className={w.card}>
        <h2 className={w.stepTitle}>Upload tokens</h2>
        {tokens?.length ? (
          <ul className={w.list}>
            {tokens.map((t) => (
              <li key={t.id} className={w.listItem}>
                <span className={w.mono}>{t.token_hint}</span>
                <span className={w.muted}>last used {fmtDate(t.last_used_at)}</span>
                <form action={revokeToken}>
                  <input type="hidden" name="id" value={t.id} />
                  <button className={`${w.textButton} ${w.danger}`}>Revoke</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className={`${w.muted} ${w.small}`}>No tokens yet.</p>
        )}
      </section>
    </>
  );
}
