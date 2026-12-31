import knex from 'knex';
import { afterEach, expect, it, vi } from 'vitest';
import { ticketReferenceData } from './ticketReferenceCache';

vi.mock('@alga-psa/db', () => import('../../../db/src/lib/tenantDb'));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('does not touch the cache or check row versions unless opted in', async () => {
  vi.stubEnv('ALGA_TICKET_REFERENCE_CACHE', 'false');
  const load = vi.fn(async () => true);
  await ticketReferenceData(null!, 'a', 'filters', null, load);
  await ticketReferenceData(null!, 'a', 'filters', null, load);
  expect(load).toHaveBeenCalledTimes(2);
});

it.runIf(process.env.BENCHMARK_TICKET_PAGE === '1')(
  'isolates board scopes and refreshes after edits in PostgreSQL',
  async () => {
    vi.stubEnv('ALGA_TICKET_REFERENCE_CACHE', 'true');
    const db = knex({ client: 'pg', connection: {}, pool: { min: 1, max: 1 } });
    const tables = ['boards', 'categories', 'itil_category_remap', 'priorities', 'statuses'];
    try {
      for (const table of [...tables, 'tenant_settings']) {
        await db.raw(
          `CREATE TEMP TABLE ?? AS SELECT 'a'::text AS tenant,
        i as id, repeat('data', 24) as label FROM generate_series(1, 100) i`,
          [table],
        );
      }
      const load = vi.fn(async () =>
        Promise.all(tables.map((table) => db(table).where({ tenant: 'a' }).orderBy('id'))),
      );
      const read = (ids: string[] | null = null) => ticketReferenceData(db, 'a', 'filters', ids, load);
      const first = await read();
      first[0][0].label = 'mutated';
      expect((await read())[0][0].label).not.toBe('mutated');
      await read(['1', '2']);
      await read(['2', '1']);
      await read([]);
      await ticketReferenceData(db, 'b', 'filters', null, async () => 'separate tenant');
      expect(load).toHaveBeenCalledTimes(3);
      await db('boards').where('id', 1).update({ label: 'new' });
      expect((await read())[0][0].label).toBe('new');
      await db('categories').where('id', 2).delete();
      expect((await read())[1]).toHaveLength(99);
      await db('itil_category_remap').insert({ tenant: 'a', id: 101, label: 'extra' });
      expect((await read())[2]).toHaveLength(101);
      const display = vi.fn(async () => db('tenant_settings').where({ tenant: 'a', id: 1 }).first());
      const settings = () => ticketReferenceData(db, 'a', 'display', null, display);
      await settings();
      await settings();
      expect(display).toHaveBeenCalledTimes(1);
      await db('tenant_settings').where('id', 1).update({ label: 'compact' });
      expect((await settings()).label).toBe('compact');
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
      await read();
      await settings();
      expect(load).toHaveBeenCalledTimes(7);
      expect(display).toHaveBeenCalledTimes(2);
      clock.mockRestore();

      const median = async (fn: () => Promise<unknown>) => {
        const samples = [];
        for (let i = 0; i < 32; i++) {
          const start = performance.now();
          await fn();
          if (i) samples.push(performance.now() - start);
        }
        return samples.sort((a, b) => a - b)[15];
      };
      process.stdout.write(
        'Reference fixture (ms) ' +
          JSON.stringify({ uncached: await median(load), cached: await median(read) }) +
          '\n',
      );
    } finally {
      await db.destroy();
    }
  },
  30000,
);
