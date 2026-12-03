import "server-only";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * What a session upload contains, stored next to it in the `sessions` bucket as
 * `<user_id>/<upload_id>.manifest.json` (outside the upload's own object/prefix, so the persona
 * builder never mistakes it for a session). Written by the CLI complete call, the browser upload
 * start, or, for older uploads, by reading the archive's tar headers once.
 */
export type ManifestFile = { path: string; bytes: number; mtime?: string };
export type Manifest = { version: 1; upload_id: string; source: string; files: ManifestFile[] };

export const MAX_MANIFEST_FILES = 5000;

export const manifestPath = (userId: string, uploadId: string) => `${userId}/${uploadId}.manifest.json`;

/** Validates untrusted manifest input (from the CLI or browser); returns null if unusable. */
export function cleanFiles(input: unknown): ManifestFile[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MANIFEST_FILES) return null;
  const out: ManifestFile[] = [];
  for (const f of input as Record<string, unknown>[]) {
    const path = typeof f?.path === "string" ? f.path.replace(/^\.\//, "").slice(0, 500) : "";
    const bytes = Number(f?.bytes);
    if (!path || !Number.isFinite(bytes) || bytes < 0) return null;
    const m = f.mtime;
    const mtime =
      typeof m === "number" && Number.isFinite(m)
        ? new Date((m < 1e12 ? m * 1000 : m)).toISOString()
        : typeof m === "string" && !Number.isNaN(Date.parse(m))
          ? new Date(m).toISOString()
          : undefined;
    out.push(mtime ? { path, bytes, mtime } : { path, bytes });
  }
  return out;
}

export async function writeManifest(admin: SupabaseClient, userId: string, uploadId: string, source: string, files: ManifestFile[]) {
  const manifest: Manifest = { version: 1, upload_id: uploadId, source, files };
  const { error } = await admin.storage
    .from("sessions")
    .upload(manifestPath(userId, uploadId), JSON.stringify(manifest), { contentType: "application/octet-stream", upsert: true });
  if (error) throw new Error(`could not save manifest: ${error.message}`);
}

/** Reads manifests the caller can see (RLS limits a user client to their own folder). */
export async function readManifest(client: SupabaseClient, userId: string, uploadId: string): Promise<Manifest | null> {
  const { data, error } = await client.storage.from("sessions").download(manifestPath(userId, uploadId));
  if (error || !data) return null;
  try {
    return JSON.parse(await data.text()) as Manifest;
  } catch {
    return null;
  }
}

export const ARCHIVE_LIMITS = {
  maxCompressedBytes: 50 * 1024 * 1024,
  maxExpandedBytes: 512 * 1024 * 1024,
  maxMetadataBytes: 64 * 1024,
  maxEntries: 20000,
  maxPathBytes: 4096,
  maxMilliseconds: 30000,
};
type ArchiveLimits = typeof ARCHIVE_LIMITS;

/** Parse headers only, with bounded decompression and metadata buffering. */
export async function scanArchiveHeaders(stream: Readable, overrides: Partial<ArchiveLimits> = {}): Promise<ManifestFile[]> {
  const limits = { ...ARCHIVE_LIMITS, ...overrides };
  const started = Date.now();
  const checkTime = () => {
    if (Date.now() - started > limits.maxMilliseconds) throw new Error("Archive processing exceeded the time limit");
  };
  const timeout = setTimeout(() => stream.destroy(new Error("Archive processing exceeded the time limit")), limits.maxMilliseconds);
  const files: ManifestFile[] = [];
  let buf: Buffer = Buffer.alloc(0);
  let expanded = 0, entries = 0, zeroBlocks = 0;
  let ended = false;
  let skip = 0;
  let collect: { kind: "pax" | "longname"; left: number; pad: number; chunks: Buffer[] } | null = null;
  let pending: { path?: string; mtime?: number } = {};
  const str = (value: Buffer) => value.toString("utf8").replace(/\0[\s\S]*$/, "");
  const number = (value: Buffer) => {
    let result: number;
    if (value[0] & 0x80) {
      if (value[0] & 0x40) throw new Error("Archive contains a negative numeric field");
      let total = BigInt(value[0] & 0x7f);
      for (const byte of value.subarray(1)) total = total * BigInt(256) + BigInt(byte);
      result = Number(total);
    } else {
      const digits = str(value).trim();
      if (digits && !/^[0-7]+$/.test(digits)) throw new Error("Archive contains an invalid numeric field");
      result = parseInt(digits || "0", 8);
    }
    if (!Number.isSafeInteger(result) || result < 0) throw new Error("Archive contains an invalid numeric field");
    return result;
  };
  const pax = (body: Buffer) => {
    let offset = 0;
    while (offset < body.length) {
      const space = body.indexOf(32, offset);
      const lengthText = body.subarray(offset, space < 0 ? offset : space).toString("ascii");
      if (space < 0 || !/^\d+$/.test(lengthText)) throw new Error("Archive contains invalid extended metadata");
      const length = Number(lengthText);
      if (!Number.isSafeInteger(length) || length <= space - offset + 2 || offset + length > body.length || body[offset + length - 1] !== 10) {
        throw new Error("Archive contains invalid extended metadata");
      }
      const record = body.subarray(space + 1, offset + length - 1).toString("utf8");
      if (record.startsWith("path=")) pending.path = record.slice(5);
      if (record.startsWith("mtime=")) pending.mtime = Number(record.slice(6));
      offset += length;
    }
  };
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      checkTime();
      expanded += chunk.length;
      if (expanded > limits.maxExpandedBytes) throw new Error("Archive exceeds the expanded byte limit");
      if (ended) {
        if (chunk.some((byte) => byte !== 0)) throw new Error("Archive contains data after its end marker");
        continue;
      }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        if (skip) {
          const count = Math.min(skip, buf.length);
          buf = buf.subarray(count); skip -= count;
          if (skip) break;
        }
        if (collect) {
          const count = Math.min(collect.left, buf.length);
          collect.chunks.push(buf.subarray(0, count));
          buf = buf.subarray(count); collect.left -= count;
          if (collect.left) break;
          const body = Buffer.concat(collect.chunks);
          if (collect.kind === "longname") pending.path = str(body);
          else pax(body);
          skip = collect.pad; collect = null;
          continue;
        }
        if (buf.length < 512) break;
        checkTime();
        const header = buf.subarray(0, 512); buf = buf.subarray(512);
        if (header.every((byte) => byte === 0)) {
          if (++zeroBlocks >= 2) {
            if (buf.some((byte) => byte !== 0)) throw new Error("Archive contains data after its end marker");
            buf = Buffer.alloc(0); ended = true;
            break;
          }
          continue;
        }
        zeroBlocks = 0;
        if (++entries > limits.maxEntries) throw new Error("Archive contains too many entries");
        const size = number(header.subarray(124, 136));
        if (size > limits.maxExpandedBytes) throw new Error("Archive entry exceeds the expanded byte limit");
        const type = String.fromCharCode(header[156] || 48);
        const pad = (512 - (size % 512)) % 512;
        if (["x", "g", "L", "K"].includes(type) && size > limits.maxMetadataBytes) {
          throw new Error("Archive extended metadata exceeds 64 KB");
        }
        if (type === "x" || type === "L") {
          collect = { kind: type === "x" ? "pax" : "longname", left: size, pad, chunks: [] };
          continue;
        }
        if (type === "0" || type === "\0" || type === "7") {
          const prefix = str(header.subarray(345, 500));
          const name = pending.path ?? (prefix ? `${prefix}/${str(header.subarray(0, 100))}` : str(header.subarray(0, 100)));
          if (Buffer.byteLength(name) > limits.maxPathBytes) throw new Error("Archive filename exceeds the path limit");
          const mtime = pending.mtime ?? number(header.subarray(136, 148));
          const date = new Date(mtime * 1000);
          if (!Number.isFinite(date.getTime())) throw new Error("Archive contains an invalid timestamp");
          const path = name.replace(/^\.\//, "");
          if (path.endsWith(".jsonl") && !path.split("/").pop()!.startsWith("._")) {
            files.push({ path, bytes: size, mtime: date.toISOString() });
          }
        }
        pending = {}; skip = size + pad;
        if (files.length > MAX_MANIFEST_FILES) throw new Error("Archive contains too many session files");
      }
    }
    if (skip || collect || buf.some((byte) => byte !== 0)) throw new Error("Archive is truncated");
    return files;
  } finally {
    clearTimeout(timeout);
    stream.destroy();
  }
}

/** Lists .jsonl entries without collecting transcript bodies or extracting files. */
export async function filesFromArchive(admin: SupabaseClient, storagePath: string): Promise<ManifestFile[]> {
  const { data, error } = await admin.storage.from("sessions").download(storagePath);
  if (error || !data) throw new Error("Archive not found");
  if (data.size > ARCHIVE_LIMITS.maxCompressedBytes) throw new Error("Archive exceeds the compressed byte limit");
  const compressed = Readable.fromWeb(data.stream() as import("node:stream/web").ReadableStream);
  const expanded = compressed.pipe(createGunzip());
  try {
    return await scanArchiveHeaders(expanded);
  } finally {
    compressed.destroy(); expanded.destroy();
  }
}

/** A readable name for where a session came from: the Claude Code project or the Codex day. */
export function groupOf(source: string, path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (source === "codex") {
    const i = parts.findIndex((p, k) => /^\d{4}$/.test(p) && /^\d{2}$/.test(parts[k + 1] ?? "") && /^\d{2}$/.test(parts[k + 2] ?? ""));
    return i >= 0 ? `${parts[i]}-${parts[i + 1]}-${parts[i + 2]}` : "Codex sessions";
  }
  // Claude Code keeps one folder per project, named after its path with / turned into -.
  const project = parts.find((p) => p.startsWith("-")) ?? (parts.length > 1 ? parts[parts.length - 2] : "Sessions");
  return project.replace(/^-(Users|home)-[^-]+-/, "~/").replace(/^-/, "/");
}
