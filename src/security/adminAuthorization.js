/**
 * Authorization helpers for privileged socket events (audit finding P2-02).
 *
 * `admin-push-notification` used to broadcast to every connected client with no
 * check whatsoever, so any anonymous socket could spam the whole player base.
 *
 * M1 policy:
 *   * privileged socket events are always off when `ADMIN_KEY` is unset - there is
 *     no hard-coded fallback (that fallback is C-03, fixed in M4),
 *   * the caller must present the admin key,
 *   * broadcasts are rate limited per socket.
 *
 * `ADMIN_KEY`, not `SERVER_API_KEY` and not a client-supplied `isAdmin` flag, is the
 * only accepted proof: a user-supplied flag proves nothing, and the server key is
 * already distributed to browser code paths in the wider system.
 */
const DEFAULT_MAX_PER_WINDOW = 10;
const DEFAULT_WINDOW_MS = 60000;
const MAX_TITLE = 200;
const MAX_MESSAGE = 2000;
/**
 * Constant-time comparison so the key cannot be guessed byte-by-byte from timing.
 *
 * I-1 review: this is NOT dead code. It used to authenticate browser admin
 * pushes (`admin-push-notification` with a shared key); that path is gone, but
 * `internalAuth.verifyInternalRequest` still uses it to check the
 * server-to-server `x-internal-key` on `/internal/admin-push`. It lives here
 * rather than in `internalAuth.ts` because that is where it was reviewed and
 * tested. Removing it would break the internal push endpoint, so it stays.
 */
export function keysMatch(provided, configured) {
    if (typeof provided !== "string" || typeof configured !== "string")
        return false;
    if (configured.length === 0)
        return false;
    if (provided.length !== configured.length)
        return false;
    let diff = 0;
    for (let i = 0; i < provided.length; i++) {
        diff |= provided.charCodeAt(i) ^ configured.charCodeAt(i);
    }
    return diff === 0;
}
/**
 * Strips unknown fields and enforces sizes, so a client cannot smuggle arbitrary
 * payloads (or huge strings) through the notification channel.
 */
export function sanitizeNotification(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return null;
    const source = raw;
    const type = typeof source.type === "string" ? source.type.trim() : "";
    const title = typeof source.title === "string" ? source.title.trim() : "";
    if (type.length === 0 || type.length > 50)
        return null;
    if (title.length === 0 || title.length > MAX_TITLE)
        return null;
    let message = null;
    if (typeof source.message === "string") {
        const trimmed = source.message.trim();
        if (trimmed.length > MAX_MESSAGE)
            return null;
        message = trimmed.length > 0 ? trimmed : null;
    }
    else if (source.message !== undefined && source.message !== null) {
        return null;
    }
    const payload = {
        type,
        title,
        message,
        isForced: source.isForced === true,
    };
    // `data` is optional metadata used by the notification UI; keep it but only if
    // it is a plain object, so we never forward arrays, functions or prototypes.
    if (source.data && typeof source.data === "object" && !Array.isArray(source.data)) {
        payload.data = source.data;
    }
    return payload;
}
export function isValidTargetUserId(raw) {
    return typeof raw === "string" && raw.trim().length > 0 && raw.length <= 128;
}
export class AdminPushAuthorizer {
    constructor(options = {}) {
        this.windowStart = 0;
        this.usedInWindow = 0;
        this.maxPerWindow = options.maxPerWindow ?? DEFAULT_MAX_PER_WINDOW;
        this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
        this.now = options.now ?? (() => Date.now());
    }
    consume() {
        const t = this.now();
        if (t - this.windowStart >= this.windowMs) {
            this.windowStart = t;
            this.usedInWindow = 0;
        }
        if (this.usedInWindow >= this.maxPerWindow)
            return { allowed: false };
        this.usedInWindow += 1;
        return { allowed: true };
    }
    /**
     * Validates a push payload and applies the rate limit.
     *
     * M2a: identity and authority are no longer established here. The caller has
     * already consumed a socket ticket (identity) and re-read `users.role` from
     * the database (authority) before calling this. What remains is exactly the
     * M1 payload hardening and rate limiting, which are unchanged.
     */
    authorize(payload, requesterIsAdmin) {
        if (requesterIsAdmin !== true)
            return { ok: false, reason: "unauthorized" };
        const body = (payload && typeof payload === "object" ? payload : {});
        const notification = sanitizeNotification(body.notification);
        if (!notification)
            return { ok: false, reason: "invalid-notification" };
        const rawTarget = body.targetUserId;
        const isBroadcast = rawTarget === null || rawTarget === undefined;
        if (!isBroadcast && !isValidTargetUserId(rawTarget)) {
            return { ok: false, reason: "invalid-target" };
        }
        if (!this.consume().allowed)
            return { ok: false, reason: "rate-limited" };
        return { ok: true, scope: isBroadcast ? "broadcast" : "user" };
    }
}
