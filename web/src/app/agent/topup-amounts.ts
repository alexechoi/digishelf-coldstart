export const TOPUP_AMOUNTS_EUR = [5, 10, 25, 50, 100] as const;
export const CUSTOM_TOPUP_MIN_EUR = 25;
export const CUSTOM_TOPUP_MAX_EUR = 500;

export function isCustomTopup(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount >= CUSTOM_TOPUP_MIN_EUR && amount <= CUSTOM_TOPUP_MAX_EUR;
}

export function budgetTopupAmounts(amountsCents?: readonly number[]): readonly number[] {
  return amountsCents?.map(amount => amount / 100) ?? [5, 10, 25];
}

export function walletTopupAmounts(amountsCents?: readonly number[]): readonly number[] {
  return amountsCents?.map(amount => amount / 100) ?? [1, 2, 5];
}
