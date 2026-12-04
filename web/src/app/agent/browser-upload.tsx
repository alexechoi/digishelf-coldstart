"use client";

import { Skeleton } from "@/components/skeleton";
import { useContext, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { completeBrowserUpload, startBrowserUpload } from "./actions";
import { AdvanceSetupStep } from "./tabs";
import w from "../willowbay.module.css";
import a from "./agent.module.css";

type Picked = { file: File; path: string; selected: boolean };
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
  const advance = useContext(AdvanceSetupStep);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const busy = phase.kind === "uploading";
  const selected = picked.filter((item) => item.selected);

  const choose = (list: FileList | File[] | null) => {
    if (busy || !list?.length) return;
    const files = Array.from(list ?? []).filter(isSession);
    setPicked(files.map((file) => ({ file, path: pathOf(file), selected: true })));
    setPhase(files.length ? { kind: "idle" } : { kind: "error", message: "No .jsonl session files in that selection." });
  };

  const upload = async () => {
    if (busy || !selected.length) return;
    const total = selected.length;
    setPhase({ kind: "uploading", done: 0, total });
    // One upload per tool, so the DigiSelf builder knows which log format it is reading.
    const groups = (["claude-code", "codex"] as const)
      .map((source) => ({ source, items: selected.filter((p) => sourceOf(p) === source) }))
      .filter((g) => g.items.length > 0);
    let done = 0;
    let failed = 0;
    let problem: string | undefined;
    try {
      for (const { source, items } of groups) {
        const started = await startBrowserUpload(items.map((p) => ({ path: p.path, size: p.file.size, mtime: p.file.lastModified })), source);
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
            setPhase({ kind: "uploading", done: ++done, total });
          }
        };
        await Promise.all(Array.from({ length: 4 }, worker));
        const finished = await completeBrowserUpload(started.uploadId);
        if (finished.error) {
          problem = finished.error;
          break;
        }
      }
    } catch {
      problem = "The upload was interrupted. Try again.";
    }
    if (problem || failed) {
      setPhase({ kind: "error", message: problem ?? `${failed} files failed to upload. Try again.` });
    } else {
      setPhase({ kind: "done", count: total });
      setPicked([]);
      advance?.("sessions");
    }
    router.refresh();
  };

  const mb = (selected.reduce((sum, item) => sum + item.file.size, 0) / 1048576).toFixed(1);

  return (
    <div className={w.stack}>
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
        className={`${w.dropzone} ${dragging ? w.dropzoneActive : ""}`}
      >
        <p>
          Drop <code className={w.inlineCode}>.jsonl</code> session files here, or
        </p>
        <div className={w.row}>
          <button type="button" disabled={busy} onClick={() => filesInput.current?.click()} className={w.secondary}>
            Choose files
          </button>
          <button type="button" disabled={busy} onClick={() => folderInput.current?.click()} className={w.secondary}>
            Choose a folder
          </button>
        </div>
        <details className={a.more}>
          <summary>Where are my logs?</summary>
          <p className={w.hint}>
            Claude Code saves them in <code className={w.inlineCode}>~/.claude/projects</code>, Codex in{" "}
            <code className={w.inlineCode}>~/.codex/sessions</code>. On a Mac, press ⌘⇧. in the picker to show hidden folders.
          </p>
        </details>
        <input ref={filesInput} type="file" multiple accept=".jsonl" hidden onChange={(e) => { choose(e.currentTarget.files); e.currentTarget.value = ""; }} />
        <input
          ref={(el) => {
            folderInput.current = el;
            el?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          multiple
          hidden
          onChange={(e) => { choose(e.currentTarget.files); e.currentTarget.value = ""; }}
        />
      </div>

      {picked.length ? (
        <div className={w.stack}>
          <fieldset className={a.fileSelection} disabled={busy}>
            <legend>Sessions to upload</legend>
            <div className={a.fileChoices}>
              {picked.map((item, index) => (
                <label key={index}>
                  <input type="checkbox" checked={item.selected} onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setPicked((items) => items.map((entry, i) => i === index ? { ...entry, selected: checked } : entry));
                  }} />
                  <span>{item.path}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className={w.small}>Logs can include code, file contents and anything you pasted into your agents.</p>
          <div className={w.row}>
            <button type="button" disabled={busy || selected.length === 0} onClick={upload} className={w.primary}>
              {busy ? <Skeleton inline rows={1} label="Uploading" /> : "Upload"}
            </button>
            <span className={w.small}>{selected.length} of {picked.length} selected · {mb} MB</span>
          </div>
        </div>
      ) : null}

      {phase.kind === "uploading" ? (
        <div className={w.stack}>
          <progress value={phase.done} max={phase.total} className={w.progress} aria-label="Upload progress" />
          <span className={w.small}>{phase.done} of {phase.total} processed</span>
        </div>
      ) : null}
      {phase.kind === "done" ? <p className={w.success}>Uploaded {phase.count} {phase.count === 1 ? "session" : "sessions"}.</p> : null}
      {phase.kind === "error" ? (
        <p role="alert" className={w.error}>
          {phase.message}
        </p>
      ) : null}
    </div>
  );
}
