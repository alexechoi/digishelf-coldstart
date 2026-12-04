import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/supabase/server";
import { TemplateLibrary } from "./template-library";
import s from "../willowbay.module.css";

export const metadata = { title: "Software & templates · DigiShelf" };

async function OwnerLibrary() {
  const user = await getUser();
  if (!user) redirect("/login?next=/templates");
  return <TemplateLibrary key={user.id} />;
}

export default function TemplatesPage() {
  return (
    <main className={s.page}><div className={s.inner}>
      <h1 className={s.title}>Software &amp; templates</h1>
      <Suspense fallback={<p role="status">Opening your library…</p>}><OwnerLibrary /></Suspense>
    </div></main>
  );
}
