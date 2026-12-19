/**
 * Server-to-server authentication (M2a).
 *
 * The Next.js API route calls the game server after verifying the session and
 * the administrator's database role. The browser never holds this credential,
 * and the header is checked before any payload is parsed.
 *
 * `SERVER_API_KEY` is the same server-only secret the game server already sends
 * to Next.js in `dbService.ts` (`x-api-key`), reused here in the other
 * direction so no additional shared secret is introduced.
 */
import { keysMatch } from './adminAuthorization.js';

/**
 * A single shape rather than a discriminated union: this project compiles with
 * `strictNullChecks: false`, where discriminant narrowing does not apply.
 */
export interface InternalAuthResult {
  ok: boolean;
  /** Present only when `ok` is true. */
  requesterUid?: string;
  /** Present only when `ok` is false. */
  status?: 401 | 403;
  /** Present only when `ok` is false. */
  reason?: 'not-configured' | 'bad-key' | 'bad-requester';
}

/**
 * @param providedKey Header value from `x-internal-key`.
 * @param configuredKey `process.env.SERVER_API_KEY`.
 * @param requesterUid Header value from `x-requester-uid`. Only an identifier:
 *   the caller's *authority* is re-checked against the database by the caller
 *   of this function, never inferred from the header.
 */
export function verifyInternalRequest(
  providedKey: unknown,
  configuredKey: string | undefined,
  requesterUid: unknown,
): InternalAuthResult {
  if (typeof configuredKey !== 'string' || configuredKey.length === 0) {
    // Fail closed: an unconfigured secret must not mean "trust everyone".
    return { ok: false, status: 401, reason: 'not-configured' };
  }

  if (!keysMatch(providedKey, configuredKey)) {
    return { ok: false, status: 401, reason: 'bad-key' };
  }

  if (typeof requesterUid !== 'string' || requesterUid.trim().length === 0 || requesterUid.length > 128) {
    return { ok: false, status: 403, reason: 'bad-requester' };
  }

  return { ok: true, requesterUid };
}
