import { NextResponse } from "next/server";
import { userIdFromRequest } from "@/lib/cli-tokens";
import { createAdminClient } from "@/lib/supabase/admin";

/** CLI step 3: confirm the archive landed in Storage and mark the upload done. */
export async function POST(request: Request) {
  const userId = await userIdFromRequest(request);
  if (!userId) return NextResponse.json({ error: "invalid or missing CLI token" }, { status: 401 });

  const { upload_id } = (await request.json().catch(() => ({}))) as { upload_id?: string };
  if (!upload_id) return NextResponse.json({ error: "upload_id is required" }, { status: 400 });

  const admin = createAdminClient();
  const { data: upload } = await admin
    .from("session_uploads")
    .select("id, storage_path, status")
    .eq("id", upload_id)
    .eq("user_id", userId)
    .maybeSingle();
  if (!upload) return NextResponse.json({ error: "no such upload" }, { status: 404 });

  const [folder, name] = upload.storage_path.split("/");
  const { data: objects } = await admin.storage.from("sessions").list(folder, { search: name });
  const stored = objects?.find((o) => o.name === name);
  if (!stored) return NextResponse.json({ error: "archive not found in storage" }, { status: 409 });

  await admin
    .from("session_uploads")
    .update({ status: "uploaded", completed_at: new Date().toISOString(), bytes: stored.metadata?.size ?? undefined })
    .eq("id", upload.id);
  return NextResponse.json({ upload_id: upload.id, status: "uploaded" });
}
