import path from 'node:path';
import { randomUUID } from 'node:crypto';
import knexFactory, { type Knex } from 'knex';
import { JobStatus } from '../types/job';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getJobActivityAction, getJobDetailsWithHistory, getQueueMetricsAction } from './job-actions';

const { tenant, database } = vi.hoisted(() => ({
  tenant: '17a1e844-0caf-4023-a27c-e035c0bd42e7',
  database: { knex: undefined as Knex | undefined },
}));

vi.mock('@alga-psa/auth', () => ({
  withAuth: (action: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => action({}, { tenant }, ...args),
}));
vi.mock('@alga-psa/db', async () => ({
  ...(await import('../../../db/src/lib/tenantDb')),
  createTenantKnex: () => database,
  withTransaction: (knex: Knex, run: (trx: Knex.Transaction) => Promise<unknown>) => knex.transaction(run),
}));
vi.mock('../lib/jobService', () => ({
  JobService: { create: () => ({ getJobDetails: () => [{ step_name: 'execution_completed' }] }) },
}));

const connection = process.env.LEGACY_TRACKER_TEST_DATABASE_URL ?? {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME_SERVER,
  user: process.env.DB_USER_ADMIN,
  password: process.env.DB_PASSWORD_ADMIN,
};
describe('job monitoring retirement marker', () => {
  const schema = `monitor_jobs_${randomUUID().replaceAll('-', '')}`;
  let admin: Knex;
  let db: Knex;

  beforeAll(async () => {
    admin = knexFactory({ client: 'pg', connection });
    await admin.raw('CREATE SCHEMA ??', [schema]);
    db = knexFactory({ client: 'pg', connection, searchPath: [schema] });
    database.knex = db;
    await db.raw(`
      CREATE TABLE jobs (
        tenant uuid NOT NULL,
        job_id uuid NOT NULL DEFAULT gen_random_uuid(),
        type text NOT NULL,
        status text NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz,
        runner_type text NOT NULL,
        metadata jsonb,
        PRIMARY KEY (tenant, job_id)
      )
    `);
    const fixtures = [
      { type: 'legacy-tracker', status: 'queued', metadata: { recurring: true } },
      { type: 'ordinary-completed', status: 'completed', metadata: null },
      { type: 'legitimate-recurring', status: 'queued', metadata: { recurring: true } },
      { type: 'other-retirement-reason', status: 'completed', metadata: {
        retiredLegacyMaintenanceTracker: { reason: 'unrelated' },
      } },
      { type: 'active-job', status: 'active', metadata: null },
      { type: 'pending-job', status: 'pending', metadata: null },
      { type: 'other-tenant', status: 'queued', metadata: null, tenant: randomUUID() },
    ];
    await db('jobs').insert(fixtures.map((fixture, index) => ({
      tenant, runner_type: 'temporal', created_at: new Date(Date.UTC(2026, 8, 30 - index)),
      ...fixture,
    })));
  });

  afterAll(async () => {
    await db?.destroy();
    if (admin) {
      await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
      await admin.destroy();
    }
  });

  it('filters before pagination and metrics after retirement, keeping legitimate rows and history', async () => {
    const before = await getJobDetailsWithHistory({ limit: 2 });
    expect(before.map(({ type }) => type)).toEqual(['legacy-tracker', 'ordinary-completed']);
    expect(await getQueueMetricsAction()).toMatchObject({
      total: 6, completed: 2, queued: 2, pending: 1, active: 1, failed: 0,
      byRunner: { temporal: 6, pgboss: 0 },
    });

    await db('jobs').where({ tenant, type: 'legacy-tracker' }).update({
      status: 'completed',
      metadata: {
        recurring: true,
        retiredLegacyMaintenanceTracker: { reason: 'legacy-temporal-maintenance-schedule-retired' },
      },
    });

    const recent = await getJobDetailsWithHistory({ limit: 2 });
    expect(recent.map(({ type }) => type)).toEqual(['ordinary-completed', 'legitimate-recurring']);
    const completed = await getJobDetailsWithHistory({ state: JobStatus.Completed, limit: 2 });
    expect(completed.map(({ type }) => type)).toEqual(['ordinary-completed', 'other-retirement-reason']);
    expect(recent[0].details).toEqual([{ step_name: 'execution_completed' }]);
    const next = await getJobDetailsWithHistory({ offset: 2, limit: 3 });
    expect(next.map(({ type }) => type)).toEqual(['other-retirement-reason', 'active-job', 'pending-job']);
    expect(await getQueueMetricsAction()).toMatchObject({
      total: 5, completed: 2, queued: 1, pending: 1, active: 1, failed: 0,
      byRunner: { temporal: 5, pgboss: 0 },
    });
  });

  it('counts only visible work and recent failures in the shell', async () => {
    const recent = new Date();
    const old = new Date(Date.now() - 25 * 3600_000);
    const failed = { tenant, type: 'failed', status: 'failed', runner_type: 'pgboss', created_at: old };
    await db('jobs').insert([
      { ...failed, updated_at: recent },
      { ...failed, updated_at: old },
      { ...failed, updated_at: null },
      { ...failed, updated_at: recent, tenant: randomUUID() },
      { ...failed, updated_at: recent, metadata: {
        retiredLegacyMaintenanceTracker: { reason: 'legacy-temporal-maintenance-schedule-retired' },
      } },
    ]);
    const { active, queued, failedLast24h } = await getQueueMetricsAction();
    expect(failedLast24h).toBe(1);
    expect(await getJobActivityAction()).toEqual({ active, queued, failedLast24h });
  });

  it.runIf(process.env.BENCHMARK_JOB_ACTIVITY === '1')('benchmarks the two shell queries', async () => {
    const migration = require(path.join(__dirname, '../../../..', 'server', 'migrations', '20261230194500_index_job_activity.cjs'));
    async function measure(action: () => Promise<unknown>) {
      await action();
      const samples = [];
      for (let i = 0; i < 15; i++) {
        const start = performance.now();
        await action();
        samples.push(performance.now() - start);
      }
      return samples.sort((a, b) => a - b)[7];
    }
    let previous = 0;
    for (const history of [100_000, 1_000_000]) {
      await db.raw(`INSERT INTO jobs (tenant, type, status, runner_type, created_at, updated_at)
        SELECT ?, 'import', 'completed', 'pgboss', now(), now() FROM generate_series(1, ?::integer)`,
      [tenant, history - previous]);
      previous = history;
      await db.raw('ANALYZE jobs');
      const beforeMs = await measure(getQueueMetricsAction);
      await migration.up(db);
      await migration.up(db);
      await db.raw('ANALYZE jobs');
      const afterMs = await measure(getJobActivityAction);
      const { active, queued, failedLast24h } = await getQueueMetricsAction();
      expect(await getJobActivityAction()).toEqual({ active, queued, failedLast24h });
      process.stdout.write(JSON.stringify({ history, beforeMs, afterMs }) + '\n');
      await migration.down(db);
    }
  }, 120000);
});
