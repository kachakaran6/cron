import { Injectable, ForbiddenException, Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  db,
  cronJobs,
  subscriptions,
  organizations,
  entitlements,
  notificationChannels,
  statusPages,
  systemSettings,
} from '@cron-saas/database';
import { count, eq, sql } from 'drizzle-orm';
import { isPaidPlan, normalizePlanId, PlanTier } from '@cron-saas/shared';
import {
  PlansPricingService,
  PlanFeatures,
  PlanQuotas,
  DEFAULT_PLANS_AND_PRICING,
} from '../admin/plans-pricing.service';

export interface PlanCapabilities {
  plan: 'FREE' | 'PRO' | 'ANNUAL' | 'ENTERPRISE';
  maxJobs: number;
  minIntervalSeconds: number;
  historyRetentionDays: number;
  maxNotificationChannels: number;
  maxStatusPages: number;
  maxMonthlyEmails: number;
  maxApiKeys: number;
  maxTeamMembers: number;
  timeoutMs: number;
  customHeaders: boolean;
  webhookAlerts: boolean;
  priorityQueue: boolean;
  autoRetries: boolean;
  exportLogs: boolean;
  customDomainStatus: boolean;
  dedicatedWorker: boolean;
  siemIntegration: boolean;
  slaGuarantee: boolean;
  apiAccess: boolean;
  customSmtp: boolean;
  taxInvoicing: boolean;
  features: PlanFeatures;
  quotas: PlanQuotas;
}

@Injectable()
export class EntitlementsService {
  private readonly logger = new Logger(EntitlementsService.name);

  constructor(private readonly plansPricingService: PlansPricingService) {}

  private getMonthlyEmailUsageKey(organizationId: string, month: string): string {
    const safeOrgId =
      organizationId.length <= 44
        ? organizationId
        : crypto.createHash('sha256').update(organizationId).digest('hex').slice(0, 36);
    return `email_usage:${safeOrgId}:${month}`;
  }

  private async getMonthlyEmailCount(organizationId: string): Promise<number> {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const key = this.getMonthlyEmailUsageKey(organizationId, currentMonth);
    try {
      const [row] = await db
        .select({ value: systemSettings.value })
        .from(systemSettings)
        .where(eq(systemSettings.key, key))
        .limit(1);
      const val = row?.value as { count?: number } | undefined;
      return typeof val?.count === 'number' ? val.count : 0;
    } catch (err: any) {
      this.logger.warn(`Failed to read monthly email usage for ${organizationId}: ${err.message}`);
      return 0;
    }
  }

  async recordEmailSent(organizationId: string): Promise<void> {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const key = this.getMonthlyEmailUsageKey(organizationId, currentMonth);
    try {
      await db
        .insert(systemSettings)
        .values({
          key,
          value: { count: 1, organizationId, month: currentMonth },
          updatedAt: new Date(),
          updatedBy: 'entitlements-service',
        })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: {
            value: sql`jsonb_set(
              COALESCE(${systemSettings.value}, '{"count":0}'::jsonb),
              '{count}',
              to_jsonb(COALESCE((${systemSettings.value}->>'count')::int, 0) + 1)
            )`,
            updatedAt: new Date(),
          },
        });
    } catch (err: any) {
      this.logger.warn(`Failed to record monthly email usage for ${organizationId}: ${err.message}`);
    }
  }

  async getCapabilities(organizationId: string): Promise<PlanCapabilities> {
    try {
      const settings = await this.plansPricingService.getSettings();

      // 1. Check subscriptions table for active plan
      const [sub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.organizationId, organizationId))
        .limit(1);

      let activePlan: PlanTier = 'FREE';

      const isSubActive =
        sub &&
        sub.billingStatus !== 'CANCELLED' &&
        sub.billingStatus !== 'CANCELED' &&
        sub.billingStatus !== 'EXPIRED' &&
        sub.gumroadStatus !== 'CANCELLED' &&
        sub.gumroadStatus !== 'EXPIRED' &&
        sub.gumroadStatus !== 'REFUNDED' &&
        (!sub.expiresAt || new Date(sub.expiresAt).getTime() > Date.now());

      if (isSubActive) {
        activePlan = normalizePlanId(sub.plan).toUpperCase() as PlanTier;
      }

      if (activePlan === 'FREE') {
        // Check organization planId
        const [org] = await db
          .select({ planId: organizations.planId })
          .from(organizations)
          .where(eq(organizations.id, organizationId))
          .limit(1);

        if (org?.planId) {
          activePlan = normalizePlanId(org.planId).toUpperCase() as PlanTier;
        }
      }

      // Check entitlements table override (never downgrade an active higher tier)
      const [ent] = await db
        .select()
        .from(entitlements)
        .where(eq(entitlements.organizationId, organizationId))
        .limit(1);

      if (ent) {
        const tierRank: Record<PlanTier, number> = { FREE: 0, PRO: 1, ANNUAL: 2, ENTERPRISE: 3 };
        let entPlan: PlanTier = 'FREE';
        if (ent.maxJobs >= 5000) entPlan = 'ENTERPRISE';
        else if (ent.maxJobs >= 1000 || ent.historyRetentionDays >= 90) entPlan = 'ANNUAL';
        else if (ent.maxJobs >= 500) entPlan = 'PRO';
        if (tierRank[entPlan] > tierRank[activePlan]) {
          activePlan = entPlan;
        }
      }

      const planKey = normalizePlanId(activePlan);
      const planDef = settings.plans[planKey] || settings.plans.free;

      const quotas: PlanQuotas = {
        maxJobs: ent?.maxJobs ?? planDef.quotas.maxJobs,
        minIntervalSeconds: ent?.minIntervalSeconds ?? planDef.quotas.minIntervalSeconds,
        historyRetentionDays: ent?.historyRetentionDays ?? planDef.quotas.historyRetentionDays,
        maxNotificationChannels: planDef.quotas.maxNotificationChannels,
        maxStatusPages: planDef.quotas.maxStatusPages,
        maxMonthlyEmails: planDef.quotas.maxMonthlyEmails,
        maxApiKeys: planDef.quotas.maxApiKeys,
        maxTeamMembers: planDef.quotas.maxTeamMembers,
        timeoutMs: planDef.quotas.timeoutMs,
      };

      return {
        plan: activePlan,
        maxJobs: quotas.maxJobs,
        minIntervalSeconds: quotas.minIntervalSeconds,
        historyRetentionDays: quotas.historyRetentionDays,
        maxNotificationChannels: quotas.maxNotificationChannels,
        maxStatusPages: quotas.maxStatusPages,
        maxMonthlyEmails: quotas.maxMonthlyEmails,
        maxApiKeys: quotas.maxApiKeys,
        maxTeamMembers: quotas.maxTeamMembers,
        timeoutMs: quotas.timeoutMs,
        customHeaders: planDef.features.customHeaders,
        webhookAlerts: planDef.features.webhookAlerts,
        priorityQueue: planDef.features.priorityQueue,
        autoRetries: planDef.features.autoRetries,
        exportLogs: planDef.features.exportLogs,
        customDomainStatus: planDef.features.customDomainStatus,
        dedicatedWorker: planDef.features.dedicatedWorker,
        siemIntegration: planDef.features.siemIntegration,
        slaGuarantee: planDef.features.slaGuarantee,
        apiAccess: planDef.features.apiAccess,
        customSmtp: planDef.features.customSmtp,
        taxInvoicing: planDef.features.taxInvoicing,
        features: planDef.features,
        quotas,
      };
    } catch (err: any) {
      this.logger.warn(`Failed to resolve dynamic entitlements, falling back to default FREE: ${err.message}`);
      const freeDef = DEFAULT_PLANS_AND_PRICING.plans.free;
      return {
        plan: 'FREE',
        ...freeDef.quotas,
        ...freeDef.features,
        features: freeDef.features,
        quotas: freeDef.quotas,
      };
    }
  }

  /**
   * Enforce max jobs per organization
   */
  async assertCanCreateJob(organizationId: string): Promise<void> {
    const caps = await this.getCapabilities(organizationId);

    const [jobCount] = await db
      .select({ value: count() })
      .from(cronJobs)
      .where(eq(cronJobs.organizationId, organizationId));

    const currentCount = jobCount?.value ? Number(jobCount.value) : 0;
    if (currentCount >= caps.maxJobs) {
      throw new ForbiddenException(
        `Job limit reached for ${caps.plan} tier (${currentCount}/${caps.maxJobs} active jobs). Upgrade plan in settings to increase active job limits.`
      );
    }
  }

  /**
   * Enforce minimum schedule interval
   */
  async assertCanSetInterval(organizationId: string, intervalSeconds: number): Promise<void> {
    const caps = await this.getCapabilities(organizationId);

    if (intervalSeconds < caps.minIntervalSeconds) {
      throw new ForbiddenException(
        `Your ${caps.plan} plan allows a minimum execution interval of ${caps.minIntervalSeconds}s (requested: ${intervalSeconds}s). Upgrade plan to unlock faster execution intervals.`
      );
    }
  }

  /**
   * Enforce notification channels limits
   */
  async assertCanCreateNotificationChannel(organizationId: string): Promise<void> {
    const caps = await this.getCapabilities(organizationId);

    const [channelCount] = await db
      .select({ value: count() })
      .from(notificationChannels)
      .where(eq(notificationChannels.organizationId, organizationId));

    const currentCount = channelCount?.value ? Number(channelCount.value) : 0;
    if (currentCount >= caps.maxNotificationChannels) {
      throw new ForbiddenException(
        `Notification channels limit reached for ${caps.plan} tier (${currentCount}/${caps.maxNotificationChannels}). Upgrade plan to add more alert channels.`
      );
    }
  }

  /**
   * Enforce status page limits
   */
  async assertCanCreateStatusPage(organizationId: string): Promise<void> {
    const caps = await this.getCapabilities(organizationId);

    const [pageCount] = await db
      .select({ value: count() })
      .from(statusPages)
      .where(eq(statusPages.organizationId, organizationId));

    const currentCount = pageCount?.value ? Number(pageCount.value) : 0;
    if (currentCount >= caps.maxStatusPages) {
      throw new ForbiddenException(
        `Status page limit reached for ${caps.plan} tier (${currentCount}/${caps.maxStatusPages}). Upgrade plan to host more status pages.`
      );
    }
  }

  /**
   * Enforce email dispatch quota and feature availability
   */
  async assertCanSendEmail(organizationId: string): Promise<void> {
    const caps = await this.getCapabilities(organizationId);

    if (!isPaidPlan(caps.plan) && !caps.webhookAlerts && !caps.customSmtp && caps.maxMonthlyEmails <= 0) {
      throw new ForbiddenException(
        `Email alerts are disabled on your current ${caps.plan} plan. Please upgrade to Pro or Annual to enable alert dispatching.`
      );
    }

    const currentUsage = await this.getMonthlyEmailCount(organizationId);
    if (currentUsage >= caps.maxMonthlyEmails) {
      throw new ForbiddenException(
        `Monthly email quota reached for ${caps.plan} tier (${currentUsage}/${caps.maxMonthlyEmails} emails sent this month). Upgrade your plan to increase email quotas.`
      );
    }
  }

  /**
   * Enforce specific feature flag toggle
   */
  async assertCanUseFeature(organizationId: string, feature: keyof PlanFeatures): Promise<void> {
    const caps = await this.getCapabilities(organizationId);
    if (!caps.features[feature]) {
      throw new ForbiddenException(
        `Feature '${String(feature)}' is not enabled on your current ${caps.plan} plan. Upgrade to unlock this feature.`
      );
    }
  }
}
