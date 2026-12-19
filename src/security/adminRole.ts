/**
 * User records from the database (M2a).
 *
 * `users.role` is the single source of truth for admin status. A socket ticket
 * proves *identity*, never *authority*: an admin role can be revoked at any
 * time, so every privileged operation re-reads the role instead of trusting a
 * claim captured at connection time.
 *
 * `getUsernameByUid` is here for the same reason: a display name taken from a
 * socket payload could be used to post chat messages under another player's
 * name, so room creation reads it from the database instead.
 */
import { pool } from '../services/dbService.js';

/** True only when the user currently has `role = 'admin'`. */
export async function isAdminUser(uid: string | null | undefined): Promise<boolean> {
  if (typeof uid !== 'string' || uid.length === 0 || uid.length > 128) return false;

  try {
    const result = await pool.query('SELECT role FROM users WHERE id = $1', [uid]);
    return result.rows.length > 0 && result.rows[0].role === 'admin';
  } catch (error) {
    // Fail closed: a database error must never grant admin.
    console.error('[AUTH] Admin role lookup failed:', (error as any)?.code ?? 'unknown');
    return false;
  }
}

/**
 * True only when an ACCEPTED friendship exists between the two users (M2a, L-1).
 *
 * Used to decide who may query whose presence, and who may receive a friend
 * notification. Either direction counts, because the schema stores the pair as
 * requester/addressee and does not normalise the ordering.
 */
export async function areFriends(uidA: string | null | undefined, uidB: string | null | undefined): Promise<boolean> {
  if (typeof uidA !== 'string' || typeof uidB !== 'string') return false;
  if (uidA.length === 0 || uidB.length === 0 || uidA === uidB) return false;

  try {
    const result = await pool.query(
      `SELECT 1
         FROM friendships
        WHERE status = 'accepted'
          AND ((requester_id = $1 AND addressee_id = $2)
            OR (requester_id = $2 AND addressee_id = $1))
        LIMIT 1`,
      [uidA, uidB],
    );
    return result.rows.length > 0;
  } catch (error) {
    // Fail closed: a database error must never grant visibility into a stranger.
    console.error('[AUTH] Friendship lookup failed:', (error as any)?.code ?? 'unknown');
    return false;
  }
}

/**
 * Authoritative display name for a verified uid.
 *
 * Returns null when the account does not exist or the lookup fails; callers
 * must not fall back to a client-supplied name.
 */
export async function getUsernameByUid(uid: string | null | undefined): Promise<string | null> {
  if (typeof uid !== 'string' || uid.length === 0 || uid.length > 128) return null;

  try {
    const result = await pool.query('SELECT username FROM users WHERE id = $1', [uid]);
    return result.rows.length > 0 ? String(result.rows[0].username) : null;
  } catch (error) {
    console.error('[AUTH] Username lookup failed:', (error as any)?.code ?? 'unknown');
    return null;
  }
}
