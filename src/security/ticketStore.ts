/**
 * Single-use Socket.IO ticket consumption (M2a).
 *
 * Tickets are minted by the Next.js API route, which stores only the SHA-256
 * digest. The game server receives the raw ticket in the handshake, hashes it
 * and consumes it here.
 *
 * Consumption is one atomic statement:
 *
 *   UPDATE socket_tickets SET consumed_at = NOW()
 *    WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
 *   RETURNING user_id
 *
 * PostgreSQL locks the matching row for the duration of the statement, so two
 * concurrent connections presenting the same ticket cannot both see
 * `consumed_at IS NULL`; exactly one gets a row back and the other gets none.
 */
import { createHash } from 'node:crypto';
import { pool } from '../services/dbService.js';

export type TicketConsumption =
  | { ok: true; uid: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'reused' | 'malformed' | 'unavailable' };

/** Raw ticket: 32 random bytes, base64url, 43 characters. */
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isTicketFormat(value: unknown): value is string {
  return typeof value === 'string' && TICKET_PATTERN.test(value);
}

/**
 * Consumes a ticket, atomically and exactly once.
 *
 * Database failures return `unavailable` rather than throwing: the caller must
 * reject the connection (fail closed), never fall through to an anonymous one.
 */
export async function consumeTicket(rawTicket: unknown): Promise<TicketConsumption> {
  if (!isTicketFormat(rawTicket)) {
    return { ok: false, reason: 'malformed' };
  }

  const tokenHash = hashCode(rawTicket);

  let rows: Array<{ user_id: string }>;
  try {
    const result = await pool.query(
      `UPDATE socket_tickets
          SET consumed_at = NOW()
        WHERE token_hash = $1
          AND consumed_at IS NULL
          AND expires_at > NOW()
      RETURNING user_id`,
      [tokenHash],
    );
    rows = result.rows as Array<{ user_id: string }>;
  } catch (error) {
    // Never log the ticket or its hash.
    console.error('[AUTH] Ticket consumption failed:', (error as any)?.code ?? 'unknown');
    return { ok: false, reason: 'unavailable' };
  }

  if (rows.length === 0) {
    // Unknown, expired and already-consumed look identical from here, which is
    // intentional: the client learns nothing about which one it was.
    return { ok: false, reason: 'invalid' };
  }

  return { ok: true, uid: rows[0].user_id };
}

/**
 * Removes records well past usefulness. Run hourly.
 *
 * Failures are swallowed on purpose: cleanup must never crash the server or
 * affect the authentication path.
 */
export async function cleanupTickets(): Promise<number> {
  try {
    const result = await pool.query(
      `DELETE FROM socket_tickets WHERE expires_at < NOW() - INTERVAL '1 hour'`,
    );
    return result.rowCount ?? 0;
  } catch (error) {
    console.error('[AUTH] Ticket cleanup failed:', (error as any)?.code ?? 'unknown');
    return 0;
  }
}

/** Starts the hourly cleanup sweep. Unref'd so it never keeps the process alive. */
export function startTicketCleanup(intervalMs = 60 * 60 * 1000): NodeJS.Timeout {
  const timer = setInterval(() => {
    void cleanupTickets();
  }, intervalMs);
  timer.unref?.();
  return timer;
}

// Kept separate so the hashing implementation can be swapped without touching
// the consumption logic, and so tests can assert raw values are never stored.
export function hashCode(rawTicket: string): string {
  return createHash('sha256').update(rawTicket, 'utf8').digest('hex');
}
