export const AUCTION_DURATION_MS = 30000;
let auctionSequence = 0;
export function createBoundAuction(params) {
    const now = typeof params.now === 'number' && Number.isFinite(params.now) ? params.now : Date.now();
    const durationMs = typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
        ? params.durationMs
        : AUCTION_DURATION_MS;
    auctionSequence += 1;
    return {
        propertyIndex: params.propertyIndex,
        currentBid: params.startingPrice,
        highestBidder: null,
        bids: [],
        active: true,
        startedBy: params.startedBy,
        endTime: now + durationMs,
        roomRef: params.room,
        auctionId: `${params.room.name}:auction:${now}:${auctionSequence}`,
    };
}
export function isAuctionBoundToRoom(auction, roomName, room) {
    if (!auction || !room)
        return false;
    if (auction.active !== true)
        return false;
    if (auction.roomRef !== room)
        return false;
    return room.name === roomName;
}
export function getBoundActiveAuction(activeAuctions, roomName, room, expectedAuction) {
    const auction = activeAuctions[roomName];
    if (!auction)
        return null;
    if (expectedAuction && auction !== expectedAuction)
        return null;
    if (!isAuctionBoundToRoom(auction, roomName, room))
        return null;
    return auction;
}
export function cancelAuctionTimer(auction) {
    if (!auction)
        return;
    const handle = auction.timerHandle;
    if (handle === undefined)
        return;
    const cancel = typeof auction.timerCancel === 'function'
        ? auction.timerCancel
        : (h) => clearTimeout(h);
    try {
        cancel(handle);
    }
    catch {
        // Timer may have already fired or been cleared by the host runtime.
    }
    auction.timerHandle = undefined;
    auction.timerCancel = undefined;
}
export function cancelAuctionForRoom(activeAuctions, roomName) {
    const auction = activeAuctions[roomName];
    if (!auction)
        return null;
    cancelAuctionTimer(auction);
    auction.active = false;
    delete activeAuctions[roomName];
    return auction;
}
/**
 * Cancel only an auction bound to the exact room instance being disposed.
 * This prevents an old room's cleanup from touching a replacement room that
 * reuses the same name.
 */
export function cancelAuctionForRoomInstance(activeAuctions, roomName, room) {
    if (!room)
        return null;
    const auction = activeAuctions[roomName];
    if (!auction || auction.roomRef !== room || room.name !== roomName)
        return null;
    return cancelAuctionForRoom(activeAuctions, roomName);
}
const isSafeTimestamp = (value) => typeof value === 'number' && Number.isFinite(value) && Number.isSafeInteger(value);
export function scheduleBoundAuctionTimeout(params) {
    if (!params?.auction || !isSafeTimestamp(params.auction.endTime)) {
        return undefined;
    }
    const schedule = params.schedule || ((callback, ms) => setTimeout(callback, ms));
    const cancel = params.cancel || ((handle) => clearTimeout(handle));
    const timeoutMs = typeof params.timeoutMs === 'number' &&
        Number.isFinite(params.timeoutMs) &&
        Number.isSafeInteger(params.timeoutMs)
        ? Math.max(0, params.timeoutMs)
        : Math.max(0, params.auction.endTime - Date.now());
    let fired = false;
    const callback = () => {
        if (fired)
            return;
        const current = getBoundActiveAuction(params.activeAuctions, params.roomName, params.room, params.auction);
        if (!current)
            return;
        if (!isSafeTimestamp(current.endTime))
            return;
        if (params.isRoomLive && !params.isRoomLive())
            return;
        fired = true;
        params.onTimeout(current);
    };
    // Store the timer cancellation hook before invoking the scheduler. A custom
    // scheduler may execute synchronously; in that case the auction can already
    // be completed/removed and a timer handle must not be written back onto it.
    params.auction.timerCancel = cancel;
    const handle = schedule(callback, timeoutMs);
    const stillCurrent = getBoundActiveAuction(params.activeAuctions, params.roomName, params.room, params.auction);
    if (stillCurrent === params.auction) {
        params.auction.timerHandle = handle;
    }
    else {
        params.auction.timerHandle = undefined;
        params.auction.timerCancel = undefined;
    }
    return handle;
}
/**
 * Atomically claims and ends an auction only if it is still the active auction
 * bound to the currently live room instance. Returns ok:false without mutating
 * anything for stale auctions, deleted rooms or recreated same-name rooms.
 *
 * The caller must provide the authoritative room registry (`rooms`) and a room
 * instance that matches the currently mapped auction. A stale caller is never
 * allowed to cancel/delete another room's mapped auction.
 */
/**
 * Validate whether the mapped auction may be completed now, without mutating
 * any auction/room state. Settlement uses this as the first phase of the
 * two-step completion so a rejected award leaves the auction active/retryable.
 */
export function validateBoundAuctionCompletion(params) {
    const { activeAuctions, roomName, room, rooms, expectedAuction, allowEarlyEnd } = params;
    if (!room || !rooms)
        return { ok: false, reason: 'no-active-auction' };
    const mapped = activeAuctions[roomName];
    if (!mapped || mapped.active !== true) {
        return { ok: false, reason: 'no-active-auction' };
    }
    if (!isSafeTimestamp(mapped.endTime)) {
        return { ok: false, reason: 'invalid-auction-deadline' };
    }
    if (mapped.roomRef !== room || mapped.roomRef !== rooms[roomName] || room.name !== roomName) {
        return { ok: false, reason: 'room-mismatch' };
    }
    if (expectedAuction && mapped !== expectedAuction) {
        return { ok: false, reason: 'no-active-auction' };
    }
    if (!isAuctionBoundToRoom(mapped, roomName, room)) {
        return { ok: false, reason: 'room-mismatch' };
    }
    const now = isSafeTimestamp(params.now) ? params.now : Date.now();
    if (!allowEarlyEnd && now < mapped.endTime) {
        return { ok: false, reason: 'auction-not-expired' };
    }
    return { ok: true, auction: mapped };
}
/**
 * Finalize an auction only after settlement has already been validated/applied
 * for this same active auction and room instance. No state is mutated when
 * validation fails.
 */
export function completeBoundAuction(params) {
    const validation = validateBoundAuctionCompletion(params);
    if (!validation.ok || !validation.auction)
        return validation;
    cancelAuctionTimer(validation.auction);
    validation.auction.active = false;
    delete params.activeAuctions[params.roomName];
    return validation;
}
