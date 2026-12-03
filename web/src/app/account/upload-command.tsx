"use client";

import { useActionState, useState } from "react";
import { createUploadCommand, type TokenState } from "./actions";

export function UploadCommand() {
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
      {state.error ? <p className="text-sm text-red-600 dark:text-red-400">{state.error}</p> : null}
      <button
        type="submit"
        disabled={pending}
        className="self-start rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
      >
        {pending ? "Generating…" : "Generate upload command"}
      </button>
    </form>
  );
}
