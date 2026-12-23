import { CARD_DECK_SIZE } from '../rules/cardRules.js';
/**
 * Option B card-draw reliability coordinator.
 *
 * This module owns the server-authoritative pending draw record, the manual
 * draw/confirm validation, and the automatic draw/confirm timeout. The socket
 * layer in server.ts supplies the runtime callbacks (deck selection, effect
 * resolution, turn advancement and emissions) so manual draws and timeout draws
 * use the same resolution pipeline.
 */
export const DEFAULT_CARD_DRAW_TIMEOUT_MS = 20000;
export const DEFAULT_CARD_CONFIRM_TIMEOUT_MS = 20000;
export const BOT_CARD_DRAW_DELAY_MS = 1500;
export const BOT_CARD_EFFECT_DELAY_MS = 2000;
export const AUTO_DRAW_TURN_DELAY_MS = 3000;
export const MAX_NESTED_CARD_DRAWS = 5;
export function createCardDrawCoordinator(runtime) {
    const pendingByRoom = new Map();
    const timersByRoom = new Map();
    const deferredByRoom = new Map();
    const debtLockByRoom = new Map();
    const generationByRoom = new Map();
    let sequence = 0;
    const now = () => (runtime.now ? runtime.now() : Date.now());
    const currentGeneration = (roomName) => generationByRoom.get(roomName) || 0;
    const newPendingId = (roomName, uid) => {
        sequence += 1;
        return `${roomName}:${uid}:${now()}:${sequence}`;
    };
    const findPlayer = (roomName, uid) => {
        const room = runtime.getRoom(roomName);
        if (!room)
            return undefined;
        return room.players.find((p) => p.uid === uid);
    };
    const setPlayerCardDraw = (roomName, uid, value) => {
        const player = findPlayer(roomName, uid);
        if (player)
            player.inCardDraw = value;
    };
    const cancelTimer = (roomName) => {
        const entry = timersByRoom.get(roomName);
        if (!entry)
            return;
        timersByRoom.delete(roomName);
        try {
            runtime.cancel(entry.handle);
        }
        catch (error) {
            runtime.onError?.(error, 'cancel-card-timer');
        }
    };
    const cancelDeferredTimer = (entry) => {
        try {
            runtime.cancel(entry.handle);
        }
        catch (error) {
            runtime.onError?.(error, 'cancel-deferred-card-turn');
        }
    };
    const schedulePhaseTimer = (pending, phase, delayMs) => {
        cancelTimer(pending.roomName);
        let handle;
        const entry = {
            pendingId: pending.id,
            phase,
            handle: undefined,
        };
        handle = runtime.schedule(() => {
            const current = timersByRoom.get(pending.roomName);
            // Cancelled timers and stale timers from an older pending draw must never
            // resolve a newer draw. Both the handle and the pending id/phase are checked.
            if (!current || current.handle !== handle)
                return;
            if (current.pendingId !== pending.id || current.phase !== phase)
                return;
            if (currentGeneration(pending.roomName) !== pending.generation)
                return;
            timersByRoom.delete(pending.roomName);
            runTimeout(pending.roomName, pending.id, phase);
        }, Math.max(0, delayMs));
        entry.handle = handle;
        timersByRoom.set(pending.roomName, entry);
    };
    const removePending = (roomName, expectedId) => {
        const current = pendingByRoom.get(roomName);
        if (!current)
            return null;
        if (expectedId && current.id !== expectedId)
            return null;
        pendingByRoom.delete(roomName);
        cancelTimer(roomName);
        setPlayerCardDraw(roomName, current.uid, false);
        return current;
    };
    const safeCompleteTurn = (roomName, uid, reason) => {
        try {
            runtime.completeTurn(roomName, uid, reason);
        }
        catch (error) {
            runtime.onError?.(error, 'complete-card-turn');
        }
    };
    const failPending = (pending, error, context) => {
        removePending(pending.roomName, pending.id);
        runtime.onError?.(error, context);
        if (pending.generation !== currentGeneration(pending.roomName))
            return;
        // Never leave the turn locked if deck selection or effect application fails.
        safeCompleteTurn(pending.roomName, pending.uid, 'card-draw-failure');
    };
    const drawAuthoritativeCard = (pending) => {
        const cardId = runtime.drawCard(pending.deckType);
        if (!Number.isInteger(cardId) ||
            cardId < 1 ||
            cardId > CARD_DECK_SIZE) {
            throw new Error(`Invalid ${pending.deckType} card id returned by deck: ${String(cardId)}`);
        }
        return cardId;
    };
    const resolveEffectAndAdvance = (pending, options) => {
        if (pending.generation !== currentGeneration(pending.roomName))
            return;
        const room = runtime.getRoom(pending.roomName);
        if (!room || room.status !== 'in-game') {
            setPlayerCardDraw(pending.roomName, pending.uid, false);
            return;
        }
        const player = room.players.find((p) => p.uid === pending.uid);
        if (player)
            player.inCardDraw = false;
        runtime.onPendingDrawResolved?.(pending.roomName, pending.uid);
        runtime.markActivity?.(pending.roomName);
        let outcome = { applied: false, nestedDeck: null };
        try {
            outcome = runtime.applyCardEffect(pending.roomName, pending.uid, pending.deckType, pending.cardId);
        }
        catch (error) {
            runtime.onError?.(error, 'apply-card-effect');
        }
        // A valid card effect must not leave the incoming player's flag set unless
        // this is an intentional nested draw or a pending debt workflow (handled below).
        if (player)
            player.inCardDraw = false;
        // If the effect ended the game or the room was otherwise invalidated while it
        // was running, never advance a turn or create new timers for the old game.
        if (pending.generation !== currentGeneration(pending.roomName) ||
            !runtime.getRoom(pending.roomName) ||
            runtime.getRoom(pending.roomName)?.status !== 'in-game') {
            return;
        }
        if (outcome?.pendingDebt) {
            const lock = {
                id: `${pending.id}:debt`,
                roomName: pending.roomName,
                uid: pending.uid,
                generation: pending.generation,
            };
            debtLockByRoom.set(pending.roomName, lock);
            const lockedPlayer = findPlayer(pending.roomName, pending.uid);
            if (lockedPlayer)
                lockedPlayer.inCardDraw = true;
            runtime.emitUpdateRooms?.(pending.roomName);
            return;
        }
        const nestedDeck = outcome?.nestedDeck || undefined;
        if (nestedDeck && pending.depth < MAX_NESTED_CARD_DRAWS) {
            // Chance 8 -> Community Chest. Keep the same player's turn and open a
            // fresh bounded pending draw for the destination deck.
            const nestedPending = beginDraw(pending.roomName, pending.uid, nestedDeck, {
                mode: pending.mode,
                depth: pending.depth + 1,
            });
            if (nestedPending)
                return;
        }
        if (nestedDeck) {
            runtime.onError?.(new Error(`Nested card draw limit (${MAX_NESTED_CARD_DRAWS}) reached in ${pending.roomName}`), 'nested-card-limit');
        }
        if (!outcome?.applied) {
            runtime.onError?.(new Error(`Card ${pending.deckType}:${String(pending.cardId)} was not applied for ${pending.uid}`), 'apply-card-effect');
        }
        if (options.deferTurnMs > 0 && pending.mode === 'human') {
            // Keep the pending-draw lock (and the auto-drawn card visible) until the
            // deferred completion fires. The lock prevents rolling/leaving/double turn
            // advancement during the 3s display window, and is generation-scoped so an
            // old callback can never affect a restarted game in the same room.
            const roomName = pending.roomName;
            const uid = pending.uid;
            const generation = pending.generation;
            const deferredId = `${pending.id}:deferred`;
            const lockedPlayer = findPlayer(roomName, uid);
            if (lockedPlayer)
                lockedPlayer.inCardDraw = true;
            runtime.markActivity?.(roomName);
            runtime.emitUpdateRooms?.(roomName);
            const entry = {
                id: deferredId,
                roomName,
                uid,
                generation,
                reason: options.reason,
                handle: undefined,
            };
            deferredByRoom.set(roomName, entry);
            const callback = () => {
                const current = deferredByRoom.get(roomName);
                if (!current || current.id !== deferredId)
                    return;
                if (current.generation !== currentGeneration(roomName))
                    return;
                deferredByRoom.delete(roomName);
                if (generation !== currentGeneration(roomName))
                    return;
                const roomNow = runtime.getRoom(roomName);
                const playerNow = roomNow?.players.find((p) => p.uid === uid);
                if (!roomNow ||
                    roomNow.status !== 'in-game' ||
                    !playerNow ||
                    playerNow.surrendered ||
                    playerNow.bankrupt) {
                    if (playerNow)
                        playerNow.inCardDraw = false;
                    runtime.emitUpdateRooms?.(roomName);
                    return;
                }
                const activePlayer = roomNow.players.find((p) => p.isActive);
                if (!activePlayer || activePlayer.uid !== uid) {
                    playerNow.inCardDraw = false;
                    runtime.emitUpdateRooms?.(roomName);
                    return;
                }
                // Do not pass the turn underneath a newer pending draw/debt workflow.
                if (pendingByRoom.has(roomName) || debtLockByRoom.has(roomName))
                    return;
                playerNow.inCardDraw = false;
                runtime.emitUpdateRooms?.(roomName);
                safeCompleteTurn(roomName, uid, options.reason);
            };
            entry.handle = runtime.schedule(callback, options.deferTurnMs);
            return;
        }
        if (player)
            player.inCardDraw = false;
        safeCompleteTurn(pending.roomName, pending.uid, options.reason);
    };
    const runTimeout = (roomName, pendingId, expectedPhase) => {
        const current = pendingByRoom.get(roomName);
        if (!current || current.id !== pendingId || current.phase !== expectedPhase)
            return;
        if (current.generation !== currentGeneration(roomName)) {
            removePending(roomName, current.id);
            return;
        }
        cancelTimer(roomName);
        const currentTime = now();
        if (currentTime < current.deadline) {
            schedulePhaseTimer(current, current.phase, current.deadline - currentTime);
            return;
        }
        const room = runtime.getRoom(roomName);
        const player = room?.players.find((p) => p.uid === current.uid);
        if (!room ||
            !player ||
            room.status !== 'in-game' ||
            player.isActive !== true ||
            player.surrendered ||
            player.bankrupt) {
            removePending(roomName, current.id);
            return;
        }
        if (current.phase === 'awaiting-draw') {
            let cardId;
            try {
                cardId = drawAuthoritativeCard(current);
            }
            catch (error) {
                failPending(current, error, 'auto-draw-card');
                return;
            }
            current.cardId = cardId;
            current.autoDraw = true;
            if (current.mode === 'bot') {
                current.phase = 'awaiting-confirm';
                current.deadline = currentTime + BOT_CARD_EFFECT_DELAY_MS;
                schedulePhaseTimer(current, 'awaiting-confirm', BOT_CARD_EFFECT_DELAY_MS);
                runtime.emitToRoom(roomName, 'draw-card', {
                    type: current.deckType,
                    uid: current.uid,
                    cardId,
                    pendingDrawId: current.id,
                    auto: true,
                    deadline: current.deadline,
                    timeoutMs: BOT_CARD_EFFECT_DELAY_MS,
                    serverTime: currentTime,
                });
                return;
            }
            // Human timeout auto-draw: resolve immediately through the shared effect
            // pipeline; no confirmation click is required.
            const taken = removePending(roomName, current.id);
            if (!taken)
                return;
            current.phase = 'awaiting-confirm';
            current.deadline = currentTime;
            runtime.emitToRoom(roomName, 'draw-card', {
                type: current.deckType,
                uid: current.uid,
                cardId,
                pendingDrawId: current.id,
                auto: true,
                deadline: current.deadline,
                timeoutMs: 0,
                serverTime: currentTime,
            });
            resolveEffectAndAdvance(current, {
                deferTurnMs: AUTO_DRAW_TURN_DELAY_MS,
                reason: 'card-auto-draw-timeout',
            });
            return;
        }
        // awaiting-confirm timeout: bot effect delay elapsed, or a human manually
        // drew the card but never confirmed it. Apply the already-drawn card once.
        const taken = removePending(roomName, current.id);
        if (!taken)
            return;
        resolveEffectAndAdvance(current, {
            deferTurnMs: 0,
            reason: current.mode === 'bot' ? 'bot-card-effect-timeout' : 'card-confirm-timeout',
        });
    };
    function beginDraw(roomName, uid, deckType, options = {}) {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return null;
        if (deferredByRoom.has(roomName) || debtLockByRoom.has(roomName))
            return null;
        const player = room.players.find((p) => p.uid === uid);
        if (!player ||
            player.isActive !== true ||
            player.surrendered ||
            player.bankrupt) {
            return null;
        }
        // Only one pending draw per room; replacing it cleanly clears the old owner's
        // blocking flag and timer before the new draw begins.
        if (pendingByRoom.has(roomName)) {
            removePending(roomName);
        }
        const mode = options.mode || 'human';
        const createdAt = now();
        const drawTimeoutMs = mode === 'bot'
            ? BOT_CARD_DRAW_DELAY_MS
            : options.timeoutMs ?? DEFAULT_CARD_DRAW_TIMEOUT_MS;
        const pending = {
            id: options.id || newPendingId(roomName, uid),
            roomName,
            uid,
            deckType,
            phase: 'awaiting-draw',
            mode,
            createdAt,
            deadline: createdAt + drawTimeoutMs,
            depth: options.depth ?? 0,
            autoDraw: false,
            generation: currentGeneration(roomName),
        };
        pendingByRoom.set(roomName, pending);
        player.inCardDraw = true;
        runtime.onPendingDrawStarted?.(roomName, uid);
        schedulePhaseTimer(pending, 'awaiting-draw', drawTimeoutMs);
        runtime.emitToRoom(roomName, 'before-draw', {
            type: deckType,
            uid,
            pendingDrawId: pending.id,
            deadline: pending.deadline,
            timeoutMs: drawTimeoutMs,
            serverTime: createdAt,
            mode,
        });
        return pending;
    }
    const handleManualDraw = (roomName, uid, requestedDeck, pendingDrawId) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game') {
            return { ok: false, reason: 'room-unavailable' };
        }
        const pending = pendingByRoom.get(roomName);
        if (!pending)
            return { ok: false, reason: 'no-pending-draw' };
        if (pending.generation !== currentGeneration(roomName)) {
            return { ok: false, reason: 'stale-draw' };
        }
        if (pending.uid !== uid)
            return { ok: false, reason: 'forbidden' };
        if (typeof pendingDrawId !== 'string' || pendingDrawId.length === 0) {
            return { ok: false, reason: 'missing-pending-id' };
        }
        if (pendingDrawId !== pending.id) {
            return { ok: false, reason: 'stale-draw' };
        }
        const player = room.players.find((p) => p.uid === uid);
        if (!player ||
            player.isActive !== true ||
            player.bankrupt ||
            player.surrendered) {
            return { ok: false, reason: 'not-active' };
        }
        if (pending.phase !== 'awaiting-draw') {
            return { ok: false, reason: 'already-drawn' };
        }
        if (typeof requestedDeck !== 'string' ||
            requestedDeck.length === 0 ||
            requestedDeck !== pending.deckType) {
            return { ok: false, reason: 'wrong-deck' };
        }
        const currentTime = now();
        if (currentTime >= pending.deadline) {
            runTimeout(roomName, pending.id, 'awaiting-draw');
            return { ok: false, reason: 'expired', autoHandled: true };
        }
        cancelTimer(roomName);
        let cardId;
        try {
            cardId = drawAuthoritativeCard(pending);
        }
        catch (error) {
            failPending(pending, error, 'manual-draw-card');
            return { ok: false, reason: 'draw-failed', autoHandled: true };
        }
        pending.phase = 'awaiting-confirm';
        pending.cardId = cardId;
        pending.autoDraw = false;
        pending.deadline = currentTime + DEFAULT_CARD_CONFIRM_TIMEOUT_MS;
        schedulePhaseTimer(pending, 'awaiting-confirm', DEFAULT_CARD_CONFIRM_TIMEOUT_MS);
        runtime.emitToRoom(roomName, 'draw-card', {
            type: pending.deckType,
            uid: pending.uid,
            cardId,
            pendingDrawId: pending.id,
            auto: false,
            deadline: pending.deadline,
            timeoutMs: DEFAULT_CARD_CONFIRM_TIMEOUT_MS,
            serverTime: currentTime,
        });
        return { ok: true, pending: { ...pending } };
    };
    const handleConfirm = (roomName, uid, deckType, cardId, pendingDrawId) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game') {
            return { ok: false, reason: 'room-unavailable' };
        }
        const pending = pendingByRoom.get(roomName);
        if (!pending)
            return { ok: false, reason: 'no-pending-draw' };
        if (pending.generation !== currentGeneration(roomName)) {
            return { ok: false, reason: 'stale-draw' };
        }
        if (pending.uid !== uid)
            return { ok: false, reason: 'forbidden' };
        if (typeof pendingDrawId !== 'string' || pendingDrawId.length === 0) {
            return { ok: false, reason: 'missing-pending-id' };
        }
        if (pendingDrawId !== pending.id) {
            return { ok: false, reason: 'stale-draw' };
        }
        const player = room.players.find((p) => p.uid === uid);
        if (!player ||
            player.isActive !== true ||
            player.bankrupt ||
            player.surrendered) {
            return { ok: false, reason: 'not-active' };
        }
        if (pending.phase !== 'awaiting-confirm') {
            return {
                ok: false,
                reason: pending.phase === 'awaiting-draw' ? 'not-drawn' : 'already-confirmed',
            };
        }
        if (typeof deckType !== 'string' ||
            deckType.length === 0 ||
            deckType !== pending.deckType) {
            return { ok: false, reason: 'wrong-deck' };
        }
        if (cardId !== pending.cardId) {
            return { ok: false, reason: 'wrong-card' };
        }
        const currentTime = now();
        if (currentTime >= pending.deadline) {
            runTimeout(roomName, pending.id, 'awaiting-confirm');
            return { ok: false, reason: 'expired', autoHandled: true };
        }
        const taken = removePending(roomName, pending.id);
        if (!taken)
            return { ok: false, reason: 'stale-draw' };
        resolveEffectAndAdvance(pending, {
            deferTurnMs: 0,
            reason: 'card-confirmed',
        });
        return { ok: true };
    };
    const checkExpired = () => {
        const currentTime = now();
        for (const pending of Array.from(pendingByRoom.values())) {
            if (currentTime >= pending.deadline) {
                runTimeout(pending.roomName, pending.id, pending.phase);
            }
        }
    };
    const getPendingDraw = (roomName) => {
        const pending = pendingByRoom.get(roomName);
        return pending ? { ...pending } : undefined;
    };
    const hasPendingDraw = (roomName, uid) => {
        const pending = pendingByRoom.get(roomName);
        if (!pending)
            return false;
        return uid === undefined ? true : pending.uid === uid;
    };
    const hasDeferredCompletion = (roomName, uid) => {
        const entry = deferredByRoom.get(roomName);
        if (!entry)
            return false;
        return uid === undefined ? true : entry.uid === uid;
    };
    const hasPendingDebtLock = (roomName, uid) => {
        const entry = debtLockByRoom.get(roomName);
        if (!entry)
            return false;
        return uid === undefined ? true : entry.uid === uid;
    };
    /**
     * True while the room's card workflow owns the active turn: pending draw,
     * deferred auto-draw display lock, or pending card-force-sell/debt resolution.
     */
    const hasBlockingTurnState = (roomName, uid) => hasPendingDraw(roomName, uid) ||
        hasDeferredCompletion(roomName, uid) ||
        hasPendingDebtLock(roomName, uid);
    const cancelPendingDraw = (roomName, reason) => {
        const cancelled = removePending(roomName);
        if (cancelled) {
            console.log(`🧹 Cancelled pending ${cancelled.deckType} card draw for ${cancelled.uid} in ${roomName}${reason ? ` (${reason})` : ''}`);
        }
        return cancelled;
    };
    const cancelPendingDrawForPlayer = (roomName, uid, reason) => {
        const current = pendingByRoom.get(roomName);
        if (!current || current.uid !== uid)
            return null;
        const cancelled = removePending(roomName, current.id);
        if (cancelled) {
            console.log(`🧹 Cancelled pending ${cancelled.deckType} card draw for ${cancelled.uid} in ${roomName}${reason ? ` (${reason})` : ''}`);
        }
        return cancelled;
    };
    const cancelTurnLocksForPlayer = (roomName, uid, reason) => {
        const pending = !!cancelPendingDrawForPlayer(roomName, uid, reason);
        let deferred = false;
        const deferredEntry = deferredByRoom.get(roomName);
        if (deferredEntry && deferredEntry.uid === uid) {
            deferredByRoom.delete(roomName);
            cancelDeferredTimer(deferredEntry);
            deferred = true;
        }
        let debt = false;
        const debtEntry = debtLockByRoom.get(roomName);
        if (debtEntry && debtEntry.uid === uid) {
            debtLockByRoom.delete(roomName);
            debt = true;
        }
        if (pending || deferred || debt) {
            setPlayerCardDraw(roomName, uid, false);
            runtime.emitUpdateRooms?.(roomName);
            if (deferred || debt) {
                console.log(`🧹 Cancelled card turn lock for ${uid} in ${roomName}${reason ? ` (${reason})` : ''}`);
            }
        }
        return { pending, deferred, debt };
    };
    /**
     * Complete a card turn after its pending force-sell/debt workflow has finished.
     * Idempotent: removes the lock first, so duplicate pay-debt/bankruptcy calls
     * cannot advance the same card turn twice.
     */
    const completePendingDebtTurn = (roomName, uid, reason) => {
        const lock = debtLockByRoom.get(roomName);
        if (!lock || lock.uid !== uid)
            return false;
        debtLockByRoom.delete(roomName);
        if (lock.generation !== currentGeneration(roomName)) {
            setPlayerCardDraw(roomName, uid, false);
            return false;
        }
        const room = runtime.getRoom(roomName);
        const player = room?.players.find((p) => p.uid === uid);
        if (!room ||
            room.status !== 'in-game' ||
            !player ||
            player.isActive !== true ||
            player.surrendered ||
            player.bankrupt) {
            if (player)
                player.inCardDraw = false;
            runtime.emitUpdateRooms?.(roomName);
            return false;
        }
        if (pendingByRoom.has(roomName))
            return false;
        player.inCardDraw = false;
        runtime.emitUpdateRooms?.(roomName);
        safeCompleteTurn(roomName, uid, reason);
        return true;
    };
    /**
     * Invalidate all card-draw state for a room and advance its lifecycle epoch.
     * Called on game end, game start, room deletion, etc. Old timers/callbacks that
     * captured an older epoch become no-ops, even if the room name is reused.
     */
    const invalidateRoom = (roomName, reason) => {
        generationByRoom.set(roomName, currentGeneration(roomName) + 1);
        let cleared = false;
        const pending = removePending(roomName);
        if (pending) {
            cleared = true;
            console.log(`🧹 Invalidated pending ${pending.deckType} card draw for ${pending.uid} in ${roomName}${reason ? ` (${reason})` : ''}`);
        }
        const deferred = deferredByRoom.get(roomName);
        if (deferred) {
            deferredByRoom.delete(roomName);
            cancelDeferredTimer(deferred);
            setPlayerCardDraw(roomName, deferred.uid, false);
            cleared = true;
        }
        const debtLock = debtLockByRoom.get(roomName);
        if (debtLock) {
            debtLockByRoom.delete(roomName);
            setPlayerCardDraw(roomName, debtLock.uid, false);
            cleared = true;
        }
        return cleared;
    };
    const emitPendingToSocket = (socket, roomName, uid) => {
        const pending = pendingByRoom.get(roomName);
        if (!pending || pending.uid !== uid)
            return false;
        if (pending.generation !== currentGeneration(roomName))
            return false;
        const currentTime = now();
        const remaining = Math.max(0, pending.deadline - currentTime);
        if (pending.phase === 'awaiting-draw') {
            runtime.emitToSocket?.(socket, 'before-draw', {
                type: pending.deckType,
                uid: pending.uid,
                pendingDrawId: pending.id,
                deadline: pending.deadline,
                timeoutMs: remaining,
                serverTime: currentTime,
                mode: pending.mode,
                replay: true,
            });
        }
        else {
            runtime.emitToSocket?.(socket, 'draw-card', {
                type: pending.deckType,
                uid: pending.uid,
                cardId: pending.cardId,
                pendingDrawId: pending.id,
                auto: pending.autoDraw,
                deadline: pending.deadline,
                timeoutMs: remaining,
                serverTime: currentTime,
                replay: true,
            });
        }
        return true;
    };
    return {
        beginDraw,
        handleManualDraw,
        handleConfirm,
        checkExpired,
        getRoomGeneration: (roomName) => currentGeneration(roomName),
        getPendingDraw,
        hasPendingDraw,
        hasDeferredCompletion,
        hasPendingDebtLock,
        hasBlockingTurnState,
        cancelPendingDraw,
        cancelPendingDrawForPlayer,
        cancelTurnLocksForPlayer,
        completePendingDebtTurn,
        invalidateRoom,
        emitPendingToSocket,
        constants: {
            DEFAULT_CARD_DRAW_TIMEOUT_MS,
            DEFAULT_CARD_CONFIRM_TIMEOUT_MS,
            BOT_CARD_DRAW_DELAY_MS,
            BOT_CARD_EFFECT_DELAY_MS,
            AUTO_DRAW_TURN_DELAY_MS,
            MAX_NESTED_CARD_DRAWS,
        },
    };
}
