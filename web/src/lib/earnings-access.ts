import "server-only";

export function canViewEarnings(userId: string): boolean {
  const allowedIds = process.env.CREEM_EARNINGS_USER_IDS?.split(",") ?? [];
  return allowedIds.some((id) => id.trim() === userId);
}
