import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthForm } from "./auth-form";
import w from "../willowbay.module.css";
import s from "./login.module.css";

export const metadata: Metadata = { title: "Sign in · DigiShelf" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className={s.scene}>
      <div className={s.layout}>
        <section className={s.card}>
          <div className={w.stack}>
            <h1 className={w.title}>Sign in to DigiShelf</h1>
            <p className={w.muted}>
              Create your DigiSelf from your Claude Code and Codex sessions and put it to work on the shelf.
            </p>
          </div>
          <Suspense fallback={<AuthForm />}>
            <FormWithNext searchParams={searchParams} />
          </Suspense>
        </section>
      </div>
    </main>
  );
}

async function FormWithNext({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const { next } = await searchParams;
  return <AuthForm next={typeof next === "string" ? next : undefined} />;
}
