import { randomUUID } from 'node:crypto';
import type { DurableJob, JobExecutionContext } from '@woo-ops/application';
import type { FinanceV2SalesRepository, SqliteStore } from '@woo-ops/persistence';

export function createFinanceProjection(store: SqliteStore, sales: FinanceV2SalesRepository) {
  const enqueue = (accountId: string): void => {
    store.db.transaction(() => {
      const pending = store.db
        .prepare(
          "SELECT 1 FROM jobs WHERE account_id=? AND type='finance.project' AND status IN ('queued','running') LIMIT 1",
        )
        .get(accountId);
      if (pending) return;
      const bucket = Math.floor(Date.now() / 5000);
      store.enqueueJob(
        { accountId, correlationId: 'finance-project:' + bucket },
        {
          id: randomUUID(),
          idempotencyKey: 'finance-project:' + bucket,
          type: 'finance.project',
          payload: {},
          maxAttempts: 3,
        },
      );
    })();
  };
  const schedule = (accountId?: string): void => {
    try {
      for (const candidate of sales.workAccounts()) {
        if (!accountId || accountId === candidate) enqueue(candidate);
      }
    } catch (error) {
      // The outbox is preserved and the next scheduler tick retries it.
      const code =
        error instanceof Error && /^[A-Z_]+$/u.test(error.message) ? error.message : 'UNKNOWN';
      console.warn('Finance projection could not be queued', code);
    }
  };
  const run = async (job: DurableJob, execution: JobExecutionContext): Promise<void> => {
    if (!job.payload || typeof job.payload !== 'object' || Object.keys(job.payload).length !== 0) {
      throw new Error('FINANCE_PROJECT_JOB_INVALID');
    }
    for (let chunk = 0; chunk < 10; chunk++) {
      if (execution.signal.aborted || (await execution.isCancellationRequested())) return;
      const result = sales.step(job.accountId, 50);
      if (!result.pending) return;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  return { schedule, run };
}
