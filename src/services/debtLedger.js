import { propertyRentData } from '../utils/constants.js';
export const SELLABLE_DEBT_TIMEOUT_MS = 60000;
export const NO_SELLABLE_DEBT_TIMEOUT_MS = 10000;
/** Count properties the existing bank-sale flow can actually sell right now. */
export function countSellableProperties(player, propertyBuildings) {
    if (!player || !Array.isArray(player.inventory?.properties))
        return 0;
    return player.inventory.properties.filter((propIndex) => (propertyBuildings?.[propIndex] || 0) === 0 && !!propertyRentData[propIndex]).length;
}
export function resolveDebtTimeoutMs(sellablePropertyCount) {
    return sellablePropertyCount > 0 ? SELLABLE_DEBT_TIMEOUT_MS : NO_SELLABLE_DEBT_TIMEOUT_MS;
}
export function buildForceSellRequiredPayload(debt, currentMoney, timing = {}) {
    const safeMoney = Number.isFinite(currentMoney) ? currentMoney : 0;
    const deadline = timing.deadline ?? debt.deadline;
    const payload = {
        debtId: debt.id,
        uid: debt.uid,
        debtAmount: Math.max(0, debt.totalRent - safeMoney),
        totalRent: debt.totalRent,
        ownerUid: debt.ownerUid,
        propertyIndex: debt.propertyIndex,
        hasHotel: debt.hasHotel === true,
        hasMonopoly: debt.hasMonopoly === true,
        hasSellableProperties: debt.sellablePropertyCount > 0,
        source: debt.source,
        createdAt: debt.createdAt,
    };
    if (deadline !== undefined)
        payload.deadline = deadline;
    const timeoutMs = timing.timeoutMs ??
        (typeof deadline === 'number' && typeof timing.serverTime === 'number'
            ? Math.max(0, deadline - timing.serverTime)
            : debt.timeoutMs);
    if (timeoutMs !== undefined)
        payload.timeoutMs = timeoutMs;
    if (timing.serverTime !== undefined)
        payload.serverTime = timing.serverTime;
    if (timing.replay !== undefined)
        payload.replay = timing.replay;
    return payload;
}
/**
 * Server-authoritative pending rent/debt records created by force-sell flows.
 * One debt record per room; duplicate/stale pay-debt or bankruptcy requests
 * cannot resolve the same debt twice.
 */
export function createDebtLedger(runtime = {}) {
    const debtsByRoom = new Map();
    let sequence = 0;
    const now = () => (runtime.now ? runtime.now() : Date.now());
    const openDebt = (input) => {
        const existing = debtsByRoom.get(input.roomName);
        if (existing && existing.uid === input.uid && existing.source === input.source) {
            return { ...existing };
        }
        sequence += 1;
        const createdAt = now();
        const sellablePropertyCount = Math.max(0, Number(input.sellablePropertyCount) || 0);
        const timeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
            ? input.timeoutMs
            : resolveDebtTimeoutMs(sellablePropertyCount);
        const debt = {
            ...input,
            id: `${input.roomName}:${input.uid}:debt:${createdAt}:${sequence}`,
            createdAt,
            sellablePropertyCount,
            timeoutMs,
            deadline: createdAt + timeoutMs,
        };
        debtsByRoom.set(input.roomName, debt);
        runtime.onDebtOpened?.({ ...debt });
        return { ...debt };
    };
    const getDebt = (roomName) => {
        const debt = debtsByRoom.get(roomName);
        return debt ? { ...debt } : undefined;
    };
    const getDebtForPlayer = (roomName, uid) => {
        const debt = debtsByRoom.get(roomName);
        if (!debt || debt.uid !== uid)
            return undefined;
        return { ...debt };
    };
    const hasDebt = (roomName, uid) => {
        const debt = debtsByRoom.get(roomName);
        if (!debt)
            return false;
        return uid === undefined ? true : debt.uid === uid;
    };
    const cancelDebt = (roomName, reason) => {
        const debt = debtsByRoom.get(roomName);
        if (!debt)
            return null;
        debtsByRoom.delete(roomName);
        runtime.onDebtCancelled?.({ ...debt }, reason);
        if (reason) {
            console.log(`🧹 Cancelled pending debt for ${debt.uid} in ${roomName} (${reason})`);
        }
        return debt;
    };
    const cancelDebtForPlayer = (roomName, uid, reason) => {
        const debt = debtsByRoom.get(roomName);
        if (!debt || debt.uid !== uid)
            return null;
        debtsByRoom.delete(roomName);
        runtime.onDebtCancelled?.({ ...debt }, reason);
        if (reason) {
            console.log(`🧹 Cancelled pending debt for ${debt.uid} in ${roomName} (${reason})`);
        }
        return { ...debt };
    };
    /**
     * Validate a pay-debt request against the authoritative pending debt record.
     * Exact owner/amount/property match prevents stale or forged payments.
     */
    const validatePendingDebt = (roomName, uid, ownerUid, amount, propertyIndex, debtId) => {
        const debt = debtsByRoom.get(roomName);
        if (!debt)
            return { ok: false, reason: 'no-pending-debt' };
        if (debt.uid !== uid)
            return { ok: false, reason: 'not-debt-owner' };
        if (debt.ownerUid !== ownerUid)
            return { ok: false, reason: 'wrong-owner' };
        if (debt.totalRent !== amount)
            return { ok: false, reason: 'wrong-amount' };
        if (debt.propertyIndex !== propertyIndex)
            return { ok: false, reason: 'wrong-property' };
        if (debtId !== undefined) {
            if (debtId.length === 0)
                return { ok: false, reason: 'missing-debt-id' };
            if (debt.id !== debtId)
                return { ok: false, reason: 'wrong-debt-id' };
        }
        return { ok: true, debt: { ...debt } };
    };
    return {
        openDebt,
        getDebt,
        getDebtForPlayer,
        hasDebt,
        cancelDebt,
        cancelDebtForPlayer,
        validatePendingDebt,
    };
}
/**
 * Apply a validated full rent payment from the debtor to the owner using the
 * same balance changes as the existing pay-debt handler.
 */
export function applyPendingDebtPayment(room, debt) {
    if (!room || room.status !== 'in-game')
        return { ok: false, reason: 'room-unavailable' };
    const player = room.players.find((p) => p.uid === debt.uid);
    const owner = room.players.find((p) => p.uid === debt.ownerUid);
    if (!player)
        return { ok: false, reason: 'player-not-found' };
    if (!owner)
        return { ok: false, reason: 'owner-not-found' };
    if (player.isActive !== true || player.bankrupt || player.surrendered) {
        return { ok: false, reason: 'not-active' };
    }
    if (player.money < debt.totalRent)
        return { ok: false, reason: 'insufficient-funds' };
    player.money -= debt.totalRent;
    owner.money += debt.totalRent;
    return { ok: true };
}
/**
 * Bot force-sell settlement used by the server card-effect path. Bots cannot
 * click the human force-sell dialog, so they automatically sell unbuilt
 * properties to the bank at the existing 50% originalPrice rate until rent can
 * be paid, then pay the owner; if no more sellable properties remain, they go
 * bankrupt and pay all remaining cash to the owner (matching the existing
 * card-rent bankruptcy calculation).
 */
export function autoResolveBotCardRentDebt(params) {
    const { player, owner, totalRent } = params;
    const buildings = params.propertyBuildings || {};
    const soldProperties = [];
    if (!player.inventory) {
        player.inventory = { chanceCards: [], communityChestCards: [], properties: [] };
    }
    if (!player.inventory.properties) {
        player.inventory.properties = [];
    }
    while (player.money < totalRent) {
        const propertyIndex = player.inventory.properties.findIndex((propIndex) => {
            const buildingLevel = buildings[propIndex] || 0;
            return buildingLevel === 0 && !!propertyRentData[propIndex];
        });
        if (propertyIndex === -1)
            break;
        const prop = player.inventory.properties[propertyIndex];
        const originalPrice = propertyRentData[prop]?.originalPrice || 0;
        const sellPrice = Math.floor(originalPrice / 2);
        player.inventory.properties.splice(propertyIndex, 1);
        player.money += sellPrice;
        soldProperties.push({ propertyIndex: prop, sellPrice });
    }
    if (player.money >= totalRent) {
        player.money -= totalRent;
        owner.money += totalRent;
        return {
            outcome: 'paid',
            soldProperties,
            paidAmount: totalRent,
            remainingDebt: 0,
        };
    }
    const amountPaid = player.money;
    player.money = 0;
    player.bankrupt = true;
    owner.money += amountPaid;
    return {
        outcome: 'bankrupt',
        soldProperties,
        paidAmount: amountPaid,
        remainingDebt: totalRent - amountPaid,
    };
}
