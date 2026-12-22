import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsolatedEventBusModules } from './testing/isolatedEventBusModules';

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), getSecret: vi.fn() }));

vi.mock('redis', () => ({ createClient: mocks.createClient }));
vi.mock('@alga-psa/core/secrets', () => ({ getSecret: mocks.getSecret }));
vi.mock('@alga-psa/core/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function ticketCreated() {
  return {
    id: randomUUID(),
    eventType: 'TICKET_CREATED',
    timestamp: new Date().toISOString(),
    payload: { tenantId: randomUUID(), ticketId: randomUUID(), userId: randomUUID() },
  };
}

/** A client whose reads return an event every 100ms until `busyReads` runs out, then idle for 5s each. */
function fakeClient(busyReads: number) {
  let reads = 0;
  const client = Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => {
      client.emit('connect');
      client.emit('ready');
    }),
    disconnect: vi.fn(),
    quit: vi.fn(async () => undefined),
    xGroupCreate: vi.fn(async () => undefined),
    xReadGroup: vi.fn(async (_group: string, _consumer: string, streams: any[]): Promise<any> => {
      if (reads++ >= busyReads) {
        await wait(5_000);
        return null;
      }
      await wait(100);
      return [{
        name: streams[0].key,
        messages: [{ id: `${reads}-0`, message: { event: JSON.stringify(ticketCreated()) } }],
      }];
    }),
    xAck: vi.fn(async () => 1),
    xPending: vi.fn(async (_stream: string, _group: string): Promise<any> => ({ pending: 0 })),
    xPendingRange: vi.fn(async (): Promise<any[]> => []),
    xClaim: vi.fn(async (): Promise<any[]> => []),
    sIsMember: vi.fn(async () => false),
    sAdd: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
    executeIsolated: async (callback: (reader: any) => Promise<any>) => callback(client),
  });
  return client;
}

async function start(client: ReturnType<typeof fakeClient>, eventTypes: string[]) {
  mocks.createClient.mockReturnValue(client);
  const { getEventBus } = await import('./eventBus');
  const bus = getEventBus();
  const handler = vi.fn(async () => undefined);
  for (const eventType of eventTypes) {
    await bus.subscribe(eventType as any, handler);
  }
  return { bus, handler };
}

describe('EventBus pending message sweep', () => {
  useIsolatedEventBusModules();

  beforeEach(() => {
    // setImmediate stays real so the loop can turn over between fake timers.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    mocks.createClient.mockReset();
    mocks.getSecret.mockReset().mockResolvedValue('');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Advances fake time in small steps, letting real immediates run in between. */
  async function elapse(ms: number) {
    for (let passed = 0; passed < ms; passed += 50) {
      await vi.advanceTimersByTimeAsync(50);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  it('does not sweep after every batch while busy, but still sweeps on the idle cadence', async () => {
    const client = fakeClient(Number.POSITIVE_INFINITY);
    const { bus, handler } = await start(client, ['TICKET_CREATED']);

    await elapse(12_000);

    expect(handler.mock.calls.length).toBeGreaterThan(50);
    // One at startup, then one per 5s blocking timeout.
    expect(client.xPending.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(client.xPending.mock.calls.length).toBeLessThanOrEqual(3);
    await bus.close();
  });

  it('sweeps after every idle read', async () => {
    const client = fakeClient(0);
    const { bus } = await start(client, ['TICKET_CREATED']);

    await elapse(16_000);

    expect(client.xPending).toHaveBeenCalledTimes(3);
    await bus.close();
  });

  it('checks every stream in one round trip and inspects only those with pending messages', async () => {
    const client = fakeClient(0);
    const { bus } = await start(client, ['TICKET_CREATED', 'TICKET_UPDATED', 'TICKET_CLOSED']);
    // The loop starts on the first subscription; let that sweep pass so the next covers all three.
    await elapse(5_500);
    const releases: Array<() => void> = [];
    client.xPending.mockImplementation((stream: string) => new Promise((resolve) => {
      releases.push(() => resolve({ pending: stream.includes('TICKET_CLOSED') ? 1 : 0 }));
    }));

    await elapse(5_000);
    // All three were issued although none has been answered.
    expect(releases).toHaveLength(3);
    expect(client.xPendingRange).not.toHaveBeenCalled();

    releases.forEach((release) => release());
    await elapse(100);
    expect(client.xPendingRange).toHaveBeenCalledTimes(1);
    expect((client.xPendingRange.mock.calls as unknown[][])[0][0]).toContain('TICKET_CLOSED');
    await bus.close();
  });
});
