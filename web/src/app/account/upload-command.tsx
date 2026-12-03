"use client";

import { useActionState, useState } from "react";
import { createUploadCommand, type TokenState } from "./actions";

export function UploadCommand({ origin }: { origin?: string }) {
  const [state, action, pending] = useActionState<TokenState>(createUploadCommand, {});
  const [copied, setCopied] = useState(false);

  if (state.command) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Run this in your terminal. It shows what it will send and asks before uploading. The token is shown
          only once.
        </p>
        <div className="flex items-stretch gap-2">
          <code className="flex-1 overflow-x-auto whitespace-nowrap rounded-lg bg-zinc-900 px-3 py-2 font-mono text-sm text-zinc-100">
            {state.command}
          </code>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(state.command!);
              setCopied(true);
            }}
            className="rounded-lg border border-zinc-300 px-3 text-sm font-medium dark:border-zinc-700"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-2">
      <code className="overflow-x-auto whitespace-nowrap rounded-lg bg-zinc-900 px-3 py-2 font-mono text-sm text-zinc-400">
        curl -fsSL {origin ?? ""}/upload.sh | sh -s -- <span className="text-amber-300">&lt;your token&gt;</span>
      </code>
      {state.error ? <p className="text-sm text-red-600 dark:text-red-400">{state.error}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {pending ? "Generating…" : "Get my upload command"}
        </button>
        <a href="/upload.sh" target="_blank" rel="noreferrer" className="text-sm text-zinc-600 underline underline-offset-4 dark:text-zinc-400">
          Read the script first
        </a>
      </div>
    </form>
  );
}
