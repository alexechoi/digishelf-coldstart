import { Suspense } from "react";
import { redirect } from "next/navigation";
import { createClient, getUser } from "@/lib/supabase/server";
import { TemplateLibrary } from "./template-library";
import s from "../willowbay.module.css";

export const metadata = { title: "Software & templates · DigiShelf" };

async function OwnerLibrary() {
  const user = await getUser();
  if (!user) redirect("/login?next=/templates");
  const client = await createClient();
  const [profile, uploads] = await Promise.all([
    client.from("digiselves").select("handle,market_handle,status").eq("user_id", user.id).maybeSingle(),
    client.from("session_uploads").select("id,source,created_at,file_count").eq("user_id", user.id)
      .eq("status", "uploaded").order("created_at", { ascending: false }).limit(50),
  ]);
  const agent = profile.data;
  const handle = agent?.status === "live" ? agent.market_handle || agent.handle : null;
  return <TemplateLibrary key={user.id} handle={handle} uploads={uploads.data || []} />;
}

export default function TemplatesPage() {
  return (
    <main className={s.page}><div className={s.inner}>
      <h1 className={s.title}>Software &amp; templates</h1>
      <Suspense fallback={<p role="status">Opening your library…</p>}><OwnerLibrary /></Suspense>
    </div></main>
  );
}
