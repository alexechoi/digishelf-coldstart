"use client";

import { Skeleton } from "@/components/skeleton";
import { useEffect, useRef, useState, useTransition } from "react";
import w from "../willowbay.module.css";
import { createUploadCommand, type TokenState } from "./actions";

/** Shows the user's personal upload command, minting a fresh token as soon as the page loads. */
export function UploadCommand({ origin }: { origin?: string }) {
  const [state, setState] = useState<TokenState>({});
  const [pending, startTransition] = useTransition();
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  const mint = () =>
    startTransition(async () => {
      setCopied(false);
      setState(await createUploadCommand());
    });

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    mint();
  }, []);

  return (
    <div className={w.stack}>
      <div className={w.row} style={{ flexWrap: "nowrap", alignItems: "stretch" }}>
        <code className={`${w.code} ${w.codeWrap} ${state.command ? "" : w.codeMuted}`} aria-busy={pending}>
          {state.command ?? (
            <>
              curl -fsSL {origin ?? ""}/upload.sh | sh -s -- <Skeleton inline rows={1} label="Generating upload token" />
            </>
          )}
        </code>
        <button
          type="button"
          disabled={!state.command}
          onClick={async () => {
            await navigator.clipboard.writeText(state.command!);
            setCopied(true);
          }}
          className={w.primary}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {state.error ? (
        <p role="alert" className={w.error}>
          {state.error}{" "}
          <button type="button" className={w.textButton} onClick={mint}>
            Try again
          </button>
        </p>
      ) : null}
      <p className={`${w.muted} ${w.small}`}>
        Paste it into a terminal. It shows what it will send and asks before uploading. The token is yours alone, so
        don&apos;t share it. Reloading this page replaces any token you haven&apos;t used yet.{" "}
        <a href="/upload.sh" target="_blank" rel="noreferrer" className={w.link}>
          Read the script first
        </a>
        {" · "}
        <button type="button" className={w.textButton} disabled={pending} onClick={mint}>
          New token
        </button>
      </p>
    </div>
  );
}
