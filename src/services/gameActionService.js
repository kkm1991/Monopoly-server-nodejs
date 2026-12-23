import { propertyRentData, colorGroups } from '../utils/constants.js';
import { isActivePlayerUid } from '../security/roomRoles.js';
import { findPropertyOwner, hasColorMonopoly } from '../rules/rentRules.js';
import { verifyActiveTurn } from './gameGuards.js';
const findPlayer = (room, uid) => {
    if (!room || !Array.isArray(room.players) || typeof uid !== 'string' || uid.length === 0)
        return null;
    return room.players.find((p) => p && p.uid === uid) || null;
};
const isGameInProgress = (room) => !!room && room.status === 'in-game';
const isLocked = (player, locks) => player?.inCardDraw === true || locks?.pendingDebt === true || locks?.pendingCard === true;
const isActiveRole = (room, uid) => !!room && typeof uid === 'string' && uid.length > 0 && isActivePlayerUid(room, uid);
const isValidPropertyIndex = (propertyIndex) => typeof propertyIndex === 'number' &&
    Number.isInteger(propertyIndex) &&
    Object.prototype.hasOwnProperty.call(propertyRentData, propertyIndex);
const isBuildableColor = (color) => typeof color === 'string' &&
    color !== 'rail' &&
    color !== 'utility' &&
    !!colorGroups[color];
// ---------------------------------------------------------------------------
// Bankruptcy creditor resolution
// ---------------------------------------------------------------------------
/**
 * The pending debt record is the only source of the bankruptcy creditor.
 * Forged/mismatched client owner UIDs are rejected. With no pending debt there
 * is no private creditor, so client ownerUid is ignored and assets return to the
 * bank (existing no-creditor settlement behavior).
 */
export function resolveBankruptcyCreditor(pendingDebt, claimedOwnerUid, players) {
    if (!pendingDebt) {
        return { ok: true, ownerUid: null, owner: null };
    }
    const authoritativeOwnerUid = typeof pendingDebt.ownerUid === 'string' ? pendingDebt.ownerUid : '';
    if (!authoritativeOwnerUid) {
        return { ok: false, ownerUid: null, owner: null, reason: 'invalid-pending-debt' };
    }
    if (claimedOwnerUid !== undefined &&
        claimedOwnerUid !== null &&
        claimedOwnerUid !== authoritativeOwnerUid) {
        return {
            ok: false,
            ownerUid: authoritativeOwnerUid,
            owner: null,
            reason: 'creditor-mismatch',
        };
    }
    const owner = Array.isArray(players)
        ? players.find((p) => p && p.uid === authoritativeOwnerUid) || null
        : null;
    return { ok: true, ownerUid: authoritativeOwnerUid, owner };
}
// ---------------------------------------------------------------------------
// Property purchase
// ---------------------------------------------------------------------------
export function applyPropertyPurchase(params) {
    const { room, uid, propertyIndex, locks } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const player = findPlayer(room, uid);
    if (!player)
        return { ok: false, reason: 'not-active-player' };
    const turn = verifyActiveTurn(uid, room.players);
    if (!turn.ok)
        return { ok: false, reason: 'not-your-turn' };
    if (isLocked(player, locks))
        return { ok: false, reason: 'action-locked' };
    if (!isValidPropertyIndex(propertyIndex)) {
        return { ok: false, reason: 'invalid-property' };
    }
    if (player.position !== propertyIndex) {
        return { ok: false, reason: 'not-on-property' };
    }
    if (findPropertyOwner(room, propertyIndex)) {
        return { ok: false, reason: 'already-owned' };
    }
    const propertyInfo = propertyRentData[propertyIndex];
    const serverPrice = propertyInfo?.originalPrice;
    if (typeof serverPrice !== 'number' || !Number.isFinite(serverPrice) || serverPrice <= 0) {
        return { ok: false, reason: 'invalid-property' };
    }
    if (!player.inventory ||
        !Array.isArray(player.inventory.properties) ||
        !Number.isFinite(player.money) ||
        player.money < serverPrice) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    player.money -= serverPrice;
    player.inventory.properties.push(propertyIndex);
    return { ok: true, player, price: serverPrice };
}
// ---------------------------------------------------------------------------
// Building (house / hotel)
// ---------------------------------------------------------------------------
export function calculateAuthoritativeBuildingCost(propertyIndex, kind) {
    if (kind !== 'house' && kind !== 'hotel')
        return null;
    if (!isValidPropertyIndex(propertyIndex))
        return null;
    const propertyInfo = propertyRentData[propertyIndex];
    if (!propertyInfo || !isBuildableColor(propertyInfo.color))
        return null;
    const originalPrice = propertyInfo.originalPrice;
    if (typeof originalPrice !== 'number' || !Number.isFinite(originalPrice) || originalPrice <= 0) {
        return null;
    }
    // Matches the existing UI economy: houses cost 30%, hotels 50%.
    return Math.round(originalPrice * (kind === 'hotel' ? 0.5 : 0.3));
}
export function applyBuildingAction(params) {
    const { room, uid, propertyIndex, kind, buildings, locks } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const player = findPlayer(room, uid);
    if (!player)
        return { ok: false, reason: 'not-active-player' };
    const turn = verifyActiveTurn(uid, room.players);
    if (!turn.ok)
        return { ok: false, reason: 'not-your-turn' };
    if (isLocked(player, locks))
        return { ok: false, reason: 'action-locked' };
    if (kind !== 'house' && kind !== 'hotel') {
        return { ok: false, reason: 'invalid-building' };
    }
    if (!isValidPropertyIndex(propertyIndex)) {
        return { ok: false, reason: 'invalid-property' };
    }
    const propertyInfo = propertyRentData[propertyIndex];
    if (!propertyInfo || !isBuildableColor(propertyInfo.color)) {
        return { ok: false, reason: 'invalid-property' };
    }
    if (!player.inventory ||
        !Array.isArray(player.inventory.properties) ||
        !player.inventory.properties.includes(propertyIndex)) {
        return { ok: false, reason: 'not-owner' };
    }
    if (!hasColorMonopoly(room, uid, propertyInfo.color)) {
        return { ok: false, reason: 'no-monopoly' };
    }
    if (!buildings)
        return { ok: false, reason: 'invalid-property' };
    const currentLevel = buildings[propertyIndex] || 0;
    if (kind === 'house') {
        if (currentLevel >= 4)
            return { ok: false, reason: 'max-houses' };
    }
    else {
        if (currentLevel >= 5)
            return { ok: false, reason: 'hotel-already-built' };
        if (currentLevel !== 4)
            return { ok: false, reason: 'four-houses-required' };
    }
    const authoritativeCost = calculateAuthoritativeBuildingCost(propertyIndex, kind);
    if (authoritativeCost === null || authoritativeCost <= 0) {
        return { ok: false, reason: 'invalid-property' };
    }
    if (!Number.isFinite(player.money) || player.money < authoritativeCost) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    const newLevel = kind === 'house' ? currentLevel + 1 : 5;
    // Deliberately ignore params.clientCost: the authoritative property price is
    // the only accepted construction cost.
    void params.clientCost;
    player.money -= authoritativeCost;
    buildings[propertyIndex] = newLevel;
    return {
        ok: true,
        player,
        cost: authoritativeCost,
        newLevel,
        isHotel: newLevel === 5,
    };
}
// ---------------------------------------------------------------------------
// Property sale to bank
// ---------------------------------------------------------------------------
export function executeSellPropertyToBank(params) {
    const { room, uid, propertyIndex, buildings } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const player = findPlayer(room, uid);
    if (!player)
        return { ok: false, reason: 'not-active-player' };
    const turn = verifyActiveTurn(uid, room.players);
    if (!turn.ok)
        return { ok: false, reason: 'not-your-turn' };
    if (!isValidPropertyIndex(propertyIndex)) {
        return { ok: false, reason: 'invalid-property' };
    }
    const propertyInfo = propertyRentData[propertyIndex];
    const originalPrice = propertyInfo?.originalPrice;
    if (typeof originalPrice !== 'number' || !Number.isFinite(originalPrice) || originalPrice <= 0) {
        return { ok: false, reason: 'invalid-property' };
    }
    if (!player.inventory ||
        !Array.isArray(player.inventory.properties)) {
        return { ok: false, reason: 'not-owner' };
    }
    const propertyIndexInInventory = player.inventory.properties.indexOf(propertyIndex);
    if (propertyIndexInInventory === -1) {
        return { ok: false, reason: 'not-owner' };
    }
    if ((buildings?.[propertyIndex] || 0) > 0) {
        return { ok: false, reason: 'has-buildings' };
    }
    const sellPrice = Math.floor(originalPrice / 2);
    player.inventory.properties.splice(propertyIndexInInventory, 1);
    player.money += sellPrice;
    if (buildings?.[propertyIndex]) {
        delete buildings[propertyIndex];
    }
    return { ok: true, player, sellPrice };
}
// ---------------------------------------------------------------------------
// Jail card decision
// ---------------------------------------------------------------------------
export function validateJailCardDecision(params) {
    const { room, uid, useCard } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const player = findPlayer(room, uid);
    if (!player)
        return { ok: false, reason: 'not-active-player' };
    const turn = verifyActiveTurn(uid, room.players);
    if (!turn.ok)
        return { ok: false, reason: 'not-your-turn' };
    if (player.pendingJailDecision !== true) {
        return { ok: false, reason: 'no-pending-decision' };
    }
    if (typeof useCard !== 'boolean') {
        return { ok: false, reason: 'invalid-decision' };
    }
    if (useCard) {
        const hasJailCard = Array.isArray(player.inventory?.chanceCards) &&
            player.inventory.chanceCards.includes(7);
        const hasCommunityCard = Array.isArray(player.inventory?.communityChestCards) &&
            player.inventory.communityChestCards.includes(5);
        if (!hasJailCard && !hasCommunityCard) {
            return { ok: false, reason: 'no-jail-card' };
        }
    }
    return { ok: true, player };
}
// ---------------------------------------------------------------------------
// Auctions
// ---------------------------------------------------------------------------
export function validateAuctionStart(params) {
    const { room, uid, propertyIndex, locks } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const player = findPlayer(room, uid);
    if (!player)
        return { ok: false, reason: 'not-active-player' };
    const turn = verifyActiveTurn(uid, room.players);
    if (!turn.ok)
        return { ok: false, reason: 'not-your-turn' };
    if (isLocked(player, locks))
        return { ok: false, reason: 'action-locked' };
    if (!isValidPropertyIndex(propertyIndex)) {
        return { ok: false, reason: 'invalid-property' };
    }
    if (player.position !== propertyIndex) {
        return { ok: false, reason: 'not-on-property' };
    }
    if (findPropertyOwner(room, propertyIndex)) {
        return { ok: false, reason: 'already-owned' };
    }
    return { ok: true, player };
}
export function validateAuctionBid(params) {
    const { room, uid, auction, bidAmount, locks } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const player = findPlayer(room, uid);
    if (!player)
        return { ok: false, reason: 'not-active-player' };
    if (isLocked(player, locks))
        return { ok: false, reason: 'action-locked' };
    if (!auction || auction.active !== true) {
        return { ok: false, reason: 'no-active-auction' };
    }
    if (auction.roomRef !== room) {
        return { ok: false, reason: 'room-mismatch' };
    }
    if (typeof auction.endTime !== 'number' ||
        !Number.isFinite(auction.endTime) ||
        !Number.isSafeInteger(auction.endTime)) {
        return { ok: false, reason: 'auction-expired' };
    }
    const now = typeof params.now === 'number' && Number.isFinite(params.now)
        ? params.now
        : Date.now();
    if (now >= auction.endTime) {
        return { ok: false, reason: 'auction-expired' };
    }
    if (typeof bidAmount !== 'number' ||
        !Number.isFinite(bidAmount) ||
        !Number.isSafeInteger(bidAmount) ||
        bidAmount <= 0) {
        return { ok: false, reason: 'invalid-bid' };
    }
    const currentBid = auction.currentBid;
    if (typeof currentBid !== 'number' ||
        !Number.isFinite(currentBid) ||
        !Number.isSafeInteger(currentBid) ||
        currentBid < 0) {
        return { ok: false, reason: 'invalid-bid' };
    }
    if (bidAmount <= currentBid) {
        return { ok: false, reason: 'bid-too-low' };
    }
    if (!Number.isFinite(player.money) || !Number.isSafeInteger(player.money)) {
        return { ok: false, reason: 'invalid-funds' };
    }
    if (player.money < bidAmount) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    return { ok: true, player };
}
/**
 * Validate and apply the auction award. Prevents duplicate ownership, invalid
 * stored bids, bankrupt/surrendered winners, insufficient balances and stale
 * auctions from corrupting ownership or money.
 */
const isWritableAuctionRewardProperty = (obj, key) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj))
        return false;
    if (Object.isFrozen(obj) || Object.isSealed(obj) || !Object.isExtensible(obj))
        return false;
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);
    if (descriptor) {
        if ('get' in descriptor || 'set' in descriptor) {
            if (typeof descriptor.get !== 'function' || typeof descriptor.set !== 'function')
                return false;
        }
        else if (descriptor.writable !== true) {
            return false;
        }
    }
    return true;
};
const isWritableAuctionRewardArray = (value) => {
    if (!Array.isArray(value))
        return false;
    if (Object.isFrozen(value) || Object.isSealed(value) || !Object.isExtensible(value))
        return false;
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
    if (!lengthDescriptor || lengthDescriptor.writable !== true)
        return false;
    const nextDescriptor = Object.getOwnPropertyDescriptor(value, String(value.length));
    if (nextDescriptor) {
        if ('get' in nextDescriptor || 'set' in nextDescriptor) {
            if (typeof nextDescriptor.get !== 'function' || typeof nextDescriptor.set !== 'function')
                return false;
        }
        else if (nextDescriptor.writable !== true) {
            return false;
        }
    }
    return true;
};
export function validateAuctionSettlement(room, auction) {
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!auction)
        return { ok: false, reason: 'no-active-auction' };
    if (auction.roomRef !== room) {
        return { ok: false, reason: 'room-mismatch' };
    }
    if (typeof auction.endTime !== 'number' ||
        !Number.isFinite(auction.endTime) ||
        !Number.isSafeInteger(auction.endTime)) {
        return { ok: false, reason: 'invalid-auction-deadline' };
    }
    if (!auction.highestBidder || typeof auction.highestBidder !== 'string') {
        return { ok: false, reason: 'no-bids' };
    }
    const propertyIndex = auction.propertyIndex;
    if (!isValidPropertyIndex(propertyIndex)) {
        return { ok: false, reason: 'invalid-property' };
    }
    const finalPrice = auction.currentBid;
    if (typeof finalPrice !== 'number' ||
        !Number.isFinite(finalPrice) ||
        !Number.isSafeInteger(finalPrice) ||
        finalPrice <= 0) {
        return { ok: false, reason: 'invalid-bid' };
    }
    if (findPropertyOwner(room, propertyIndex)) {
        return { ok: false, reason: 'already-owned' };
    }
    const winner = findPlayer(room, auction.highestBidder);
    if (!winner || !isActiveRole(room, winner.uid)) {
        return { ok: false, reason: 'invalid-winner' };
    }
    if (!winner.inventory ||
        !Array.isArray(winner.inventory.properties)) {
        return { ok: false, reason: 'invalid-winner' };
    }
    if (winner.inventory.properties.includes(propertyIndex)) {
        return { ok: false, reason: 'already-owned' };
    }
    if (!Number.isFinite(winner.money) || !Number.isSafeInteger(winner.money)) {
        return { ok: false, reason: 'invalid-funds' };
    }
    if (winner.money < finalPrice) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    if (!isWritableAuctionRewardProperty(winner, 'money') ||
        !isWritableAuctionRewardProperty(winner.inventory, 'properties') ||
        !isWritableAuctionRewardArray(winner.inventory.properties)) {
        return { ok: false, reason: 'invalid-winner' };
    }
    return { ok: true, winner, finalPrice };
}
export function settleAuctionAward(room, auction) {
    const validation = validateAuctionSettlement(room, auction);
    if (!validation.ok || !auction)
        return validation;
    const winner = validation.winner;
    const finalPrice = validation.finalPrice;
    const propertyIndex = auction.propertyIndex;
    if (!winner || typeof finalPrice !== 'number') {
        return { ok: false, reason: 'invalid-winner' };
    }
    // Pre-validated atomic application: no mutation occurs on any rejected path.
    const originalMoney = winner.money;
    const originalPropertyCount = winner.inventory.properties.length;
    try {
        winner.money -= finalPrice;
        winner.inventory.properties.push(propertyIndex);
    }
    catch {
        try {
            winner.money = originalMoney;
            winner.inventory.properties.length = originalPropertyCount;
        }
        catch {
            // Pre-validation above prevents this path for normal state objects.
        }
        return { ok: false, reason: 'invalid-winner' };
    }
    return { ok: true, winner, finalPrice };
}
// ---------------------------------------------------------------------------
// Authoritative trades (stored offers)
// ---------------------------------------------------------------------------
export function normalizeTradeTerms(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, reason: 'invalid-terms' };
    }
    const raw = input;
    if (!Array.isArray(raw.properties))
        return { ok: false, reason: 'invalid-terms' };
    const properties = [];
    for (const value of raw.properties) {
        if (!isValidPropertyIndex(value)) {
            return { ok: false, reason: 'invalid-property' };
        }
        if (properties.includes(value)) {
            return { ok: false, reason: 'duplicate-property' };
        }
        properties.push(value);
    }
    if (!Number.isSafeInteger(raw.money) || raw.money < 0) {
        return { ok: false, reason: 'invalid-money' };
    }
    return { ok: true, terms: { properties, money: raw.money } };
}
const cloneTerms = (terms) => ({
    properties: [...terms.properties],
    money: terms.money,
});
const sortedProperties = (properties) => [...properties].sort((a, b) => a - b);
const tradeTermsEqual = (a, b) => {
    if (a.money !== b.money)
        return false;
    const aProps = sortedProperties(a.properties);
    const bProps = sortedProperties(b.properties);
    if (aProps.length !== bProps.length)
        return false;
    return aProps.every((value, index) => value === bProps[index]);
};
let tradeOfferSequence = 0;
export const MAX_PENDING_TRADE_OFFERS_PER_ROOM = 20;
export const MAX_TERMINAL_TRADE_OFFERS_PER_ROOM = 20;
const pruneTerminalTradeOffers = (room) => {
    const offers = room.pendingTradeOffers;
    if (!offers)
        return;
    const terminal = Object.values(offers)
        .filter((entry) => entry && entry.status !== 'pending')
        .sort((a, b) => {
        const timeDiff = (a.updatedAt || a.createdAt || 0) - (b.updatedAt || b.createdAt || 0);
        if (timeDiff !== 0)
            return timeDiff;
        return String(a.tradeId).localeCompare(String(b.tradeId));
    });
    while (terminal.length > MAX_TERMINAL_TRADE_OFFERS_PER_ROOM) {
        const oldest = terminal.shift();
        if (oldest && offers[oldest.tradeId]) {
            delete offers[oldest.tradeId];
        }
    }
};
export function createStoredTradeOffer(params) {
    const { room, uid, toUid, locks } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const fromPlayer = findPlayer(room, uid);
    if (!fromPlayer)
        return { ok: false, reason: 'not-active-player' };
    if (isLocked(fromPlayer, locks))
        return { ok: false, reason: 'action-locked' };
    if (typeof toUid !== 'string' || toUid.length === 0) {
        return { ok: false, reason: 'recipient-not-found' };
    }
    const toPlayer = findPlayer(room, toUid);
    if (!toPlayer)
        return { ok: false, reason: 'recipient-not-found' };
    if (!isActiveRole(room, toPlayer.uid)) {
        return { ok: false, reason: 'recipient-not-active' };
    }
    if (fromPlayer.uid === toPlayer.uid) {
        return { ok: false, reason: 'self-trade' };
    }
    const offerCheck = normalizeTradeTerms(params.offer);
    if (!offerCheck.ok || !offerCheck.terms) {
        return { ok: false, reason: offerCheck.reason || 'invalid-offer' };
    }
    const requestCheck = normalizeTradeTerms(params.request);
    if (!requestCheck.ok || !requestCheck.terms) {
        return { ok: false, reason: requestCheck.reason || 'invalid-request' };
    }
    const offeredProperties = offerCheck.terms.properties;
    const requestedProperties = requestCheck.terms.properties;
    if (offeredProperties.some((prop) => requestedProperties.includes(prop))) {
        return { ok: false, reason: 'overlapping-properties' };
    }
    if (!fromPlayer.inventory ||
        !Array.isArray(fromPlayer.inventory.properties) ||
        !offeredProperties.every((prop) => fromPlayer.inventory.properties.includes(prop))) {
        return { ok: false, reason: 'offer-property-not-owned' };
    }
    if (!Number.isFinite(fromPlayer.money) || fromPlayer.money < offerCheck.terms.money) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    if (!room.pendingTradeOffers) {
        room.pendingTradeOffers = {};
    }
    pruneTerminalTradeOffers(room);
    const pendingOfferCount = Object.values(room.pendingTradeOffers)
        .filter((entry) => entry && entry.status === 'pending')
        .length;
    if (pendingOfferCount >= MAX_PENDING_TRADE_OFFERS_PER_ROOM) {
        return { ok: false, reason: 'offer-limit-reached' };
    }
    const now = typeof params.now === 'number' && Number.isFinite(params.now) ? params.now : Date.now();
    let tradeId = '';
    do {
        tradeOfferSequence += 1;
        tradeId = `${room.name}:trade:${now}:${tradeOfferSequence}`;
    } while (Object.prototype.hasOwnProperty.call(room.pendingTradeOffers, tradeId));
    const offer = {
        tradeId,
        fromUid: fromPlayer.uid,
        toUid: toPlayer.uid,
        offer: cloneTerms(offerCheck.terms),
        request: cloneTerms(requestCheck.terms),
        status: 'pending',
        createdAt: now,
        updatedAt: now,
    };
    room.pendingTradeOffers[tradeId] = offer;
    return { ok: true, offer, fromPlayer, toPlayer };
}
export function acceptStoredTradeOffer(params) {
    const { room, uid, payload = {}, locks } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    const acceptingPlayer = findPlayer(room, uid);
    if (!acceptingPlayer)
        return { ok: false, reason: 'not-active-player' };
    if (isLocked(acceptingPlayer, locks))
        return { ok: false, reason: 'action-locked' };
    const tradeId = payload.tradeId;
    if (typeof tradeId !== 'string' || tradeId.length === 0) {
        return { ok: false, reason: 'missing-trade-id' };
    }
    const offers = room.pendingTradeOffers;
    if (!offers || !Object.prototype.hasOwnProperty.call(offers, tradeId)) {
        return { ok: false, reason: 'offer-not-found' };
    }
    const stored = offers[tradeId];
    if (!stored)
        return { ok: false, reason: 'offer-not-found' };
    if (stored.status !== 'pending') {
        return { ok: false, reason: `offer-${stored.status}` };
    }
    if (stored.tradeId !== tradeId ||
        typeof stored.fromUid !== 'string' ||
        stored.fromUid.length === 0 ||
        typeof stored.toUid !== 'string' ||
        stored.toUid.length === 0 ||
        stored.fromUid === stored.toUid) {
        return { ok: false, reason: 'invalid-offer' };
    }
    if (stored.toUid !== uid) {
        return { ok: false, reason: 'not-recipient' };
    }
    if (payload.fromUid !== undefined &&
        payload.fromUid !== null &&
        payload.fromUid !== stored.fromUid) {
        return { ok: false, reason: 'forged-sender' };
    }
    if (payload.toUid !== undefined &&
        payload.toUid !== null &&
        payload.toUid !== stored.toUid) {
        return { ok: false, reason: 'forged-recipient' };
    }
    const storedOfferCheck = normalizeTradeTerms(stored.offer);
    if (!storedOfferCheck.ok || !storedOfferCheck.terms) {
        return { ok: false, reason: 'invalid-offer' };
    }
    const storedRequestCheck = normalizeTradeTerms(stored.request);
    if (!storedRequestCheck.ok || !storedRequestCheck.terms) {
        return { ok: false, reason: 'invalid-request' };
    }
    const storedOfferTerms = storedOfferCheck.terms;
    const storedRequestTerms = storedRequestCheck.terms;
    if (storedOfferTerms.properties.some((prop) => storedRequestTerms.properties.includes(prop))) {
        return { ok: false, reason: 'overlapping-properties' };
    }
    // Any client-supplied terms must exactly match the stored offer. The stored
    // offer, never the client payload, is what gets executed.
    if (payload.offer !== undefined && payload.offer !== null) {
        const clientOfferCheck = normalizeTradeTerms(payload.offer);
        if (!clientOfferCheck.ok || !clientOfferCheck.terms) {
            return { ok: false, reason: 'forged-terms' };
        }
        if (!tradeTermsEqual(clientOfferCheck.terms, storedOfferTerms)) {
            return { ok: false, reason: 'forged-terms' };
        }
    }
    if (payload.request !== undefined && payload.request !== null) {
        const clientRequestCheck = normalizeTradeTerms(payload.request);
        if (!clientRequestCheck.ok || !clientRequestCheck.terms) {
            return { ok: false, reason: 'forged-terms' };
        }
        if (!tradeTermsEqual(clientRequestCheck.terms, storedRequestTerms)) {
            return { ok: false, reason: 'forged-terms' };
        }
    }
    const fromPlayer = findPlayer(room, stored.fromUid);
    const toPlayer = findPlayer(room, stored.toUid);
    if (!fromPlayer || !toPlayer) {
        return { ok: false, reason: 'participants-not-found' };
    }
    if (fromPlayer.uid === toPlayer.uid) {
        return { ok: false, reason: 'self-trade' };
    }
    if (!isActiveRole(room, fromPlayer.uid) || !isActiveRole(room, toPlayer.uid)) {
        return { ok: false, reason: 'participants-not-active' };
    }
    const fromProperties = fromPlayer.inventory?.properties;
    const toProperties = toPlayer.inventory?.properties;
    if (!Array.isArray(fromProperties) || !Array.isArray(toProperties)) {
        return { ok: false, reason: 'invalid-inventory' };
    }
    if (!storedOfferTerms.properties.every((prop) => fromProperties.includes(prop))) {
        return { ok: false, reason: 'offer-property-not-owned' };
    }
    if (!storedRequestTerms.properties.every((prop) => toProperties.includes(prop))) {
        return { ok: false, reason: 'request-property-not-owned' };
    }
    if (!Number.isFinite(fromPlayer.money) ||
        fromPlayer.money < storedOfferTerms.money) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    if (!Number.isFinite(toPlayer.money) ||
        toPlayer.money < storedRequestTerms.money) {
        return { ok: false, reason: 'insufficient-funds' };
    }
    if (!Number.isSafeInteger(fromPlayer.money) || !Number.isSafeInteger(toPlayer.money)) {
        return { ok: false, reason: 'invalid-funds' };
    }
    const nextFromMoney = fromPlayer.money - storedOfferTerms.money + storedRequestTerms.money;
    const nextToMoney = toPlayer.money - storedRequestTerms.money + storedOfferTerms.money;
    if (!Number.isSafeInteger(nextFromMoney) || !Number.isSafeInteger(nextToMoney)) {
        return { ok: false, reason: 'invalid-funds' };
    }
    // Consume the offer atomically before transferring so a duplicate/replayed
    // accept (or an accept racing a decline) cannot execute twice.
    stored.status = 'accepted';
    stored.updatedAt =
        typeof params.now === 'number' && Number.isFinite(params.now) ? params.now : Date.now();
    storedOfferTerms.properties.forEach((prop) => {
        const index = fromProperties.indexOf(prop);
        if (index > -1)
            fromProperties.splice(index, 1);
        toProperties.push(prop);
    });
    storedRequestTerms.properties.forEach((prop) => {
        const index = toProperties.indexOf(prop);
        if (index > -1)
            toProperties.splice(index, 1);
        fromProperties.push(prop);
    });
    fromPlayer.money -= storedOfferTerms.money;
    fromPlayer.money += storedRequestTerms.money;
    toPlayer.money -= storedRequestTerms.money;
    toPlayer.money += storedOfferTerms.money;
    pruneTerminalTradeOffers(room);
    return { ok: true, offer: stored, fromPlayer, toPlayer };
}
export function declineStoredTradeOffer(params) {
    const { room, uid, tradeId } = params;
    if (!isGameInProgress(room))
        return { ok: false, reason: 'game-not-in-progress' };
    if (!isActiveRole(room, uid))
        return { ok: false, reason: 'not-active-player' };
    if (typeof tradeId !== 'string' || tradeId.length === 0) {
        return { ok: false, reason: 'missing-trade-id' };
    }
    const offers = room.pendingTradeOffers;
    if (!offers || !Object.prototype.hasOwnProperty.call(offers, tradeId)) {
        return { ok: false, reason: 'offer-not-found' };
    }
    const stored = offers[tradeId];
    if (!stored)
        return { ok: false, reason: 'offer-not-found' };
    if (stored.status !== 'pending') {
        return { ok: false, reason: `offer-${stored.status}` };
    }
    if (stored.tradeId !== tradeId ||
        typeof stored.fromUid !== 'string' ||
        stored.fromUid.length === 0 ||
        typeof stored.toUid !== 'string' ||
        stored.toUid.length === 0 ||
        stored.fromUid === stored.toUid) {
        return { ok: false, reason: 'invalid-offer' };
    }
    if (stored.fromUid !== uid && stored.toUid !== uid) {
        return { ok: false, reason: 'not-party' };
    }
    stored.status = 'declined';
    stored.updatedAt =
        typeof params.now === 'number' && Number.isFinite(params.now) ? params.now : Date.now();
    pruneTerminalTradeOffers(room);
    return { ok: true, offer: stored };
}
