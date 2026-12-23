export function resolveRoomParticipant(room, uid) {
    if (!room || typeof uid !== 'string' || uid.length === 0) {
        return { role: 'NONE' };
    }
    const player = Array.isArray(room.players)
        ? room.players.find((p) => p && p.uid === uid)
        : undefined;
    if (player) {
        if (player.bankrupt === true) {
            return { role: 'BANKRUPT_VIEWER', uid, player };
        }
        if (player.surrendered === true) {
            return { role: 'VIEWER', uid, player };
        }
        return { role: 'ACTIVE_PLAYER', uid, player };
    }
    const viewer = Array.isArray(room.viewers)
        ? room.viewers.find((v) => v && v.uid === uid)
        : undefined;
    if (viewer) {
        return { role: 'VIEWER', uid, viewer };
    }
    return { role: 'NONE' };
}
export function resolveRoomRole(room, uid) {
    return resolveRoomParticipant(room, uid).role;
}
export function isViewerRole(role) {
    return role === 'VIEWER' || role === 'BANKRUPT_VIEWER';
}
/** True only for a connected/authoritative active player seat. */
export function isActivePlayerUid(room, uid) {
    return resolveRoomRole(room, uid) === 'ACTIVE_PLAYER';
}
/**
 * The single gateway for gameplay mutations. It verifies:
 *  - authenticated socket identity (never payload-only),
 *  - optional claimed uid matches the authenticated identity,
 *  - room membership and role from authoritative room state,
 *  - viewers/bankrupt viewers are rejected before any handler mutates state.
 */
export function authorizeGameplayParticipant(socketUid, room, claimedUid) {
    if (typeof socketUid !== 'string' || socketUid.length === 0) {
        return { ok: false, reason: 'unauthenticated', role: 'NONE' };
    }
    if (claimedUid !== undefined && claimedUid !== null && claimedUid !== socketUid) {
        return { ok: false, reason: 'forbidden' };
    }
    if (!room)
        return { ok: false, reason: 'not-member', role: 'NONE' };
    const participant = resolveRoomParticipant(room, socketUid);
    if (participant.role === 'NONE') {
        return { ok: false, reason: 'not-member', role: 'NONE' };
    }
    if (participant.role === 'BANKRUPT_VIEWER') {
        return {
            ok: false,
            reason: 'bankrupt-viewer',
            role: participant.role,
            uid: socketUid,
            player: participant.player,
        };
    }
    if (participant.role === 'VIEWER') {
        return {
            ok: false,
            reason: 'viewer',
            role: participant.role,
            uid: socketUid,
            viewer: participant.viewer,
            player: participant.player,
        };
    }
    return {
        ok: true,
        uid: socketUid,
        role: 'ACTIVE_PLAYER',
        player: participant.player,
    };
}
/**
 * Participant membership check for non-gameplay room operations (e.g. leaving
 * the room, viewing chat). Still never trusts a client-supplied uid.
 */
export function authorizeRoomParticipant(socketUid, room, claimedUid) {
    if (typeof socketUid !== 'string' || socketUid.length === 0) {
        return { ok: false, reason: 'unauthenticated', role: 'NONE' };
    }
    if (claimedUid !== undefined && claimedUid !== null && claimedUid !== socketUid) {
        return { ok: false, reason: 'forbidden' };
    }
    if (!room)
        return { ok: false, reason: 'not-member', role: 'NONE' };
    const participant = resolveRoomParticipant(room, socketUid);
    if (participant.role === 'NONE') {
        return { ok: false, reason: 'not-member', role: 'NONE' };
    }
    return {
        ok: true,
        uid: socketUid,
        role: participant.role,
        player: participant.player,
        viewer: participant.viewer,
    };
}
