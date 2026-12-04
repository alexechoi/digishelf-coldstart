"use server";

import { createHash } from "node:crypto";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function continueToSessions(): Promise<void> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/wallet");

  const profiles = () => supabase.from("digiselves").select("status").eq("user_id", user.id).maybeSingle();
  const existing = await profiles();
  if (existing.error) redirect("/wallet?setup=retry");
  if (existing.data && existing.data.status !== "draft") redirect("/agent");
  if (!existing.data) {
    const suffix = createHash("sha256").update(`digiself-handle:${user.id}`).digest("hex").slice(0, 20);
    const { error } = await supabase.from("digiselves").insert({
      user_id: user.id,
      handle: `digi-${suffix}`,
      display_name: "My DigiSelf",
    });
    if (error) {
      // Another tab may already have created this account's draft.
      if (error.code !== "23505" || !(await profiles()).data) redirect("/wallet?setup=retry");
    }
  }
  redirect("/agent?setup=1#sessions");
}
