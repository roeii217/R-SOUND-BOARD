import type { Cmd } from './types';
import { uuid } from './utils';

/**
 * Reliable delivery for remote commands over a weak connection.
 *
 * Phone side: every "play" / "stop" carries a nonce. The phone resends the same
 * command (same nonce) until the computer acknowledges it, or gives up after a few
 * tries and tells the user. Nothing is silently lost.
 *
 * Computer side: remembers recent nonces, so a retried command plays only once,
 * but is acknowledged every time (so the phone stops retrying).
 */

export type Delivery = 'sending' | 'delivered' | 'failed' | 'offline';

export interface AckResult {
  ok: boolean;
  error?: string;
}

const waiters = new Map<string, (r: AckResult) => void>();

/** Called by the controller when an "ack" arrives. */
export function resolveAck(nonce: string, result: AckResult) {
  const w = waiters.get(nonce);
  if (w) {
    waiters.delete(nonce);
    w(result);
  }
}

export interface SendOptions {
  /** how many times to transmit in total */
  attempts?: number;
  /** wait for an ack after each attempt, in ms (grows each time) */
  firstTimeoutMs?: number;
  signal?: AbortSignal;
  onState?: (state: Delivery) => void;
}

/**
 * Sends a command and waits for the computer's ack, retrying with backoff.
 * `build` receives the nonce so every retry carries the same id.
 */
export async function sendReliable(
  send: (cmd: Cmd) => Promise<boolean>,
  build: (nonce: string) => Cmd,
  opts: SendOptions = {},
): Promise<AckResult & { delivery: Delivery }> {
  const attempts = opts.attempts ?? 4;
  const base = opts.firstTimeoutMs ?? 700;
  const nonce = uuid();
  opts.onState?.('sending');

  const cmd = build(nonce);
  let lastError: string | undefined;

  for (let i = 0; i < attempts; i++) {
    if (opts.signal?.aborted) break;
    const sent = await send(cmd);
    if (!sent) {
      // The socket is closed right now: nothing was transmitted, so there is no ack to wait for.
      // Back off briefly and try again, so the user learns about it in seconds, not tens of seconds.
      lastError = 'offline';
      await new Promise((r) => setTimeout(r, 350 * (i + 1)));
      continue;
    }
    const timeout = base * (i + 1);
    const result = await new Promise<AckResult | null>((resolve) => {
      const t = setTimeout(() => {
        waiters.delete(nonce);
        resolve(null);
      }, timeout);
      waiters.set(nonce, (r) => {
        clearTimeout(t);
        resolve(r);
      });
      opts.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        waiters.delete(nonce);
        resolve(null);
      }, { once: true });
    });
    if (result) {
      const state: Delivery = result.ok ? 'delivered' : 'failed';
      opts.onState?.(state);
      return { ...result, delivery: state };
    }
    lastError = 'no_ack';
  }

  const state: Delivery = lastError === 'offline' ? 'offline' : 'failed';
  opts.onState?.(state);
  return { ok: false, error: lastError, delivery: state };
}

/* ---------------------------- computer side ---------------------------- */

/** Remembers recent command ids so retries are not played twice. */
export class SeenNonces {
  private map = new Map<string, number>();
  constructor(private ttlMs = 60_000, private max = 500) {}

  /** returns true the first time an id is seen */
  first(nonce: string): boolean {
    const now = Date.now();
    for (const [k, t] of this.map) {
      if (now - t > this.ttlMs) this.map.delete(k);
      else break; // Map keeps insertion order, so older entries come first
    }
    if (this.map.has(nonce)) return false;
    this.map.set(nonce, now);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    return true;
  }
}

