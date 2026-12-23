import { propertyRentData } from '../utils/constants.js';
import { findPropertyOwner } from '../rules/rentRules.js';

/**
 * True only when a human landed on an unowned property they can actually buy
 * under the existing purchase rules. Kept in a server-side store (not on the
 * room object) so pending UI decisions never appear in public room snapshots.
 */
export function canPauseForPropertyDecision(room, player, propertyIndex, locks = {}) {
    if (!room || room.status !== 'in-game' || !player)
        return false;
    if (player.isBot || player.bankrupt || player.surrendered || player.isActive !== true)
        return false;
    if (player.inCardDraw === true || locks?.pendingDebt === true || locks?.pendingCard === true)
        return false;
    if (player.position !== propertyIndex)
        return false;
    const info = propertyRentData[propertyIndex];
    if (!info || typeof info.originalPrice !== 'number' || !Number.isFinite(info.originalPrice) || info.originalPrice <= 0)
        return false;
    if (!player.inventory || !Array.isArray(player.inventory.properties))
        return false;
    if (!Number.isFinite(player.money) || player.money < info.originalPrice)
        return false;
    if (findPropertyOwner(room, propertyIndex))
        return false;
    return true;
}

export function createPendingPropertyDecisionStore() {
    const decisions = new Map();
    const get = (room) => {
        const decision = decisions.get(room);
        return decision && decision.room === room ? decision : null;
    };
    const set = (room, uid, propertyIndex, mode, createdAt) => {
        const decision = {
            room,
            roomName: room?.name,
            uid,
            propertyIndex,
            mode,
            createdAt: createdAt || Date.now(),
        };
        decisions.set(room, decision);
        return decision;
    };
    return {
        get,
        hasPendingForPlayer(room, uid) {
            const decision = get(room);
            return !!decision && decision.uid === uid;
        },
        validatePurchase(room, uid, propertyIndex) {
            const decision = get(room);
            if (!decision)
                return { ok: false, reason: 'no-pending-property-decision' };
            if (decision.mode !== 'purchase')
                return { ok: false, reason: 'pending-auction' };
            if (decision.uid !== uid || decision.propertyIndex !== propertyIndex)
                return { ok: false, reason: 'pending-decision-mismatch' };
            return { ok: true, decision };
        },
        recordPurchase(room, uid, propertyIndex) {
            return set(room, uid, propertyIndex, 'purchase', Date.now());
        },
        beginAuction(room, uid, propertyIndex) {
            const existing = get(room);
            if (existing && (existing.uid !== uid || existing.propertyIndex !== propertyIndex))
                return { ok: false, reason: 'pending-decision-mismatch' };
            if (existing && existing.mode === 'auction')
                return { ok: false, reason: 'pending-auction' };
            set(room, uid, propertyIndex, 'auction', existing?.createdAt || Date.now());
            return { ok: true };
        },
        finishAuction(room, uid, propertyIndex) {
            const decision = get(room);
            if (!decision ||
                decision.mode !== 'auction' ||
                decision.uid !== uid ||
                decision.propertyIndex !== propertyIndex)
                return null;
            decisions.delete(room);
            return decision;
        },
        clearForPlayer(room, uid) {
            const decision = get(room);
            if (!decision)
                return false;
            if (uid && decision.uid !== uid)
                return false;
            decisions.delete(room);
            return true;
        },
        clearRoom(room) {
            return decisions.delete(room);
        },
        size() {
            return decisions.size;
        },
    };
}

export function createPropertyDecisionService(runtime) {
    const store = runtime.store || createPendingPropertyDecisionStore();
    return {
        store,
        getPending: (room) => store.get(room),
        canPause: (room, player, propertyIndex, locks) =>
            canPauseForPropertyDecision(room, player, propertyIndex, locks),
        recordPurchase(room, uid, propertyIndex) {
            store.recordPurchase(room, uid, propertyIndex);
            return store.get(room);
        },
        hasPendingForPlayer(room, uid) {
            return store.hasPendingForPlayer(room, uid);
        },
        validatePurchase(room, uid, propertyIndex) {
            return store.validatePurchase(room, uid, propertyIndex);
        },
        beginAuction(room, uid, propertyIndex) {
            return store.beginAuction(room, uid, propertyIndex);
        },
        resolvePurchase({ roomName, room, uid, propertyIndex, locks }) {
            const validation = store.validatePurchase(room, uid, propertyIndex);
            if (!validation.ok)
                return validation;
            const purchase = runtime.applyPurchase({ room, uid, propertyIndex, locks });
            if (!purchase.ok)
                return { ok: false, reason: purchase.reason, purchase };
            store.clearForPlayer(room, uid);
            runtime.onPurchaseApplied?.({ roomName, room, uid, propertyIndex, purchase });
            const advanced = !!runtime.advanceTurn(roomName, uid, { skipDisconnected: false });
            return { ok: true, purchase, advanced };
        },
        finishAuction({ roomName, room, auction }) {
            if (!auction)
                return { ok: false, advanced: false };
            const decision = store.finishAuction(room, auction.startedBy, auction.propertyIndex);
            if (!decision)
                return { ok: false, advanced: false };
            const advanced = !!runtime.advanceTurn(roomName, decision.uid, { skipDisconnected: false });
            return { ok: true, advanced, uid: decision.uid };
        },
        clearForPlayer(room, uid) {
            return store.clearForPlayer(room, uid);
        },
        clearRoom(room) {
            return store.clearRoom(room);
        },
    };
}
