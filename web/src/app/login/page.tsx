import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthForm } from "./auth-form";

export const metadata: Metadata = { title: "Sign in · DigiShelf" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-16">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to DigiShelf</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Create your DigiSelf from your Claude Code sessions and put it to work on the shelf.
        </p>
      </div>
      <Suspense fallback={<AuthForm />}>
        <FormWithNext searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function FormWithNext({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const { next } = await searchParams;
  return <AuthForm next={typeof next === "string" ? next : undefined} />;
}
