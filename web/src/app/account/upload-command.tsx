"use client";

import { useActionState, useState } from "react";
import w from "../agent/willowbay.module.css";
import { createUploadCommand, type TokenState } from "./actions";

export function UploadCommand({ origin }: { origin?: string }) {
  const [state, action, pending] = useActionState<TokenState>(createUploadCommand, {});
  const [copied, setCopied] = useState(false);

  if (state.command) {
    return (
      <div className={w.stack}>
        <p className={`${w.muted} ${w.small}`}>
          Run this in your terminal. It shows what it will send and asks before uploading. The token is shown only
          once.
        </p>
        <div className={w.row} style={{ flexWrap: "nowrap", alignItems: "stretch" }}>
          <code className={w.code}>{state.command}</code>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(state.command!);
              setCopied(true);
            }}
            className={w.secondary}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form action={action} className={w.stack}>
      <code className={`${w.code} ${w.codeMuted}`}>
        curl -fsSL {origin ?? ""}/upload.sh | sh -s -- <span className={w.placeholder}>&lt;your token&gt;</span>
      </code>
      {state.error ? <p className={w.error}>{state.error}</p> : null}
      <div className={w.row}>
        <button type="submit" disabled={pending} className={w.primary}>
          {pending ? "Generating…" : "Get my upload command"}
        </button>
        <a href="/upload.sh" target="_blank" rel="noreferrer" className={w.link}>
          Read the script first
        </a>
      </div>
    </form>
  );
}
