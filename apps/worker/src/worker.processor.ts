import { Worker, Job } from 'bullmq';
import { request } from 'undici';
import { validateSafeUrl } from './security/safe-dispatcher';
import { db, cronJobRuns, cronJobs } from '@cron-saas/database';
import { eq } from 'drizzle-orm';
import os from 'node:os';
import { jobExecutionsTotal, jobExecutionDuration } from './metrics';
import { checkAndDispatchAlerts } from './notifications/alert-dispatcher';

const workerId = `${os.hostname()}-${process.pid}`;

export function createWorker() {
  return new Worker(
    'cron-execution-queue',
    async (job: Job) => {
      const {
        cronJobId,
        url,
        method,
        headers,
        body,
        timeoutMs,
        attempt,
        saveResponses: payloadSaveResponses,
        redirectSuccess: payloadRedirectSuccess,
        authUsername: payloadAuthUsername,
        authPassword: payloadAuthPassword,
      } = job.data;
      const startedAt = new Date();

      try {
        // 1. Anti-SSRF Safety Check
        await validateSafeUrl(url);

        // Resolve job-level execution flags (from payload or DB fallback)
        let saveResponses = payloadSaveResponses;
        let redirectSuccess = payloadRedirectSuccess;
        let authUsername = payloadAuthUsername;
        let authPassword = payloadAuthPassword;

        if (
          saveResponses === undefined ||
          redirectSuccess === undefined ||
          (authUsername === undefined && authPassword === undefined)
        ) {
          const [dbJob] = await db
            .select({
              saveResponses: cronJobs.saveResponses,
              redirectSuccess: cronJobs.redirectSuccess,
              authUsername: cronJobs.authUsername,
              authPassword: cronJobs.authPassword,
            })
            .from(cronJobs)
            .where(eq(cronJobs.id, cronJobId))
            .limit(1);

          if (dbJob) {
            saveResponses = saveResponses ?? dbJob.saveResponses;
            redirectSuccess = redirectSuccess ?? dbJob.redirectSuccess;
            authUsername = authUsername ?? dbJob.authUsername;
            authPassword = authPassword ?? dbJob.authPassword;
          }
        }

        // Build outbound headers, including HTTP Basic Auth if configured
        const requestHeaders: Record<string, string> = {
          'User-Agent': 'CronPlatform-Worker/1.0 (+https://yourcron.com/bot)',
          ...(headers || {}),
        };

        if (authUsername && authPassword && !requestHeaders['Authorization'] && !requestHeaders['authorization']) {
          const authCreds = Buffer.from(`${authUsername}:${authPassword}`).toString('base64');
          requestHeaders['Authorization'] = `Basic ${authCreds}`;
        }

        // 2. Perform Outbound HTTP Request via undici (maxRedirections: 0 by default)
        const httpMethod = method || 'GET';
        const { statusCode, headers: resHeaders, body: resBodyStream } = await request(url, {
          method: httpMethod,
          headers: requestHeaders,
          body: httpMethod !== 'GET' && httpMethod !== 'HEAD' && body ? body : undefined,
          headersTimeout: timeoutMs || 10000,
          bodyTimeout: timeoutMs || 10000,
        });

        const responseText = await resBodyStream.text();
        const finishedAt = new Date();
        const durationMs = finishedAt.getTime() - startedAt.getTime();
        const is2xx = statusCode >= 200 && statusCode < 300;
        const is3xxRedirect = redirectSuccess !== false && statusCode >= 300 && statusCode < 400;
        const isSuccess = is2xx || is3xxRedirect;

        const shouldSaveResponse = saveResponses !== false;
        const storedResponseBody = shouldSaveResponse
          ? responseText.slice(0, 10000)
          : '[Response body not saved per job configuration]';
        const storedResponseSize = shouldSaveResponse ? Buffer.byteLength(responseText, 'utf8') : 0;

        jobExecutionsTotal.inc({ status: isSuccess ? 'SUCCESS' : 'FAILED', http_status: String(statusCode) });
        jobExecutionDuration.observe(durationMs / 1000);

        // 3. Record Execution Log in PostgreSQL
        await db.insert(cronJobRuns).values({
          cronJobId,
          startedAt,
          finishedAt,
          durationMs,
          status: isSuccess ? 'SUCCESS' : 'FAILED',
          httpStatus: statusCode,
          responseSize: storedResponseSize,
          responseHeaders: shouldSaveResponse ? JSON.stringify(resHeaders) : null,
          responseBody: storedResponseBody, // Cap response body at 10KB when saved
          errorMessage: isSuccess ? null : `HTTP Status ${statusCode}`,
          attemptNumber: attempt || 1,
          workerId,
        });

        // 4. Update last_run_at on cron_jobs
        await db.update(cronJobs).set({ lastRunAt: startedAt }).where(eq(cronJobs.id, cronJobId));

        // 5. Check and dispatch alert notifications (failure threshold or recovery)
        await checkAndDispatchAlerts(
          cronJobId,
          isSuccess ? 'SUCCESS' : 'FAILED',
          statusCode,
          isSuccess ? null : `HTTP Status ${statusCode}`,
          durationMs
        );
      } catch (err: any) {
        const finishedAt = new Date();
        const durationMs = finishedAt.getTime() - startedAt.getTime();

        const isSSRF = err.name === 'SecuritySSRFException';
        jobExecutionsTotal.inc({ status: isSSRF ? 'BLOCKED_SSRF' : 'FAILED', http_status: 'none' });

        await db.insert(cronJobRuns).values({
          cronJobId,
          startedAt,
          finishedAt,
          durationMs,
          status: isSSRF ? 'BLOCKED_SSRF' : 'FAILED',
          httpStatus: null,
          errorMessage: err.message || 'Execution error',
          attemptNumber: attempt || 1,
          workerId,
        });

        // Check and dispatch alert notifications on execution failure
        await checkAndDispatchAlerts(
          cronJobId,
          'FAILED',
          null,
          err.message || 'Execution error',
          durationMs
        );

        throw err;
      }
    },
    {
      connection: {
        host: process.env.REDIS_HOST || 'localhost',
        port: Number(process.env.REDIS_PORT) || 6379,
        password: process.env.REDIS_PASSWORD || undefined,
      },
      concurrency: Number(process.env.WORKER_CONCURRENCY) || 50,
    }
  );
}
