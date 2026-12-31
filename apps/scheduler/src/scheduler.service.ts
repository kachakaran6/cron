import { Queue } from 'bullmq';
import { db, cronJobs, organizations } from '@cron-saas/database';
import { lte, and, eq, inArray } from 'drizzle-orm';
import { calculateNextRun } from './utils';
import { isPaidPlan } from '@cron-saas/shared';

export class SchedulerService {
  private executionQueue: Queue;

  constructor() {
    this.executionQueue = new Queue('cron-execution-queue', {
      connection: {
        host: process.env.REDIS_HOST || 'localhost',
        port: Number(process.env.REDIS_PORT) || 6379,
        password: process.env.REDIS_PASSWORD || undefined,
      },
    });
    this.executionQueue.on('error', (err) => {
      console.error('[Scheduler] Redis Queue error:', err.message);
    });
  }

  async processUpcomingJobs() {
    const now = new Date();
    const windowEnd = new Date(now.getTime() + 10000); // 10 second lookahead

    try {
      const claimedJobs = await db.transaction(async (tx) => {
        const dueJobs = await tx
          .select()
          .from(cronJobs)
          .where(and(eq(cronJobs.enabled, true), lte(cronJobs.nextRunAt, windowEnd)))
          .for('update', { skipLocked: true });

        if (dueJobs.length === 0) {
          return [];
        }

        const orgIds = [...new Set(dueJobs.map((j) => j.organizationId))];
        const orgs = await tx
          .select({ id: organizations.id, planId: organizations.planId })
          .from(organizations)
          .where(inArray(organizations.id, orgIds));
        const orgPlanMap = new Map(orgs.map((o) => [o.id, o.planId]));

        const claimed: Array<{
          job: typeof cronJobs.$inferSelect;
          orgPlanId: string | null;
          targetTime: number;
          scheduledFor: Date;
        }> = [];

        for (const job of dueJobs) {
          const targetTime = job.nextRunAt.getTime();
          const scheduledFor = job.nextRunAt;
          const nextRun = calculateNextRun(job.schedule, job.timezone);

          const [updated] = await tx
            .update(cronJobs)
            .set({ nextRunAt: nextRun, updatedAt: new Date() })
            .where(and(eq(cronJobs.id, job.id), eq(cronJobs.nextRunAt, job.nextRunAt)))
            .returning({ id: cronJobs.id });

          if (updated) {
            claimed.push({
              job,
              orgPlanId: orgPlanMap.get(job.organizationId) ?? null,
              targetTime,
              scheduledFor,
            });
          }
        }

        return claimed;
      });

      for (const { job, orgPlanId, targetTime, scheduledFor } of claimedJobs) {
        const normalizedPlan = (orgPlanId || 'free').toLowerCase();
        const isPaid = isPaidPlan(normalizedPlan);
        const delay = Math.max(0, targetTime - Date.now());
        const attempts = isPaid ? Math.max(1, job.retryCount || 3) : 1;

        await this.executionQueue.add(
          'execute-http-job',
          {
            cronJobId: job.id,
            url: job.url,
            method: job.method,
            headers: job.headers,
            body: job.body,
            timeoutMs: job.timeoutMs,
            saveResponses: job.saveResponses,
            redirectSuccess: job.redirectSuccess,
            authUsername: job.authUsername,
            authPassword: job.authPassword,
            attempt: 1,
          },
          {
            delay,
            jobId: `${job.id}-${targetTime}`, // Unique deduplication key
            priority: isPaid ? 1 : 10, // Dedicated high-priority execution for Pro/Annual/Enterprise
            attempts,
            backoff: isPaid ? { type: 'exponential', delay: job.retryDelayMs || 5000 } : undefined,
            removeOnComplete: 100,
            removeOnFail: 500,
          }
        );

        console.log(
          `[Scheduler] Enqueued job ${job.name} (${job.id}, tier=${normalizedPlan.toUpperCase()}) for run at ${scheduledFor.toISOString()}`
        );
      }
    } catch (err: any) {
      console.error(`[Scheduler] Polling loop error: ${err.message}`);
    }
  }
}
