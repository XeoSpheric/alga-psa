import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@alga-psa/core/logger', () => ({ default: logger }));

import {
  PgBossReadyQueueDispatcher,
  READY_QUEUE_POLL_INTERVAL_MS,
  WORKER_FALLBACK_POLL_SECONDS,
} from './pgBossReadyQueueDispatcher';

function createBoss() {
  let nextId = 0;
  const executeSql = vi.fn(async (_query: unknown, _values: unknown[]) => ({ rows: [] as Array<{ name: string }> }));
  return {
    executeSql,
    work: vi.fn(async (_name: string, _options: unknown, _handler: unknown) => `worker-${(nextId += 1)}`),
    notifyWorker: vi.fn(),
    getDb: () => ({ executeSql }),
  };
}

describe('PgBossReadyQueueDispatcher', () => {
  let boss: ReturnType<typeof createBoss>;
  let dispatcher: PgBossReadyQueueDispatcher;

  beforeEach(() => {
    vi.stubEnv('ALGA_SHARED_JOB_POLLING', 'true');
    vi.useFakeTimers();
    vi.clearAllMocks();
    boss = createBoss();
    dispatcher = new PgBossReadyQueueDispatcher(boss as any);
  });

  afterEach(() => {
    dispatcher.stop();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('checks every queue with one query and wakes only the workers that have a job', async () => {
    for (const name of ['a', 'b', 'c']) await dispatcher.work(name, {}, vi.fn());
    boss.executeSql.mockResolvedValue({ rows: [{ name: 'b' }] });

    await vi.advanceTimersByTimeAsync(READY_QUEUE_POLL_INTERVAL_MS);

    expect(boss.executeSql).toHaveBeenCalledTimes(1);
    expect(boss.executeSql.mock.calls[0][1]).toEqual([['a', 'b', 'c']]);
    expect(boss.notifyWorker.mock.calls).toEqual([['worker-2']]);
  });

  it('picks jobs up no later than the two-second polling it replaces', () => {
    expect(READY_QUEUE_POLL_INTERVAL_MS).toBeLessThan(2_000);
  });

  it('keeps each worker polling slowly on its own as a safety net', async () => {
    await dispatcher.work('a', {}, vi.fn());
    expect(boss.work.mock.calls[0][1]).toEqual({ pollingIntervalSeconds: WORKER_FALLBACK_POLL_SECONDS });
  });

  it('wakes every worker of a queue, and none once the queue is forgotten', async () => {
    await dispatcher.work('a', {}, vi.fn());
    await dispatcher.work('a', {}, vi.fn());
    await dispatcher.work('b', {}, vi.fn());
    boss.executeSql.mockResolvedValue({ rows: [{ name: 'a' }] });

    await dispatcher.dispatch();
    expect(boss.notifyWorker.mock.calls).toEqual([['worker-1'], ['worker-2']]);

    dispatcher.forget('a');
    await dispatcher.dispatch();
    expect(boss.notifyWorker).toHaveBeenCalledTimes(2);
    expect(boss.executeSql.mock.calls.at(-1)![1]).toEqual([['b']]);
  });

  it('never overlaps checks when the database is slow', async () => {
    await dispatcher.work('a', {}, vi.fn());
    let release!: (value: { rows: [] }) => void;
    boss.executeSql.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));

    await vi.advanceTimersByTimeAsync(READY_QUEUE_POLL_INTERVAL_MS * 5);
    expect(boss.executeSql).toHaveBeenCalledTimes(1);

    release({ rows: [] });
    await vi.advanceTimersByTimeAsync(READY_QUEUE_POLL_INTERVAL_MS);
    expect(boss.executeSql).toHaveBeenCalledTimes(2);
  });

  it('survives an outage, logging it once, and resumes waking workers', async () => {
    await dispatcher.work('a', {}, vi.fn());
    boss.executeSql.mockRejectedValue(new Error('connection refused'));
    await vi.advanceTimersByTimeAsync(READY_QUEUE_POLL_INTERVAL_MS * 3);
    expect(boss.executeSql).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalledTimes(1);

    boss.executeSql.mockResolvedValue({ rows: [{ name: 'a' }] });
    await vi.advanceTimersByTimeAsync(READY_QUEUE_POLL_INTERVAL_MS);
    expect(boss.notifyWorker).toHaveBeenCalledWith('worker-1');
  });

  it('retries at once without a prepared statement behind a pooler that cannot track one', async () => {
    await dispatcher.work('a', {}, vi.fn());
    boss.executeSql
      .mockRejectedValueOnce(Object.assign(new Error('prepared statement does not exist'), { code: '26000' }))
      .mockResolvedValue({ rows: [{ name: 'a' }] });

    await dispatcher.dispatch();

    expect(typeof boss.executeSql.mock.calls[0][0]).toBe('object');
    expect(typeof boss.executeSql.mock.calls[1][0]).toBe('string');
    expect(boss.notifyWorker).toHaveBeenCalledWith('worker-1');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('stops checking once stopped', async () => {
    await dispatcher.work('a', {}, vi.fn());
    dispatcher.stop();
    await vi.advanceTimersByTimeAsync(READY_QUEUE_POLL_INTERVAL_MS * 3);
    expect(boss.executeSql).not.toHaveBeenCalled();
  });

  it('uses the stock worker schedule unless the operator opts in', async () => {
    vi.stubEnv('ALGA_SHARED_JOB_POLLING', undefined);
    const handler = vi.fn();
    await dispatcher.work('imports', {}, handler);
    expect(boss.work).toHaveBeenCalledWith('imports', {}, handler);
    await vi.advanceTimersByTimeAsync(5000);
    expect(boss.executeSql).not.toHaveBeenCalled();
  });
});
