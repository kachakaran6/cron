export type PlanId = 'free' | 'pro' | 'annual' | 'enterprise';
export type PaidPlanId = 'pro' | 'annual' | 'enterprise';
export type PlanTier = 'FREE' | 'PRO' | 'ANNUAL' | 'ENTERPRISE';

export const PAID_PLANS: readonly PaidPlanId[] = ['pro', 'annual', 'enterprise'] as const;

/**
 * Normalizes any plan identifier or tier string to a canonical lowercase PlanId.
 */
export function normalizePlanId(planId?: string | null): PlanId {
  const normalized = String(planId ?? '').trim().toLowerCase();
  if (normalized === 'pro' || normalized === 'annual' || normalized === 'enterprise') {
    return normalized;
  }
  return 'free';
}

/**
 * Returns true if the given planId represents a paid tier (pro, annual, or enterprise).
 */
export function isPaidPlan(planId?: string | null): boolean {
  const normalized = String(planId ?? '').trim().toLowerCase();
  return normalized === 'pro' || normalized === 'annual' || normalized === 'enterprise';
}
