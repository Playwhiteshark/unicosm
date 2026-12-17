import { DurableObject } from "cloudflare:workers";

/**
 * Strongly consistent single-use and rate-limit ledger: the per-IP limit on
 * failed pairing attempts and single use of sign-in link nonces.
 *
 * KV is eventually consistent, so two concurrent requests could both see a
 * nonce as unused. One Durable Object instance serializes these checks:
 * each method runs to completion against transactional storage before the
 * next request is handled.
 */
export class AuthLedger extends DurableObject {
  /** Atomically mark `key` used until `expiresAt`; false if already used. */
  async consumeOnce(key: string, expiresAt: number): Promise<boolean> {
    const now = Date.now();
    const existing = await this.ctx.storage.get<number>(key);
    if (existing !== undefined && existing > now) return false;
    await this.ctx.storage.put(key, expiresAt);
    await this.scheduleCleanup(expiresAt);
    return true;
  }

  /** Current failure count for `key` within its window. */
  async failures(key: string): Promise<number> {
    const entry = await this.ctx.storage.get<{ count: number; until: number }>(`fail:${key}`);
    return entry && entry.until > Date.now() ? entry.count : 0;
  }

  /** Atomically add one failure; returns the new count. */
  async recordFailure(key: string, windowMs: number): Promise<number> {
    const now = Date.now();
    const storageKey = `fail:${key}`;
    const entry = await this.ctx.storage.get<{ count: number; until: number }>(storageKey);
    const next = entry && entry.until > now ? { count: entry.count + 1, until: entry.until } : { count: 1, until: now + windowMs };
    await this.ctx.storage.put(storageKey, next);
    await this.scheduleCleanup(next.until);
    return next.count;
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    let nextAlarm: number | null = null;
    for (const [key, value] of await this.ctx.storage.list<number | { until: number }>()) {
      const until = typeof value === "number" ? value : value.until;
      if (until <= now) await this.ctx.storage.delete(key);
      else nextAlarm = nextAlarm === null ? until : Math.min(nextAlarm, until);
    }
    if (nextAlarm !== null) await this.ctx.storage.setAlarm(nextAlarm);
  }

  private async scheduleCleanup(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }
}
