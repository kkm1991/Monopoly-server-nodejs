/**
 * Per-event identity enforcement (M2a).
 *
 * A socket ticket proves who opened the connection, but handlers still received
 * a `uid` in their payload and used it to find "their" player. That value was
 * never verified, so any connected client could act as any player in the room.
 *
 * These helpers answer the only question that matters for a game action:
 * "does the authenticated user own the player named in this request?"
 */
import { resolveRoomParticipant } from './roomRoles.js';
/**
 * Confirms the authenticated socket may act for `claimedUid`.
 *
 * When `claimedUid` is omitted the authenticated uid is used directly, so
 * handlers can keep their existing payload shape without trusting it.
 */
export function authorizePlayerAction(socketUid, players, claimedUid, room) {
    if (typeof socketUid !== 'string' || socketUid.length === 0) {
        return { ok: false, reason: 'unauthenticated' };
    }
    if (claimedUid !== undefined && claimedUid !== null && claimedUid !== socketUid) {
        // The caller named somebody else's player.
        return { ok: false, reason: 'forbidden' };
    }
    if (room) {
        const participant = resolveRoomParticipant(room, socketUid);
        if (participant.role === 'NONE') {
            return { ok: false, reason: 'forbidden', role: 'NONE' };
        }
        if (participant.role === 'BANKRUPT_VIEWER') {
            return { ok: false, reason: 'bankrupt-viewer', role: participant.role };
        }
        if (participant.role === 'VIEWER') {
            return { ok: false, reason: 'viewer', role: participant.role };
        }
        return { ok: true, uid: socketUid, role: 'ACTIVE_PLAYER' };
    }
    const own = Array.isArray(players) ? players.find((p) => p && p.uid === socketUid) : undefined;
    if (!own)
        return { ok: false, reason: 'forbidden' };
    return { ok: true, uid: socketUid };
}
/** True when the socket's authenticated user owns the player in the room. */
export function ownsPlayer(socketUid, players) {
    if (typeof socketUid !== 'string' || socketUid.length === 0)
        return false;
    return Array.isArray(players) && players.some((p) => p && p.uid === socketUid);
}
/**
 * True only when `socketUid` is the room's current host.
 *
 * Host is `creatorUid`, which `create-room` binds to the authenticated identity
 * and host transfer reassigns. There is deliberately no socket-id fallback and
 * no "first player" heuristic: either you are the host or you are not.
 */
export function isRoomHost(socketUid, room) {
    if (typeof socketUid !== 'string' || socketUid.length === 0)
        return false;
    if (!room || typeof room.creatorUid !== 'string')
        return false;
    return room.creatorUid === socketUid;
}
/**
 * Chooses a new host after the previous one left.
 *
 * Only a remaining human player who is still connected can be promoted — a bot
 * (`socketId === 'bot'`) or a disconnected player must never become host, or the
 * room would be permanently unadministrable. Preferring a connected
 * non-surrendered player keeps an in-progress game manageable.
 */
export function selectNextHost(previousHostUid, players) {
    if (!Array.isArray(players) || players.length === 0)
        return null;
    const eligible = players.filter((p) => p &&
        typeof p.uid === 'string' &&
        p.uid.length > 0 &&
        p.uid !== previousHostUid &&
        !p.isBot && // bots never hold authority
        p.socketId !== 'bot' &&
        p.socketId !== '' &&
        p.socketId !== undefined &&
        !p.disconnected &&
        !p.surrendered &&
        !p.bankrupt);
    return eligible.length > 0 ? eligible[0].uid : null;
}
