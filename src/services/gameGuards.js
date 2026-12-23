/**
 * Multiplayer reliability guards (M4).
 *
 * Two defects found in the M4 audit, both fixed here as small pure functions so
 * the decision logic can be exercised directly in tests rather than asserted
 * against source text.
 *
 * R-1: `player-move` verified *identity* (M2a) but never *turn ownership*, so any
 *      connected player could roll on somebody else's turn.
 * R-2: `start-game` deducted entry fees before marking the room `in-game`, so two
 *      rapid starts could both pass validation and charge everyone twice.
 */
/**
 * R-1 — the authenticated player may act only on their own turn.
 *
 * `isActive` is read from the room's server-side player list, never from the
 * client payload. The payload is not accepted here at all: callers pass the
 * authenticated uid after `authorizePlayerAction` has already rejected a forged
 * `claimedUid`.
 */
export function verifyActiveTurn(authUid, players) {
    if (typeof authUid !== 'string' || authUid.length === 0) {
        return { ok: false, reason: 'not-found' };
    }
    if (!Array.isArray(players))
        return { ok: false, reason: 'not-found' };
    const player = players.find((p) => p && p.uid === authUid);
    if (!player)
        return { ok: false, reason: 'not-found' };
    // Strict true: a missing or non-boolean flag is treated as "not your turn"
    // (fail closed), so a malformed room object cannot grant a free move.
    if (player.isActive !== true)
        return { ok: false, reason: 'not-active', player };
    return { ok: true, player };
}
/**
 * R-2 — claims a room for starting, synchronously and before any `await`.
 *
 * The claim is removed in the handler's `finally`, so a failed start cannot
 * leave the room locked. A room that reached `in-game` is refused on status
 * alone, and the claim set is additionally cleared at that point so identifiers
 * are not retained for the life of the process.
 */
export function claimGameStart(roomName, room, starting) {
    if (!room)
        return { ok: false, reason: 'already-in-game' };
    if (room.status === 'in-game' || room.status === 'finished') {
        // Also release any stale claim: the room is past starting.
        starting.delete(roomName);
        return { ok: false, reason: 'already-in-game' };
    }
    if (starting.has(roomName))
        return { ok: false, reason: 'already-starting' };
    starting.add(roomName);
    return { ok: true, claimed: true };
}
/** Releases a start claim. Safe to call for a room that was never claimed. */
export function releaseGameStart(roomName, starting) {
    starting.delete(roomName);
}
/**
 * R-2 — decides who can pay the entry fee *before* any coin is deducted.
 *
 * `deductCoins` is a single atomic `UPDATE ... WHERE coins >= $1`, so one player
 * can never be charged twice, but the loop charges players sequentially and a
 * later failure leaves earlier players already charged. Checking every balance
 * up front shrinks that window to a genuine mid-loop database failure rather
 * than the far more likely "one player was short" case.
 */
export function planEntryFees(players, coinsCost, balances) {
    const chargeable = [];
    const short = [];
    if (!Array.isArray(players) || !(coinsCost > 0)) {
        return { chargeable, short, allAffordable: true };
    }
    for (const p of players) {
        if (!p || p.isBot)
            continue;
        const balance = balances[p.uid];
        // An unknown balance (failed fetch) counts as short: never charge blind.
        if (typeof balance !== 'number' || balance < coinsCost) {
            short.push({ uid: p.uid, name: p.name ?? p.uid });
        }
        else {
            chargeable.push({ uid: p.uid, name: p.name ?? p.uid });
        }
    }
    return { chargeable, short, allAffordable: short.length === 0 };
}
