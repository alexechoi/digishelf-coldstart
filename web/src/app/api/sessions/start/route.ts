import { NextResponse } from "next/server";
import { userIdFromRequest } from "@/lib/cli-tokens";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_BYTES = 50 * 1024 * 1024; // bucket file_size_limit

/** CLI step 1: authenticate the token, record the upload, return a signed Storage upload URL. */
export async function POST(request: Request) {
  const userId = await userIdFromRequest(request);
  if (!userId) return NextResponse.json({ error: "invalid or missing CLI token" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { files?: unknown; bytes?: unknown; source?: unknown };
  const files = Number(body.files);
  const bytes = Number(body.bytes);
  if (!Number.isInteger(files) || files < 1 || !Number.isInteger(bytes) || bytes < 1) {
    return NextResponse.json({ error: "files and bytes must be positive integers" }, { status: 400 });
  }
  if (bytes > MAX_BYTES) {
    return NextResponse.json({ error: `archive is ${bytes} bytes; the limit is ${MAX_BYTES}` }, { status: 413 });
  }
  const source = body.source === "codex" ? "codex" : "claude-code";

  const admin = createAdminClient();
  const id = crypto.randomUUID();
  const path = `${userId}/${id}.tar.gz`;
  const { error: insertError } = await admin
    .from("session_uploads")
    .insert({ id, user_id: userId, source, storage_path: path, file_count: files, bytes });
  if (insertError) return NextResponse.json({ error: "could not record upload" }, { status: 500 });

  const { data, error } = await admin.storage.from("sessions").createSignedUploadUrl(path);
  if (error || !data) return NextResponse.json({ error: "could not create upload URL" }, { status: 500 });
  return NextResponse.json({ upload_id: id, upload_url: data.signedUrl });
}
