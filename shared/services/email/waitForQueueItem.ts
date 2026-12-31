import type { RedisClientType } from 'redis';

/** Poll interval used when the server cannot block on the list (BLMOVE needs Redis 6.2). */
export const QUEUE_POLL_FALLBACK_MS = 100;
/** Slack past the block timeout before the connection is considered dead. */
const HARD_TIMEOUT_SLACK_MS = 2_000;

const blockingUnsupported = new WeakSet<object>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve when `queueKey` has an item, or after `timeoutMs`. Never removes
 * anything: the caller still claims with its own atomic script, and may find
 * that another consumer got there first.
 *
 * Moving a list's tail onto its own tail is an atomic no-op that Redis will
 * block on, so an idle consumer waits on the server instead of running the
 * claim script ten times a second, and wakes as soon as a job is pushed.
 */
export async function waitForQueueItem(
  client: RedisClientType,
  queueKey: string,
  timeoutMs: number
): Promise<void> {
  if (timeoutMs <= 0) return;
  if (blockingUnsupported.has(client) || typeof client.executeIsolated !== 'function') {
    await sleep(Math.min(QUEUE_POLL_FALLBACK_MS, timeoutMs));
    return;
  }

  let reader: RedisClientType | undefined;
  let hardTimeout: NodeJS.Timeout | undefined;
  try {
    // Blocking on the shared connection would queue every other command behind
    // the wait, so it runs on a connection leased for it.
    const wait = client.executeIsolated(async (isolated) => {
      reader = isolated as unknown as RedisClientType;
      await reader.blMove(queueKey, queueKey, 'RIGHT', 'RIGHT', timeoutMs / 1000);
    });
    // Prevent an unhandled rejection if `expired` wins the race and disconnecting
    // `reader` below causes `blMove` to reject asynchronously.
    wait.catch(() => undefined);
    // A socket that drops mid-block can leave the command pending forever.
    const expired = new Promise<never>((_resolve, reject) => {
      hardTimeout = setTimeout(
        () => reject(new Error('timed out waiting for a blocking queue read')),
        timeoutMs + HARD_TIMEOUT_SLACK_MS
      );
    });
    await Promise.race([wait, expired]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/unknown command|NOPERM/i.test(message)) {
      blockingUnsupported.add(client);
      console.warn('[InboundEmailQueue] Redis cannot block on the queue; polling instead', { error: message });
    } else {
      // Drop the leased connection so the next wait gets a fresh one. The
      // caller's own claim surfaces a real outage.
      await reader?.disconnect().catch(() => undefined);
    }
    await sleep(Math.min(QUEUE_POLL_FALLBACK_MS, timeoutMs));
  } finally {
    if (hardTimeout) clearTimeout(hardTimeout);
  }
}
