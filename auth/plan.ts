/** Tier of credits-only accounts: no plan or allowance, every call billed from prepaid credits. */
export const PAYG_TIER = "payg";

export function isPaygPlan(tier: string | null | undefined): boolean {
	return tier === PAYG_TIER;
}
