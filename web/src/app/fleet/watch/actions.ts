"use server";

import { getUser } from "@/lib/supabase/server";
import { watchEndpoints } from "./access";

export async function connectDesktop(sandboxId: string): Promise<string | null> {
  const user = await getUser();
  if (!user || typeof sandboxId !== "string") return null;
  return watchEndpoints(user.id, process.env.FLEET_VNC_USER_IDS, process.env.FLEET_VNC_ENDPOINTS).get(sandboxId) ?? null;
}
