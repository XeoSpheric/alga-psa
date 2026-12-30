import type PgBoss from 'pg-boss';
import type { WorkHandler, WorkOptions } from 'pg-boss';
import logger from '@alga-psa/core/logger';

/**
 * Check for ready queues every second. Actual pickup time also depends on
 * database latency and worker availability.
 */
export const READY_QUEUE_POLL_INTERVAL_MS = 1_000;

/**
 * How often each worker still polls for itself. Pickup never depends on this
 * while the dispatcher is healthy; it only bounds the delay if it is not.
 */
export const WORKER_FALLBACK_POLL_SECONDS = 60;

// `state < 'active'` (created, retry) and `start_after < now()` are the exact
// predicates of pg-boss's own fetch, and match its partial index job_i5.
const READY_QUEUES_SQL = `
  SELECT q.name
  FROM unnest($1::text[]) AS q(name)
  WHERE EXISTS (
    SELECT 1 FROM pgboss.job j
    WHERE j.name = q.name AND j.state < 'active' AND j.start_after < now()
  )
`;

// pgboss.job has one partition per queue, so planning this costs far more than
// running it (60ms against 4ms at ~380 queues). Naming the statement makes
// Postgres keep the plan, which keeps the check flat as tenants are added.
const READY_QUEUES_STATEMENT = 'alga_pgboss_ready_queues';

// invalid_sql_statement_name, duplicate_prepared_statement: what a transaction
// pooler answers when it cannot track prepared statements.
const PREPARED_STATEMENT_ERRORS = new Set(['26000', '42P05']);

type Boss = Pick<PgBoss, 'work' | 'notifyWorker' | 'getDb'>;

interface NamedStatementExecutor {
  // pg-boss types this as a string but hands it to `pg`'s pool.query, which
  // also accepts a named-statement config.
  executeSql(query: string | { name: string; text: string }, values: unknown[]): Promise<{ rows: Array<{ name: string }> }>;
}

/**
 * Wakes pg-boss workers only when their queue has a job to run.
 *
 * pg-boss gives each worker its own polling loop: an UPDATE every two seconds
 * per queue. This application registers a worker for every job type and every
 * cron schedule, so an idle Community server issued ~50 of those per second,
 * growing with the tenant count. One query answers "which queues are ready?"
 * for all of them, and pg-boss's `notifyWorker` starts the matching fetch.
 *
 * The query only decides when a worker looks. Claiming, locking, retries,
 * expiry and concurrency all stay with pg-boss's own fetch, so a spurious or
 * duplicate wake-up fetches nothing.
 */
export class PgBossReadyQueueDispatcher {
  private readonly workerIds = new Map<string, Set<string>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private failing = false;
  private usePreparedStatement = true;

  constructor(
    private readonly boss: Boss,
    private readonly pollIntervalMs: number = READY_QUEUE_POLL_INTERVAL_MS,
  ) {}

  /** Register a pg-boss worker that is woken by this dispatcher. */
  async work<T>(queueName: string, options: WorkOptions, handler: WorkHandler<T>): Promise<string> {
    if (process.env.ALGA_SHARED_JOB_POLLING !== 'true') {
      return this.boss.work<T>(queueName, options, handler);
    }
    const workerId = await this.boss.work<T>(
      queueName,
      { pollingIntervalSeconds: WORKER_FALLBACK_POLL_SECONDS, ...options },
      handler,
    );

    const ids = this.workerIds.get(queueName) ?? new Set<string>();
    ids.add(workerId);
    this.workerIds.set(queueName, ids);

    this.scheduleNext();
    return workerId;
  }

  /** Stop waking the workers of a queue (call alongside `boss.offWork`). */
  forget(queueName: string): void {
    this.workerIds.delete(queueName);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.workerIds.clear();
  }

  /** One readiness check. Never rejects: a failed check is retried on the next tick. */
  async dispatch(): Promise<void> {
    const queueNames = [...this.workerIds.keys()];
    if (queueNames.length === 0) return;

    try {
      const db = this.boss.getDb() as unknown as NamedStatementExecutor;
      const query = this.usePreparedStatement
        ? { name: READY_QUEUES_STATEMENT, text: READY_QUEUES_SQL }
        : READY_QUEUES_SQL;
      const { rows } = await db.executeSql(query, [queueNames]);
      for (const { name } of rows) {
        for (const workerId of this.workerIds.get(name) ?? []) this.boss.notifyWorker(workerId);
      }
      if (this.failing) logger.info('[PgBossReadyQueueDispatcher] Readiness checks recovered');
      this.failing = false;
    } catch (error) {
      if (this.usePreparedStatement && PREPARED_STATEMENT_ERRORS.has((error as { code?: string })?.code ?? '')) {
        this.usePreparedStatement = false;
        return this.dispatch();
      }
      // Log the transition only: an outage would otherwise log every second.
      if (!this.failing && !this.stopped) {
        logger.error('[PgBossReadyQueueDispatcher] Readiness check failed; workers fall back to their own polling', {
          fallbackSeconds: WORKER_FALLBACK_POLL_SECONDS,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.failing = true;
    }
  }

  // Re-armed after each check, so a slow database is never sent overlapping ones.
  private scheduleNext(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(async () => {
      await this.dispatch();
      this.timer = undefined;
      this.scheduleNext();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }
}
