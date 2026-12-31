import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUEUE_POLL_FALLBACK_MS, waitForQueueItem } from '../waitForQueueItem';

function createClient(blMove: (...args: any[]) => Promise<unknown>) {
  const reader = { blMove: vi.fn(blMove), disconnect: vi.fn(async () => undefined) };
  const client: any = { executeIsolated: vi.fn((fn: (r: unknown) => Promise<unknown>) => fn(reader)) };
  return { client, reader };
}

describe('waitForQueueItem', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('blocks on a no-op move of the tail onto itself, on its own connection', async () => {
    const { client, reader } = createClient(async () => 'job');
    await waitForQueueItem(client, 'ready', 1000);
    expect(client.executeIsolated).toHaveBeenCalledTimes(1);
    // Same key and same side: anything else would reorder or lose jobs.
    expect(reader.blMove).toHaveBeenCalledWith('ready', 'ready', 'RIGHT', 'RIGHT', 1);
  });

  it('returns without waiting when no time remains, since a zero timeout blocks forever', async () => {
    const { client } = createClient(async () => null);
    await waitForQueueItem(client, 'ready', 0);
    expect(client.executeIsolated).not.toHaveBeenCalled();
  });

  it('falls back to polling for good when the server has no BLMOVE', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client } = createClient(async () => { throw new Error("ERR unknown command 'BLMOVE'"); });
    for (let i = 0; i < 2; i += 1) {
      const wait = waitForQueueItem(client, 'ready', 1000);
      await vi.advanceTimersByTimeAsync(QUEUE_POLL_FALLBACK_MS);
      await wait;
    }
    expect(client.executeIsolated).toHaveBeenCalledTimes(1);
  });

  it('gives up on a connection that never answers and drops it', async () => {
    const { client, reader } = createClient(() => new Promise(() => undefined));
    const wait = waitForQueueItem(client, 'ready', 1000);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(wait).resolves.toBeUndefined();
    expect(reader.disconnect).toHaveBeenCalledTimes(1);
  });
});
