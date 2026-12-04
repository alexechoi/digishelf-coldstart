export const TOPUP_AMOUNTS_EUR = [5, 10, 25] as const;

export function walletTopupAmounts(amountsCents?: readonly number[]): readonly number[] {
  return amountsCents?.map(amount => amount / 100) ?? [1, 2, 5];
}
