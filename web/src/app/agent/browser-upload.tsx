"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { completeBrowserUpload, startBrowserUpload } from "./actions";

type Picked = { file: File; path: string };
type Phase = { kind: "idle" } | { kind: "uploading"; done: number; total: number } | { kind: "done"; count: number } | { kind: "error"; message: string };

const isSession = (f: File) => f.name.endsWith(".jsonl");
const pathOf = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
// Codex names its logs rollout-<date>-<id>.jsonl under ~/.codex/sessions; everything else is Claude Code.
const sourceOf = (p: Picked) => (/(^|\/)rollout-[^/]*\.jsonl$/.test(p.path) || p.path.includes(".codex/") ? "codex" : "claude-code");

async function gzip(file: File): Promise<Blob> {
  return new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
}

/** Upload Claude Code session files straight from the browser: gzipped here, PUT to signed Storage URLs. */
export function BrowserUpload() {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const choose = (list: FileList | File[] | null) => {
    const files = Array.from(list ?? []).filter(isSession);
    setPicked(files.map((file) => ({ file, path: pathOf(file) })));
    setPhase(files.length ? { kind: "idle" } : { kind: "error", message: "No .jsonl session files in that selection." });
  };

  const upload = async () => {
    setPhase({ kind: "uploading", done: 0, total: picked.length });
    // One upload per tool, so the DigiSelf builder knows which log format it is reading.
    const groups = (["claude-code", "codex"] as const)
      .map((source) => ({ source, items: picked.filter((p) => sourceOf(p) === source) }))
      .filter((g) => g.items.length > 0);
    let done = 0;
    let failed = 0;
    let problem: string | undefined;
    for (const { source, items } of groups) {
      const started = await startBrowserUpload(items.map((p) => ({ path: p.path, size: p.file.size })), source);
      if (started.error || !started.uploadId || !started.targets) {
        problem = started.error ?? "Could not start the upload.";
        break;
      }
      const targets = started.targets;
      let next = 0;
      const worker = async () => {
        while (next < items.length) {
          const i = next++;
          try {
            const res = await fetch(targets[i].url, {
              method: "PUT",
              headers: { "Content-Type": "application/gzip" },
              body: await gzip(items[i].file),
            });
            if (!res.ok) failed++;
          } catch {
            failed++;
          }
          setPhase({ kind: "uploading", done: ++done, total: picked.length });
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      const finished = await completeBrowserUpload(started.uploadId);
      if (finished.error) {
        problem = finished.error;
        break;
      }
    }
    if (problem || failed) {
      setPhase({ kind: "error", message: problem ?? `${failed} files failed to upload. Try again.` });
    } else {
      setPhase({ kind: "done", count: picked.length });
      setPicked([]);
    }
    router.refresh();
  };

  const mb = (picked.reduce((s, p) => s + p.file.size, 0) / 1048576).toFixed(1);
  const busy = phase.kind === "uploading";

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          choose(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center text-sm ${
          dragging ? "border-zinc-900 dark:border-zinc-100" : "border-zinc-300 dark:border-zinc-700"
        }`}
      >
        <p>
          Drop <code className="font-mono">.jsonl</code> session files here, or
        </p>
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => filesInput.current?.click()} className="rounded-lg border border-zinc-300 px-3 py-1.5 font-medium dark:border-zinc-700">
            Choose files
          </button>
          <button type="button" disabled={busy} onClick={() => folderInput.current?.click()} className="rounded-lg border border-zinc-300 px-3 py-1.5 font-medium dark:border-zinc-700">
            Choose a folder
          </button>
        </div>
        <p className="text-xs text-zinc-500">
          Claude Code keeps them in <code className="font-mono">~/.claude/projects</code>, Codex in{" "}
          <code className="font-mono">~/.codex/sessions</code>. On a Mac, press ⌘⇧. in the picker to show hidden folders.
        </p>
        <input ref={filesInput} type="file" multiple accept=".jsonl" hidden onChange={(e) => choose(e.target.files)} />
        <input
          ref={(el) => {
            folderInput.current = el;
            el?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          multiple
          hidden
          onChange={(e) => choose(e.target.files)}
        />
      </div>

      {picked.length ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>
            {picked.length} sessions · {mb} MB. Logs can include code, file contents and anything you pasted into your agents.
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={upload}
            className="shrink-0 rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {busy ? "Uploading…" : "Upload"}
          </button>
        </div>
      ) : null}

      {phase.kind === "uploading" ? (
        <progress value={phase.done} max={phase.total} className="w-full" aria-label="Upload progress" />
      ) : null}
      {phase.kind === "done" ? <p className="text-sm text-green-700 dark:text-green-400">Uploaded {phase.count} sessions.</p> : null}
      {phase.kind === "error" ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {phase.message}
        </p>
      ) : null}
    </div>
  );
}
