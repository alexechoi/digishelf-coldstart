import { createHash } from "node:crypto";

/** Stable browser account boundary, without disclosing the authentication provider's ID. */
export function ownerKey(userId: string): string {
  return createHash("sha256").update(`digishelf-owner:v1\0${userId}`).digest("hex");
}
