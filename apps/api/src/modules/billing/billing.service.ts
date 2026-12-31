import { Injectable, Logger, BadRequestException, NotFoundException, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { db, subscriptions, gumroadAccounts, gumroadSyncLogs, organizations, entitlements, users } from '@cron-saas/database';
import { eq, and, desc, count } from 'drizzle-orm';
import crypto from 'node:crypto';
import type { YoupiPaymentStatus, PaidPlanId } from '@cron-saas/shared';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { PlansPricingService, PlansAndPricingSettings, PricingConfig } from '../admin/plans-pricing.service';
import { CreateYoupiSessionDto } from './dto/create-youpi-session.dto';

export interface PublicPricingTier {
  id: string;
  name: string;
  priceMonthly: number;
  priceYearly: number;
  priceMonthlyInr?: number;
  priceYearlyInr?: number;
  currency: string;
  description: string;
  features: string[];
  highlight?: boolean;
  ctaText: string;
  checkoutUrl?: string;
  checkoutUrlAnnual?: string;
  checkoutUrlInMonthly?: string;
  checkoutUrlInAnnual?: string;
}

function cleanEnv(val?: string) {
  if (!val) return '';
  return val.replace(/^["']|["']$/g, '').trim();
}

function maskLicenseKey(key?: string | null): string {
  if (!key) return '—';
  const clean = key.trim();
  if (clean.length < 10) return '****';
  return `${clean.slice(0, 4)}-****-****-${clean.slice(-4)}`;
}

function maskEmail(email?: string | null): string {
  if (!email) return '—';
  const [user, domain] = email.split('@');
  if (!domain) return email;
  const maskedUser = user.length > 2 ? `${user[0]}***${user[user.length - 1]}` : `${user[0]}*`;
  return `${maskedUser}@${domain}`;
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly entitlementsService: EntitlementsService,
    private readonly plansPricingService: PlansPricingService,
  ) {}

  // Fallback in-memory dynamic settings if DB settings table is not present
  private runtimeConfig = {
    productId: cleanEnv(process.env.GUMROAD_PRODUCT_ID) || 'OdOoVIikKUjgEGHM8heD8g==',
    productPermalink: cleanEnv(process.env.GUMROAD_PRODUCT_PERMALINK) || 'https://samastcron.gumroad.com/l/cron-ultra',
    productIdAnnual: cleanEnv(process.env.GUMROAD_PRODUCT_ID_ANNUAL) || 'tNElkLdNPILrAwC2QsTvCQ==',
    productPermalinkAnnual: cleanEnv(process.env.GUMROAD_PRODUCT_PERMALINK_ANNUAL) || 'https://samastcron.gumroad.com/l/cron-ultra-annual',
    productIdInMonthly: cleanEnv(process.env.GUMROAD_PRODUCT_ID_IN_MONTHLY) || 'pJPiNAvUYpWyInGZbwd89w==',
    productPermalinkInMonthly: cleanEnv(process.env.GUMROAD_PRODUCT_PERMALINK_IN_MONTHLY) || 'https://samastcron.gumroad.com/l/cron-ultra-in-monthly',
    productIdInAnnual: cleanEnv(process.env.GUMROAD_PRODUCT_ID_IN_ANNUAL) || 'Ph98cw2wu7Q7DjVdyPkmvQ==',
    productPermalinkInAnnual: cleanEnv(process.env.GUMROAD_PRODUCT_PERMALINK_IN_ANNUAL) || 'https://samastcron.gumroad.com/l/cron-ultra-in-annual',
    webhookSecret: cleanEnv(process.env.GUMROAD_WEBHOOK_SECRET),
  };

  private readonly youpiConfig = {
    baseUrl: cleanEnv(process.env.YOUPI_BASE_URL).replace(/\/+$/, ''),
    merchantId: cleanEnv(process.env.YOUPI_MERCHANT_ID),
    apiKey: cleanEnv(process.env.YOUPI_API_KEY),
    webhookSecret: cleanEnv(process.env.YOUPI_WEBHOOK_SECRET),
  };

  isYoupiEnabled(): boolean {
    return Boolean(this.youpiConfig.baseUrl && this.youpiConfig.merchantId && this.youpiConfig.apiKey);
  }

  getBillingConfig() {
    const youpiEnabled = this.isYoupiEnabled();
    return {
      gumroad: { enabled: true },
      youpi: {
        enabled: youpiEnabled,
        currency: 'INR',
        feeLabel: 'UPI 0% Fee',
      },
      gateways: {
        gumroad: true,
        youpi: youpiEnabled,
      },
    };
  }

  /**
   * Return public pricing tier information and checkout links dynamically configured by admin
   */
  async getTiers(userEmail?: string): Promise<{
    tiers: PublicPricingTier[];
    pricing: PricingConfig;
    plans: PlansAndPricingSettings['plans'];
    productPermalink: string;
    productPermalinkAnnual: string;
    productPermalinkInMonthly: string;
    productPermalinkInAnnual: string;
    youpiEnabled: boolean;
    gateways: { gumroad: boolean; youpi: boolean };
  }> {
    const settings = await this.plansPricingService.getSettings();
    const p = settings.pricing;
    const plans = settings.plans;

    const emailParam = userEmail ? `?email=${encodeURIComponent(userEmail)}` : '';
    const checkoutUrl = `${p.permalinks?.usdMonthly || this.runtimeConfig.productPermalink}${emailParam}`;
    const checkoutUrlAnnual = `${p.permalinks?.usdAnnual || this.runtimeConfig.productPermalinkAnnual}${emailParam}`;
    const checkoutUrlInMonthly = `${p.permalinks?.inrMonthly || this.runtimeConfig.productPermalinkInMonthly}${emailParam}`;
    const checkoutUrlInAnnual = `${p.permalinks?.inrAnnual || this.runtimeConfig.productPermalinkInAnnual}${emailParam}`;

    const tiers: PublicPricingTier[] = [
      {
        id: 'free',
        name: plans.free.name,
        priceMonthly: 0,
        priceYearly: 0,
        priceMonthlyInr: 0,
        priceYearlyInr: 0,
        currency: 'USD',
        description: plans.free.description,
        features: [
          `${plans.free.quotas.maxJobs} Active Scheduled Jobs`,
          `${plans.free.quotas.minIntervalSeconds}s minimum execution interval`,
          `${plans.free.quotas.historyRetentionDays}-day run log & body retention`,
          `${plans.free.quotas.maxMonthlyEmails} monthly email alerts`,
          `${plans.free.quotas.maxNotificationChannels} alert notification channels`,
          `${plans.free.quotas.maxStatusPages} public status page`,
          'Standard shared worker pool',
        ],
        ctaText: 'Current Free Tier',
      },
      {
        id: 'pro',
        name: plans.pro.name,
        priceMonthly: p.usdMonthly,
        priceYearly: p.usdAnnual,
        priceMonthlyInr: p.inrMonthly,
        priceYearlyInr: p.inrAnnual,
        currency: 'USD',
        description: plans.pro.description,
        highlight: true,
        features: [
          `${plans.pro.quotas.maxJobs} Active Scheduled Jobs`,
          `${plans.pro.quotas.minIntervalSeconds}s precision cron intervals`,
          `${plans.pro.quotas.historyRetentionDays}-day full HTTP execution logs & headers`,
          `${plans.pro.quotas.maxMonthlyEmails.toLocaleString()} monthly email alerts`,
          `${plans.pro.quotas.maxNotificationChannels} alert notification channels`,
          `${plans.pro.quotas.maxStatusPages} branded public status pages`,
          'Smart Auto-Retries & Error Dispatcher',
          'Priority worker execution queue',
          'Instant License Key activation',
          'Email & Discord priority support',
        ],
        ctaText: 'Upgrade to Pro',
        checkoutUrl,
        checkoutUrlAnnual,
        checkoutUrlInMonthly,
        checkoutUrlInAnnual,
      },
      {
        id: 'annual',
        name: plans.annual.name,
        priceMonthly: Math.round(p.usdAnnual / 12),
        priceYearly: p.usdAnnual,
        priceMonthlyInr: Math.round(p.inrAnnual / 12),
        priceYearlyInr: p.inrAnnual,
        currency: 'USD',
        description: plans.annual.description,
        features: [
          `${plans.annual.quotas.maxJobs} Active Scheduled Jobs (2x Double Capacity)`,
          `${plans.annual.quotas.minIntervalSeconds}s ultra-precision cron intervals`,
          `${plans.annual.quotas.historyRetentionDays}-day extended execution logs`,
          `${plans.annual.quotas.maxMonthlyEmails.toLocaleString()} monthly email alerts`,
          'Unlimited Push, Webhook & Email Channels',
          'Custom Domain Status Pages',
          'Custom SMTP Server Support',
          'VIP Priority Queue & 24/7 Support',
        ],
        ctaText: 'Get Annual Pass',
        checkoutUrl: checkoutUrlAnnual,
        checkoutUrlAnnual,
        checkoutUrlInMonthly: checkoutUrlInAnnual,
        checkoutUrlInAnnual,
      },
      {
        id: 'enterprise',
        name: plans.enterprise.name,
        priceMonthly: -1,
        priceYearly: -1,
        currency: 'USD',
        description: plans.enterprise.description,
        features: [
          'Unlimited Active Scheduled Jobs',
          `${plans.enterprise.quotas.minIntervalSeconds}s real-time execution intervals`,
          `${plans.enterprise.quotas.historyRetentionDays}-day SOC2 & HIPAA audit logs`,
          'Dedicated VPC Isolated Worker Pool',
          '99.99% Uptime SLA Guarantee',
          'SIEM & Datadog Event Streaming',
          'B2B Tax Invoicing & Net-30 Terms',
          'Dedicated 24/7 Technical Account Manager',
        ],
        ctaText: 'Contact Enterprise',
      },
    ];

    const youpiEnabled = this.isYoupiEnabled();

    return {
      tiers,
      pricing: p,
      plans,
      productPermalink: checkoutUrl,
      productPermalinkAnnual: checkoutUrlAnnual,
      productPermalinkInMonthly: checkoutUrlInMonthly,
      productPermalinkInAnnual: checkoutUrlInAnnual,
      youpiEnabled,
      gateways: {
        gumroad: true,
        youpi: youpiEnabled,
      },
    };
  }

  /**
   * Fetch current user subscription state
   */
  async getUserSubscription(userId: string, organizationId: string) {
    let [sub] = await db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), eq(subscriptions.organizationId, organizationId)))
      .limit(1);

    if (!sub) {
      // Provision default FREE subscription record
      [sub] = await db
        .insert(subscriptions)
        .values({
          userId,
          organizationId,
          plan: 'FREE',
          billingStatus: 'ACTIVE',
        })
        .onConflictDoNothing()
        .returning();

      if (!sub) {
        const [existing] = await db
          .select()
          .from(subscriptions)
          .where(and(eq(subscriptions.userId, userId), eq(subscriptions.organizationId, organizationId)))
          .limit(1);
        sub = existing;
      }
    }

    let gumroadAcc: any = null;
    if (sub?.gumroadLicenseKey) {
      [gumroadAcc] = await db
        .select()
        .from(gumroadAccounts)
        .where(eq(gumroadAccounts.gumroadLicenseKey, sub.gumroadLicenseKey))
        .limit(1);
    }

    const capabilities = await this.entitlementsService.getCapabilities(organizationId);
    const activePlan = capabilities.plan || 'FREE';
    const isPro = activePlan !== 'FREE';
    const isGracePeriod = sub?.gumroadStatus === 'CANCELLED' && isPro;

    const planName =
      activePlan === 'ENTERPRISE'
        ? 'Enterprise Dedicated'
        : activePlan === 'ANNUAL'
        ? 'Annual Pass'
        : activePlan === 'PRO'
        ? 'Pro Platform'
        : 'Free Starter';

    return {
      plan: activePlan,
      planName,
      billingStatus: sub?.billingStatus || 'ACTIVE',
      gumroadStatus: sub?.gumroadStatus || null,
      isPro,
      isGracePeriod,
      subscribedSince: sub?.subscribedSince || null,
      expiresAt: sub?.expiresAt || null,
      lastSyncedAt: sub?.lastSyncedAt || null,
      licenseKeyMasked: maskLicenseKey(sub?.gumroadLicenseKey),
      hasLicenseKey: Boolean(sub?.gumroadLicenseKey),
      capabilities,
      account: gumroadAcc
        ? {
            productName: gumroadAcc.productName || 'Samast Cron Pro',
            purchaseEmailMasked: maskEmail(gumroadAcc.purchaseEmail),
            customerName: gumroadAcc.customerName || null,
            status: gumroadAcc.status,
            renewalDate: gumroadAcc.renewalDate,
            endedDate: gumroadAcc.endedDate,
            manageUrl: 'https://gumroad.com/library',
          }
        : null,
    };
  }

  /**
   * Flow B: Instant License Key Verification via Gumroad API v2
   */
  async verifyAndActivateLicense(userId: string, organizationId: string, rawLicenseKey: string) {
    const licenseKey = rawLicenseKey?.trim();
    if (!licenseKey) {
      throw new BadRequestException('License key cannot be empty');
    }

    // 1. Enforce 1-user license lock in database
    const [existingAccount] = await db
      .select()
      .from(gumroadAccounts)
      .where(eq(gumroadAccounts.gumroadLicenseKey, licenseKey))
      .limit(1);

    if (existingAccount && existingAccount.userId !== userId) {
      throw new BadRequestException('This license key is already claimed by another user account.');
    }

    // 2. Call Gumroad API v2
    const verifyUrl = 'https://api.gumroad.com/v2/licenses/verify';
    const bodyParams = new URLSearchParams({
      license_key: licenseKey,
      increment_uses_count: 'false',
    });

    let gumroadRes: any;
    try {
      const res = await fetch(verifyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: bodyParams.toString(),
        signal: AbortSignal.timeout(12000),
      });
      gumroadRes = (await res.json().catch(() => ({}))) as any;
    } catch (err: any) {
      this.logger.error(`Gumroad license verify network error: ${err.message}`);
      throw new BadRequestException(`Failed to connect to Gumroad license verification service: ${err.message}`);
    }

    if (!gumroadRes || gumroadRes.success !== true || !gumroadRes.purchase) {
      const errorMsg = gumroadRes?.message || 'Invalid or non-existent Gumroad license key';
      await db.insert(gumroadSyncLogs).values({
        userId,
        eventType: 'LICENSE_VERIFY',
        status: 'FAILED',
        licenseKey: maskLicenseKey(licenseKey),
        details: gumroadRes || {},
        errorMessage: errorMsg,
      });
      throw new BadRequestException(errorMsg);
    }

    const purchase = gumroadRes.purchase;

    // 3. Subscription State Machine & Business Rules
    const isRefunded = Boolean(purchase.refunded || purchase.chargebacked);
    const isEnded = Boolean(purchase.ended || (purchase.subscription_ended_at && new Date(purchase.subscription_ended_at) < new Date()));
    const isCancelled = Boolean(purchase.subscription_cancelled_at);

    // Active status logic: user cancelled auto-renew but still has active grace period until ended_at
    const isPro = !isRefunded && !isEnded;
    const status = isRefunded ? 'REFUNDED' : isEnded ? 'EXPIRED' : isCancelled ? 'CANCELLED' : 'ACTIVE';

    const purchaseDate = purchase.created_at ? new Date(purchase.created_at) : new Date();
    const renewalDate = purchase.subscription_failed_at ? null : purchase.subscription_ended_at ? new Date(purchase.subscription_ended_at) : null;
    const cancellationDate = purchase.subscription_cancelled_at ? new Date(purchase.subscription_cancelled_at) : null;
    const endedDate = purchase.subscription_ended_at ? new Date(purchase.subscription_ended_at) : null;

    // 4. Upsert GumroadAccount
    let accountId: string;
    if (existingAccount) {
      const [updated] = await db
        .update(gumroadAccounts)
        .set({
          userId,
          organizationId,
          gumroadProductId: purchase.product_id || this.runtimeConfig.productId || null,
          gumroadSubscriptionId: purchase.subscription_id || purchase.sale_id || null,
          purchaseEmail: purchase.email ? purchase.email.toLowerCase() : existingAccount.purchaseEmail,
          customerName: purchase.full_name || null,
          productName: purchase.product_name || 'Samast Cron Pro',
          permalink: purchase.permalink || null,
          priceCents: purchase.price || 0,
          status,
          purchaseDate,
          renewalDate,
          cancellationDate,
          endedDate,
          lastSyncedAt: new Date(),
          rawPayload: gumroadRes,
          updatedAt: new Date(),
        })
        .where(eq(gumroadAccounts.id, existingAccount.id))
        .returning();
      accountId = updated.id;
    } else {
      const [created] = await db
        .insert(gumroadAccounts)
        .values({
          userId,
          organizationId,
          gumroadProductId: purchase.product_id || this.runtimeConfig.productId || null,
          gumroadSubscriptionId: purchase.subscription_id || purchase.sale_id || null,
          gumroadLicenseKey: licenseKey,
          purchaseEmail: purchase.email ? purchase.email.toLowerCase() : null,
          customerName: purchase.full_name || null,
          productName: purchase.product_name || 'Samast Cron Pro',
          permalink: purchase.permalink || null,
          priceCents: purchase.price || 0,
          status,
          purchaseDate,
          renewalDate,
          cancellationDate,
          endedDate,
          lastSyncedAt: new Date(),
          rawPayload: gumroadRes,
        })
        .returning();
      accountId = created.id;
    }

    // 5. Upsert Subscriptions
    const [existingSub] = await db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), eq(subscriptions.organizationId, organizationId)))
      .limit(1);

    if (existingSub) {
      await db
        .update(subscriptions)
        .set({
          plan: isPro ? 'PRO' : 'FREE',
          billingStatus: isPro ? 'ACTIVE' : 'EXPIRED',
          gumroadAccountId: accountId,
          gumroadProductId: purchase.product_id || null,
          gumroadSubscriptionId: purchase.subscription_id || purchase.sale_id || null,
          gumroadLicenseKey: licenseKey,
          gumroadStatus: status,
          subscribedSince: purchaseDate,
          expiresAt: endedDate,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.id, existingSub.id));
    } else {
      await db.insert(subscriptions).values({
        userId,
        organizationId,
        plan: isPro ? 'PRO' : 'FREE',
        billingStatus: isPro ? 'ACTIVE' : 'EXPIRED',
        gumroadAccountId: accountId,
        gumroadProductId: purchase.product_id || null,
        gumroadSubscriptionId: purchase.subscription_id || purchase.sale_id || null,
        gumroadLicenseKey: licenseKey,
        gumroadStatus: status,
        subscribedSince: purchaseDate,
        expiresAt: endedDate,
        lastSyncedAt: new Date(),
      });
    }

    // 6. Update Organization Plan & Entitlements
    await db
      .update(organizations)
      .set({ planId: isPro ? 'pro' : 'free', updatedAt: new Date() })
      .where(eq(organizations.id, organizationId));

    // 6. Update Organization Plan & Entitlements (Annual plans receive 1,000 jobs, 5s intervals, 90d retention)
    const isAnnual = Boolean(
      purchase.product_id === this.runtimeConfig.productIdAnnual ||
      purchase.product_id === this.runtimeConfig.productIdInAnnual ||
      (purchase.price && purchase.price >= 2500) ||
      (purchase.product_name && purchase.product_name.toLowerCase().includes('annual'))
    );

    const maxJobs = !isPro ? 5 : isAnnual ? 1000 : 500;
    const minIntervalSeconds = !isPro ? 60 : isAnnual ? 5 : 10;
    const historyRetentionDays = !isPro ? 3 : isAnnual ? 90 : 30;

    await db
      .update(organizations)
      .set({ planId: isPro ? 'pro' : 'free', updatedAt: new Date() })
      .where(eq(organizations.id, organizationId));

    // Update entitlements table limits
    await db
      .insert(entitlements)
      .values({
        organizationId,
        maxJobs,
        minIntervalSeconds,
        historyRetentionDays,
        customHeaders: true,
        webhookAlerts: true,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: entitlements.organizationId,
        set: {
          maxJobs,
          minIntervalSeconds,
          historyRetentionDays,
          updatedAt: new Date(),
        },
      });

    // 7. Write Audit Log
    await db.insert(gumroadSyncLogs).values({
      userId,
      eventType: 'LICENSE_VERIFY',
      status: 'SUCCESS',
      gumroadSubscriptionId: purchase.subscription_id || purchase.sale_id || null,
      licenseKey: maskLicenseKey(licenseKey),
      details: {
        buyerEmail: maskEmail(purchase.email),
        plan: isPro ? 'PRO' : 'FREE',
        isAnnual,
        maxJobs,
        status,
        productName: purchase.product_name,
      },
    });

    this.logger.log(`✓ License verified for user ${userId}: plan=${isPro ? 'PRO' : 'FREE'} isAnnual=${isAnnual} status=${status}`);

    const successMessage = isAnnual
      ? '🚀 Pro Annual Power Pass activated! 1,000 active schedules, 5-second precision, and 90 days log retention unlocked.'
      : '⚡ Pro plan activated successfully! High-frequency cron and 500 schedules unlocked.';

    return {
      success: true,
      plan: isPro ? 'PRO' : 'FREE',
      status,
      message: isPro ? successMessage : 'License verified, but subscription is currently inactive.',
      licenseKeyMasked: maskLicenseKey(licenseKey),
      isGracePeriod: isCancelled && isPro,
    };
  }

  /**
   * Re-sync subscription with Gumroad API
   */
  async syncSubscription(userId: string, organizationId: string) {
    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), eq(subscriptions.organizationId, organizationId)))
      .limit(1);

    if (!sub || !sub.gumroadLicenseKey) {
      return {
        success: true,
        plan: 'FREE',
        message: 'No Gumroad license key found for this account.',
      };
    }

    return await this.verifyAndActivateLicense(userId, organizationId, sub.gumroadLicenseKey);
  }

  /**
   * Flow A: Webhook Ingestion Engine (`/api/v1/webhooks/gumroad`)
   */
  async handleWebhook(payload: any, rawBody?: string, signature?: string) {
    const secret = this.runtimeConfig.webhookSecret;

    // Fail-closed HMAC signature check when secret is configured
    if (secret) {
      if (!signature || !rawBody) {
        this.logger.warn('Gumroad webhook rejected: missing signature or rawBody');
        throw new UnauthorizedException('Missing webhook signature or raw body');
      }

      const expectedSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(expectedSig, 'utf8');

      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        this.logger.warn('Gumroad webhook signature mismatch');
        throw new UnauthorizedException('Invalid webhook signature');
      }
    }

    const resourceName = (payload?.resource_name || payload?.event || '').toLowerCase();
    const licenseKey = payload?.license_key || payload?.license_key_id || null;
    const email = (payload?.email || payload?.buyer_email || '').toLowerCase().trim();
    const subscriptionId = payload?.subscription_id || payload?.sale_id || null;

    this.logger.log(`Received Gumroad webhook: event=${resourceName} email=${email} subId=${subscriptionId}`);

    // Map Gumroad event to status
    let status = 'ACTIVE';
    let isPro = false;

    switch (resourceName) {
      case 'sale':
      case 'subscription_updated':
      case 'subscription_restarted':
        status = 'ACTIVE';
        isPro = true;
        break;
      case 'subscription_cancelled':
        status = 'CANCELLED';
        // Grace period: keep Pro active until current period ends
        isPro = true;
        break;
      case 'subscription_ended':
      case 'subscription_ended_failed':
      case 'ended_failed':
        status = 'EXPIRED';
        isPro = false;
        break;
      case 'refund':
      case 'dispute':
        status = 'REFUNDED';
        isPro = false;
        break;
      default:
        this.logger.warn(`Ignoring unknown Gumroad webhook event: ${resourceName || '(empty)'}`);
        await db.insert(gumroadSyncLogs).values({
          userId: null,
          eventType: 'WEBHOOK',
          status: 'IGNORED',
          gumroadSubscriptionId: subscriptionId,
          licenseKey: licenseKey ? maskLicenseKey(licenseKey) : null,
          details: {
            event: resourceName,
            buyerEmail: maskEmail(email),
            reason: 'Unknown or unhandled Gumroad event',
          },
        });
        return { success: true, status: 'IGNORED' };
    }

    // 1. Identify User
    let matchedUserId: string | null = null;
    let matchedOrgId: string | null = null;

    if (licenseKey) {
      const [acc] = await db
        .select({ userId: gumroadAccounts.userId, orgId: gumroadAccounts.organizationId })
        .from(gumroadAccounts)
        .where(eq(gumroadAccounts.gumroadLicenseKey, licenseKey))
        .limit(1);

      if (acc) {
        matchedUserId = acc.userId;
        matchedOrgId = acc.orgId || null;
      }
    }

    if (!matchedUserId && email) {
      const [u] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (u) {
        matchedUserId = u.id;
        const [org] = await db
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.ownerId, u.id))
          .limit(1);
        matchedOrgId = org?.id || null;
      }
    }

    // Write audit log
    await db.insert(gumroadSyncLogs).values({
      userId: matchedUserId,
      eventType: 'WEBHOOK',
      status: matchedUserId ? 'SUCCESS' : 'IGNORED',
      gumroadSubscriptionId: subscriptionId,
      licenseKey: licenseKey ? maskLicenseKey(licenseKey) : null,
      details: {
        event: resourceName,
        buyerEmail: maskEmail(email),
        plan: isPro ? 'PRO' : 'FREE',
        status,
        hasMatchedUser: Boolean(matchedUserId),
      },
    });

    // If user matched, update state
    if (matchedUserId && matchedOrgId) {
      const [sub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, matchedUserId))
        .limit(1);

      if (sub) {
        await db
          .update(subscriptions)
          .set({
            plan: isPro ? 'PRO' : 'FREE',
            billingStatus: isPro ? 'ACTIVE' : 'EXPIRED',
            gumroadStatus: status,
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(subscriptions.id, sub.id));
      }

      await db
        .update(organizations)
        .set({ planId: isPro ? 'pro' : 'free', updatedAt: new Date() })
        .where(eq(organizations.id, matchedOrgId));

      await db
        .update(entitlements)
        .set({
          maxJobs: isPro ? 500 : 5,
          minIntervalSeconds: isPro ? 10 : 60,
          historyRetentionDays: isPro ? 30 : 3,
          updatedAt: new Date(),
        })
        .where(eq(entitlements.organizationId, matchedOrgId));
    }

    return { success: true, status: 'PROCESSED' };
  }

  /**
   * Admin Hub: Metrics and Audit logs
   */
  async getAdminData() {
    const [totalSubscribersRes] = await db.select({ value: count() }).from(subscriptions);
    const [activeProRes] = await db
      .select({ value: count() })
      .from(subscriptions)
      .where(eq(subscriptions.plan, 'PRO'));

    const [cancelledRes] = await db
      .select({ value: count() })
      .from(subscriptions)
      .where(eq(subscriptions.gumroadStatus, 'CANCELLED'));

    const [expiredRes] = await db
      .select({ value: count() })
      .from(subscriptions)
      .where(eq(subscriptions.gumroadStatus, 'EXPIRED'));

    const recentLogs = await db
      .select()
      .from(gumroadSyncLogs)
      .orderBy(desc(gumroadSyncLogs.createdAt))
      .limit(50);

    const recentAccounts = await db
      .select({
        id: gumroadAccounts.id,
        purchaseEmail: gumroadAccounts.purchaseEmail,
        customerName: gumroadAccounts.customerName,
        productName: gumroadAccounts.productName,
        status: gumroadAccounts.status,
        licenseKey: gumroadAccounts.gumroadLicenseKey,
        purchaseDate: gumroadAccounts.purchaseDate,
        lastSyncedAt: gumroadAccounts.lastSyncedAt,
      })
      .from(gumroadAccounts)
      .orderBy(desc(gumroadAccounts.createdAt))
      .limit(20);

    const activeProCount = activeProRes?.value ? Number(activeProRes.value) : 0;
    const estimatedMrr = activeProCount * 19; // $19 / mo per Pro subscriber

    return {
      metrics: {
        totalSubscribers: totalSubscribersRes?.value ? Number(totalSubscribersRes.value) : 0,
        activePro: activeProCount,
        cancelledGracePeriod: cancelledRes?.value ? Number(cancelledRes.value) : 0,
        expired: expiredRes?.value ? Number(expiredRes.value) : 0,
        estimatedMrr,
      },
      config: {
        productId: this.runtimeConfig.productId || 'Not set (optional)',
        productPermalink: this.runtimeConfig.productPermalink,
        webhookSecretConfigured: Boolean(this.runtimeConfig.webhookSecret),
      },
      recentLogs,
      recentAccounts: recentAccounts.map((acc) => ({
        ...acc,
        licenseKey: maskLicenseKey(acc.licenseKey),
        purchaseEmail: maskEmail(acc.purchaseEmail),
      })),
    };
  }

  /**
   * Update configuration dynamically from Admin dashboard
   */
  updateConfig(data: { productId?: string; productPermalink?: string; webhookSecret?: string }) {
    if (data.productId !== undefined) this.runtimeConfig.productId = data.productId.trim();
    if (data.productPermalink !== undefined) this.runtimeConfig.productPermalink = data.productPermalink.trim();
    if (data.webhookSecret !== undefined) this.runtimeConfig.webhookSecret = data.webhookSecret.trim();

    return {
      success: true,
      message: 'Gumroad configuration updated successfully',
      config: {
        productId: this.runtimeConfig.productId,
        productPermalink: this.runtimeConfig.productPermalink,
        webhookSecretConfigured: Boolean(this.runtimeConfig.webhookSecret),
      },
    };
  }

  // ── YouPI-PG Payment Gateway ───────────────────────────────────────────────

  private mapYoupiStatus(rawStatus?: string): YoupiPaymentStatus {
    const s = (rawStatus || '').toUpperCase();
    if (s === 'SUCCESS' || s === 'OBSERVED_SUCCESS' || s === 'RECONCILED') return 'completed';
    if (s === 'FAILED' || s === 'CANCELLED') return 'failed';
    if (s === 'EXPIRED') return 'expired';
    return 'pending';
  }

  private verifyYoupiHmac(message: string, secret: string, providedHeader: string): boolean {
    const normalized = providedHeader.startsWith('sha256=')
      ? providedHeader.slice('sha256='.length).trim()
      : providedHeader.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
      return false;
    }
    const expectedHex = crypto.createHmac('sha256', secret).update(message).digest('hex');
    const providedBuf = Buffer.from(normalized, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    return providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
  }

  /**
   * Idempotently upgrade organization plan, subscription, and entitlements for a completed YouPI-PG payment.
   */
  private async activateYoupiPlanIdempotently(
    userId: string,
    organizationId: string,
    planId: 'pro' | 'annual',
    paymentId: string,
    orderId?: string | null,
    completedAt?: string | null,
  ) {
    const settings = await this.plansPricingService.getSettings();
    const planDef = settings.plans[planId] || settings.plans.pro;
    const dbPlan = planId === 'annual' ? 'ANNUAL' : 'PRO';
    const paidAt = completedAt ? new Date(completedAt) : new Date();
    const durationDays = planId === 'annual' ? 365 : 30;
    const expiresAt = new Date(paidAt.getTime() + durationDays * 24 * 60 * 60 * 1000);

    await db.transaction(async (tx) => {
      const [existingSub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.organizationId, organizationId))
        .limit(1);

      if (existingSub) {
        await tx
          .update(subscriptions)
          .set({
            plan: dbPlan,
            billingStatus: 'ACTIVE',
            gumroadProductId: `youpi:${planId}`,
            gumroadSubscriptionId: paymentId,
            gumroadStatus: null,
            subscribedSince: paidAt,
            expiresAt,
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(subscriptions.id, existingSub.id));
      } else {
        await tx.insert(subscriptions).values({
          userId,
          organizationId,
          plan: dbPlan,
          billingStatus: 'ACTIVE',
          gumroadProductId: `youpi:${planId}`,
          gumroadSubscriptionId: paymentId,
          subscribedSince: paidAt,
          expiresAt,
          lastSyncedAt: new Date(),
        });
      }

      await tx
        .update(organizations)
        .set({ planId, updatedAt: new Date() })
        .where(eq(organizations.id, organizationId));

      await tx
        .insert(entitlements)
        .values({
          organizationId,
          maxJobs: planDef.quotas.maxJobs,
          minIntervalSeconds: planDef.quotas.minIntervalSeconds,
          historyRetentionDays: planDef.quotas.historyRetentionDays,
          customHeaders: planDef.features.customHeaders,
          webhookAlerts: planDef.features.webhookAlerts,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: entitlements.organizationId,
          set: {
            maxJobs: planDef.quotas.maxJobs,
            minIntervalSeconds: planDef.quotas.minIntervalSeconds,
            historyRetentionDays: planDef.quotas.historyRetentionDays,
            customHeaders: planDef.features.customHeaders,
            webhookAlerts: planDef.features.webhookAlerts,
            updatedAt: new Date(),
          },
        });
    });

    this.logger.log(`✓ YouPI-PG activated ${dbPlan} for org=${organizationId} paymentId=${paymentId} orderId=${orderId || '-'}`);
  }

  /**
   * Create a YouPI-PG payment session (`POST /api/v1/payments`) for Pro or Annual plan.
   */
  async createYoupiSession(userId: string, organizationId: string, dto: CreateYoupiSessionDto) {
    if (!this.isYoupiEnabled()) {
      throw new BadRequestException('YouPI-PG payment gateway is not configured on this server.');
    }

    const settings = await this.plansPricingService.getSettings();
    const amountInr = dto.planId === 'annual' ? settings.pricing.inrAnnual : settings.pricing.inrMonthly;
    if (!Number.isFinite(amountInr) || amountInr <= 0) {
      throw new BadRequestException(`Invalid INR price configured for plan ${dto.planId}`);
    }

    const [user] = await db
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const orgSlug = organizationId.replace(/-/g, '').slice(0, 12);
    const orderId = `cron_${orgSlug}_${dto.planId}_${Date.now()}`;
    const frontendBase = cleanEnv(process.env.FRONTEND_URL).replace(/\/+$/, '') || 'http://localhost:5173';
    const returnUrl = dto.returnUrl || `${frontendBase}/billing?youpi=return`;
    const method = dto.method || 'UPI';

    const requestBody = {
      orderId,
      amount: amountInr.toFixed(2),
      currency: 'INR',
      method,
      returnUrl,
      customer: user
        ? {
            name: user.name || undefined,
            email: user.email || undefined,
          }
        : undefined,
      description: `Samast Cron ${dto.planId === 'annual' ? 'Annual VIP Pass' : 'Pro Platform'}`,
      metadata: {
        userId,
        organizationId,
        planId: dto.planId,
      },
    };

    let data: any;
    try {
      const res = await fetch(`${this.youpiConfig.baseUrl}/api/v1/payments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Merchant-Id': this.youpiConfig.merchantId,
          'X-Merchant-Key': this.youpiConfig.apiKey,
          'Idempotency-Key': orderId,
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(15000),
      });
      data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        const msg = data?.message || data?.error || `YouPI-PG returned HTTP ${res.status}`;
        throw new BadRequestException(msg);
      }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.error(`YouPI-PG create session error: ${err.message}`);
      throw new BadRequestException(`Failed to connect to YouPI-PG: ${err.message}`);
    }

    await db.insert(gumroadSyncLogs).values({
      userId,
      eventType: 'YOUPI_SESSION',
      status: 'PENDING',
      gumroadSubscriptionId: data.paymentId || null,
      licenseKey: data.orderId || orderId,
      details: {
        gateway: 'youpi',
        userId,
        organizationId,
        planId: dto.planId,
        paymentId: data.paymentId,
        orderId: data.orderId || orderId,
        amount: data.amount,
        currency: data.currency || 'INR',
        status: data.status,
        checkoutUrl: data.checkoutUrl,
      },
    });

    return {
      sessionId: data.paymentId,
      paymentId: data.paymentId,
      orderId: data.orderId || orderId,
      checkoutUrl: data.checkoutUrl,
      amount: Number(data.amount ?? amountInr),
      currency: data.currency || 'INR',
      planId: dto.planId as PaidPlanId,
      status: this.mapYoupiStatus(data.status),
      rawStatus: data.status,
      queuePosition: data.queuePosition ?? null,
    };
  }

  /**
   * Check YouPI-PG payment status (`GET /api/v1/payments/:id`) and idempotently activate plan on completion.
   */
  async getYoupiPaymentStatus(userId: string, organizationId: string, paymentId: string) {
    if (!this.isYoupiEnabled()) {
      throw new BadRequestException('YouPI-PG payment gateway is not configured on this server.');
    }

    let data: any;
    try {
      const res = await fetch(`${this.youpiConfig.baseUrl}/api/v1/payments/${encodeURIComponent(paymentId)}`, {
        method: 'GET',
        headers: {
          'X-Merchant-Id': this.youpiConfig.merchantId,
          'X-Merchant-Key': this.youpiConfig.apiKey,
        },
        signal: AbortSignal.timeout(12000),
      });
      data = (await res.json().catch(() => ({}))) as any;
      if (res.status === 404) {
        throw new NotFoundException('YouPI-PG payment session not found');
      }
      if (!res.ok) {
        throw new BadRequestException(data?.message || data?.error || `YouPI-PG status error (${res.status})`);
      }
    } catch (err: any) {
      if (err instanceof NotFoundException || err instanceof BadRequestException) throw err;
      this.logger.error(`YouPI-PG status check error: ${err.message}`);
      throw new BadRequestException(`Failed to fetch YouPI-PG payment status: ${err.message}`);
    }

    const meta = data?.metadata || {};
    let sessionOrgId: string | undefined = meta.organizationId;
    let sessionUserId: string | undefined = meta.userId;
    let planId: 'pro' | 'annual' | undefined =
      meta.planId === 'pro' || meta.planId === 'annual' ? meta.planId : undefined;

    if (!sessionOrgId || !planId) {
      const [sessionLog] = await db
        .select()
        .from(gumroadSyncLogs)
        .where(
          and(
            eq(gumroadSyncLogs.eventType, 'YOUPI_SESSION'),
            eq(gumroadSyncLogs.gumroadSubscriptionId, paymentId),
          ),
        )
        .limit(1);

      const details = (sessionLog?.details || {}) as Record<string, any>;
      sessionOrgId = sessionOrgId || details.organizationId;
      sessionUserId = sessionUserId || details.userId || sessionLog?.userId || undefined;
      if (!planId && (details.planId === 'pro' || details.planId === 'annual')) {
        planId = details.planId;
      }
    }

    if (sessionOrgId && sessionOrgId !== organizationId) {
      throw new ForbiddenException('You do not have access to this payment session.');
    }

    const mappedStatus = this.mapYoupiStatus(data.status);
    let activated = false;

    if (mappedStatus === 'completed' && planId) {
      await this.activateYoupiPlanIdempotently(
        sessionUserId || userId,
        organizationId,
        planId,
        data.paymentId || paymentId,
        data.orderId,
        data.completedAt,
      );
      activated = true;
    }

    return {
      sessionId: data.paymentId || paymentId,
      paymentId: data.paymentId || paymentId,
      orderId: data.orderId,
      status: mappedStatus,
      rawStatus: data.status,
      settlementState: data.settlementState,
      planId,
      paidAt: data.completedAt || undefined,
      activated,
    };
  }

  /**
   * Ingest signed inbound YouPI-PG webhooks (`/api/v1/webhooks/youpi`).
   * Fails closed (401) if webhook secret, rawBody, or HMAC signature is missing or invalid.
   */
  async handleYoupiWebhook(
    payload: any,
    rawBody: string | undefined,
    headers: {
      event?: string;
      signature?: string;
      signatureV2?: string;
      deliveryId?: string;
      timestamp?: string;
    },
  ) {
    const secret = this.youpiConfig.webhookSecret;
    if (!secret) {
      this.logger.warn('YouPI-PG webhook rejected: YOUPI_WEBHOOK_SECRET is not configured');
      throw new UnauthorizedException('YouPI-PG webhook secret is not configured');
    }

    if (!rawBody) {
      this.logger.warn('YouPI-PG webhook rejected: missing rawBody');
      throw new UnauthorizedException('Missing raw webhook body');
    }

    const { signature, signatureV2, timestamp } = headers;
    if (!signature && !signatureV2) {
      this.logger.warn('YouPI-PG webhook rejected: missing signature headers');
      throw new UnauthorizedException('Missing webhook signature');
    }

    if (signatureV2) {
      if (!timestamp) {
        throw new UnauthorizedException('Missing X-Gateway-Timestamp for v2 signature');
      }
      const tsMs = Number(timestamp);
      if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 7200000) {
        throw new UnauthorizedException('Stale or invalid X-Gateway-Timestamp');
      }
      if (payload?.timestamp !== undefined && Number(payload.timestamp) !== tsMs) {
        throw new UnauthorizedException('Webhook timestamp mismatch');
      }
      if (!this.verifyYoupiHmac(`${timestamp}.${rawBody}`, secret, signatureV2)) {
        this.logger.warn('YouPI-PG webhook v2 signature mismatch');
        throw new UnauthorizedException('Invalid webhook v2 signature');
      }
    }

    if (signature && !this.verifyYoupiHmac(rawBody, secret, signature)) {
      this.logger.warn('YouPI-PG webhook v1 signature mismatch');
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const event = (headers.event || payload?.event || '').toLowerCase().trim();
    const deliveryId = headers.deliveryId || payload?.deliveryId || null;
    const paymentId: string | null = payload?.paymentId || null;
    const orderId: string | null = payload?.orderId || null;

    // Deduplicate by deliveryId or (paymentId + event)
    if (deliveryId) {
      const [existingDelivery] = await db
        .select({ id: gumroadSyncLogs.id })
        .from(gumroadSyncLogs)
        .where(
          and(
            eq(gumroadSyncLogs.eventType, 'YOUPI_WEBHOOK'),
            eq(gumroadSyncLogs.status, 'SUCCESS'),
            eq(gumroadSyncLogs.licenseKey, deliveryId),
          ),
        )
        .limit(1);

      if (existingDelivery) {
        return { success: true, status: 'ALREADY_PROCESSED' };
      }
    }

    const successEvents = new Set([
      'payment.succeeded',
      'payment.completed',
      'payment.reconciled',
      'payment.observed_success',
      'payment.success',
      'success',
      'reconciled',
      'observed_success',
    ]);
    const failureEvents = new Set([
      'payment.failed',
      'payment.cancelled',
      'payment.expired',
      'failed',
      'cancelled',
      'expired',
    ]);

    if (!successEvents.has(event)) {
      const logStatus = failureEvents.has(event) ? 'FAILED' : 'IGNORED';
      await db.insert(gumroadSyncLogs).values({
        userId: null,
        eventType: 'YOUPI_WEBHOOK',
        status: logStatus,
        gumroadSubscriptionId: paymentId,
        licenseKey: deliveryId || orderId,
        details: {
          gateway: 'youpi',
          event,
          paymentId,
          orderId,
          settlementState: payload?.settlementState,
        },
      });
      return { success: true, status: logStatus };
    }

    // Resolve userId, organizationId, planId from metadata or stored session log
    const meta = payload?.metadata || {};
    let matchedUserId: string | null = meta.userId || null;
    let matchedOrgId: string | null = meta.organizationId || null;
    let planId: 'pro' | 'annual' | null =
      meta.planId === 'pro' || meta.planId === 'annual' ? meta.planId : null;

    if ((!matchedUserId || !matchedOrgId || !planId) && paymentId) {
      const [sessionLog] = await db
        .select()
        .from(gumroadSyncLogs)
        .where(
          and(
            eq(gumroadSyncLogs.eventType, 'YOUPI_SESSION'),
            eq(gumroadSyncLogs.gumroadSubscriptionId, paymentId),
          ),
        )
        .limit(1);

      const details = (sessionLog?.details || {}) as Record<string, any>;
      matchedUserId = matchedUserId || details.userId || sessionLog?.userId || null;
      matchedOrgId = matchedOrgId || details.organizationId || null;
      if (!planId && (details.planId === 'pro' || details.planId === 'annual')) {
        planId = details.planId;
      }
    }

    if (matchedUserId && matchedOrgId && planId && paymentId) {
      await this.activateYoupiPlanIdempotently(
        matchedUserId,
        matchedOrgId,
        planId,
        paymentId,
        orderId,
        payload?.completedAt,
      );
    }

    await db.insert(gumroadSyncLogs).values({
      userId: matchedUserId,
      eventType: 'YOUPI_WEBHOOK',
      status: matchedUserId && matchedOrgId && planId ? 'SUCCESS' : 'IGNORED',
      gumroadSubscriptionId: paymentId,
      licenseKey: deliveryId || orderId,
      details: {
        gateway: 'youpi',
        event,
        paymentId,
        orderId,
        organizationId: matchedOrgId,
        planId,
        utr: payload?.utr,
        settlementState: payload?.settlementState,
      },
    });

    return { success: true, status: 'PROCESSED' };
  }
}
