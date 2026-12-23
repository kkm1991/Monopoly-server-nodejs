import { applyPendingDebtPayment, buildForceSellRequiredPayload } from './debtLedger.js';
import { settleBankruptcy } from '../rules/bankruptcyRules.js';
/** Timeout policy constants for pending force-sell debt. */
export const PENDING_DEBT_SELLABLE_TIMEOUT_MS = 60000;
export const PENDING_DEBT_NO_SELLABLE_TIMEOUT_MS = 10000;
/** Backwards-compatible alias; per-debt timeout is stored on the debt record. */
export const DEFAULT_PENDING_DEBT_TIMEOUT_MS = PENDING_DEBT_NO_SELLABLE_TIMEOUT_MS;
/**
 * Shared, server-authoritative card-turn lifecycle helpers.
 *
 * These functions are used by the socket handlers in server.ts and are tested
 * directly (with real coordinator/debt-ledger instances) so turn ownership,
 * pending-draw cancellation, debt completion, and next-turn emission are
 * exercised as behaviour rather than source-text assertions.
 */
export function createCardTurnService(runtime) {
    const now = () => (runtime.now ? runtime.now() : Date.now());
    const schedule = runtime.schedule || ((callback, ms) => setTimeout(callback, ms));
    const cancelScheduled = runtime.cancel || ((handle) => clearTimeout(handle));
    const currentGeneration = (roomName) => runtime.getRoomGeneration
        ? runtime.getRoomGeneration(roomName)
        : runtime.getCardDraw().getRoomGeneration(roomName);
    const debtTimeoutsByRoom = new Map();
    const debtTimeoutMsFor = (debt) => {
        if (typeof runtime.debtTimeoutMs === 'number' && Number.isFinite(runtime.debtTimeoutMs)) {
            return runtime.debtTimeoutMs;
        }
        if (typeof debt.timeoutMs === 'number' && Number.isFinite(debt.timeoutMs) && debt.timeoutMs > 0) {
            return debt.timeoutMs;
        }
        return debt.sellablePropertyCount > 0
            ? PENDING_DEBT_SELLABLE_TIMEOUT_MS
            : PENDING_DEBT_NO_SELLABLE_TIMEOUT_MS;
    };
    const debtDeadlineFor = (debt) => typeof debt.deadline === 'number' && Number.isFinite(debt.deadline)
        ? debt.deadline
        : debt.createdAt + debtTimeoutMsFor(debt);
    const cancelDebtTimeoutEntry = (entry) => {
        const current = debtTimeoutsByRoom.get(entry.roomName);
        if (current && current.debtId === entry.debtId) {
            debtTimeoutsByRoom.delete(entry.roomName);
        }
        try {
            cancelScheduled(entry.handle);
        }
        catch (error) {
            console.error(`Failed to cancel pending debt timeout for ${entry.debtId}:`, error);
        }
    };
    const cancelDebtTimeoutForDebt = (debt, _reason) => {
        const entry = debtTimeoutsByRoom.get(debt.roomName);
        if (!entry || entry.debtId !== debt.id)
            return false;
        cancelDebtTimeoutEntry(entry);
        return true;
    };
    const resolveDebtTimeout = (roomName, debtId, generation, expectedRoom, expectedUid) => {
        if (generation !== currentGeneration(roomName))
            return false;
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return false;
        if (expectedRoom && room !== expectedRoom)
            return false;
        if (expectedUid && room.players.find((p) => p.uid === expectedUid)?.uid !== expectedUid) {
            return false;
        }
        const debt = runtime.debtLedger.getDebt(roomName);
        if (!debt || debt.id !== debtId)
            return false;
        if (expectedUid && debt.uid !== expectedUid)
            return false;
        const player = room.players.find((p) => p.uid === debt.uid);
        if (!player)
            return false;
        if (expectedUid && player.uid !== expectedUid)
            return false;
        if (player.surrendered || player.bankrupt) {
            runtime.debtLedger.cancelDebtForPlayer(roomName, debt.uid, 'debt-timeout-stale');
            return false;
        }
        // Remove the debt + card/debt locks atomically before settlement so a
        // duplicate pay-debt/bankruptcy/replayed timeout cannot apply it twice.
        const cancelled = runtime.debtLedger.cancelDebtForPlayer(roomName, debt.uid, 'debt-timeout');
        if (!cancelled || cancelled.id !== debtId)
            return false;
        cancelDebtTimeoutForDebt(cancelled, 'debt-timeout');
        runtime.getCardDraw().cancelTurnLocksForPlayer(roomName, debt.uid, 'debt-timeout');
        player.inCardDraw = false;
        const wasActive = player.isActive === true;
        const owner = room.players.find((p) => p.uid === debt.ownerUid);
        const { paidAmount, remainingDebt } = settleBankruptcy(player.money, debt.totalRent);
        player.money = 0;
        player.bankrupt = true;
        player.isActive = false;
        player.inCardDraw = false;
        if (owner)
            owner.money += paidAmount;
        runtime.returnAssetsToBank(roomName, player);
        runtime.emitToRoom(roomName, 'player-bankrupt', {
            uid: player.uid,
            name: player.name,
            debtAmount: remainingDebt,
            paidAmount,
            ownerUid: debt.ownerUid,
            ownerName: owner?.name,
        });
        // Same winner/endGame ordering as declare-bankruptcy: never advance a turn
        // after the game has ended.
        const winCheck = runtime.checkWinCondition(roomName);
        if (winCheck.hasWinner && winCheck.winner) {
            runtime.endGame(roomName, winCheck.winner, 'last-standing');
            return true;
        }
        const turnPassed = finalizePlayerTurnExit(roomName, player.uid, wasActive, 'debt-timeout');
        if (!turnPassed)
            runtime.emitUpdateRooms(roomName);
        return true;
    };
    const scheduleDebtTimeout = (debt) => {
        const room = runtime.getRoom(debt.roomName);
        if (!room || room.status !== 'in-game')
            return;
        const existing = debtTimeoutsByRoom.get(debt.roomName);
        if (existing) {
            if (existing.debtId === debt.id)
                return;
            cancelDebtTimeoutEntry(existing);
        }
        const generation = currentGeneration(debt.roomName);
        const deadline = debtDeadlineFor(debt);
        const entry = {
            debtId: debt.id,
            roomName: debt.roomName,
            uid: debt.uid,
            generation,
            deadline,
            roomRef: room,
            handle: undefined,
        };
        debtTimeoutsByRoom.set(debt.roomName, entry);
        const arm = (delayMs) => {
            let thisHandle;
            const callback = () => {
                const current = debtTimeoutsByRoom.get(debt.roomName);
                if (!current || current.handle !== thisHandle)
                    return;
                if (current.debtId !== debt.id || current.uid !== debt.uid)
                    return;
                if (current.generation !== currentGeneration(debt.roomName))
                    return;
                const liveRoom = runtime.getRoom(debt.roomName);
                if (!liveRoom || (current.roomRef && liveRoom !== current.roomRef))
                    return;
                const liveDebt = runtime.debtLedger.getDebt(debt.roomName);
                if (!liveDebt || liveDebt.id !== debt.id || liveDebt.uid !== debt.uid) {
                    debtTimeoutsByRoom.delete(debt.roomName);
                    return;
                }
                const remaining = deadline - now();
                if (remaining > 0) {
                    try {
                        cancelScheduled(thisHandle);
                    }
                    catch {
                        // ignore; rescheduled timer still validates debt id/generation.
                    }
                    arm(remaining);
                    return;
                }
                debtTimeoutsByRoom.delete(debt.roomName);
                resolveDebtTimeout(debt.roomName, debt.id, generation, current.roomRef, current.uid);
            };
            thisHandle = schedule(callback, Math.max(0, delayMs));
            entry.handle = thisHandle;
        };
        arm(deadline - now());
    };
    const getPendingDebtReplay = (roomName, uid) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return null;
        const debt = runtime.debtLedger.getDebtForPlayer(roomName, uid);
        if (!debt)
            return null;
        const player = room.players.find((p) => p.uid === uid);
        // Never replay private debt state to viewers, bankrupt/surrendered players.
        if (!player || player.bankrupt || player.surrendered)
            return null;
        const timeoutEntry = debtTimeoutsByRoom.get(roomName);
        const deadline = typeof debt.deadline === 'number' && Number.isFinite(debt.deadline)
            ? debt.deadline
            : timeoutEntry && timeoutEntry.debtId === debt.id
                ? timeoutEntry.deadline
                : debtDeadlineFor(debt);
        const currentTime = now();
        return buildForceSellRequiredPayload(debt, player?.money ?? 0, {
            deadline,
            timeoutMs: Math.max(0, deadline - currentTime),
            serverTime: currentTime,
            replay: true,
        });
    };
    const emitPendingDebtToSocket = (socket, roomName, uid) => {
        if (!socket || !runtime.emitToSocket)
            return false;
        const payload = getPendingDebtReplay(roomName, uid);
        if (!payload || payload.uid !== uid)
            return false;
        runtime.emitToSocket(socket, 'force-sell-required', payload);
        return true;
    };
    const advanceTurnToNextEligible = (roomName, fromUid, options) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return false;
        const currentIndex = room.players.findIndex((p) => p.uid === fromUid);
        if (currentIndex === -1)
            return false;
        const isBlocked = (player) => {
            if (!player)
                return true;
            if (player.surrendered || player.bankrupt)
                return true;
            if (options.skipDisconnected && player.disconnected)
                return true;
            return false;
        };
        let nextIndex = (currentIndex + 1) % room.players.length;
        let loops = 0;
        while (isBlocked(room.players[nextIndex]) && loops < room.players.length) {
            nextIndex = (nextIndex + 1) % room.players.length;
            loops++;
        }
        if (isBlocked(room.players[nextIndex]))
            return false;
        room.players = room.players.map((p, i) => ({
            ...p,
            isActive: i === nextIndex,
        }));
        room.lastTurnTimestamp = now();
        const nextPlayer = room.players[nextIndex];
        runtime.emitToRoom(roomName, 'next-turn', {
            nextPlayerUid: nextPlayer.uid,
            nextPlayerIndex: nextIndex,
            lastTurnTimestamp: room.lastTurnTimestamp,
            turnDuration: nextPlayer.disconnected ? 10 : 30,
            serverTime: now(),
        });
        runtime.emitUpdateRooms(roomName);
        return true;
    };
    const completeHumanCardTurn = (roomName, uid, _reason) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return false;
        const player = room.players.find((p) => p.uid === uid);
        if (!player)
            return false;
        if (player.isActive !== true)
            return false;
        if (player.isBot)
            return false;
        player.inCardDraw = false;
        // Preserve the existing confirm-card-effect turn order rule: skip eliminated
        // players; disconnected players are handled by the existing 10s turn timer.
        return advanceTurnToNextEligible(roomName, uid, { skipDisconnected: false });
    };
    const cancelPlayerCardState = (roomName, uid, reason) => {
        const room = runtime.getRoom(roomName);
        const player = room?.players.find((p) => p.uid === uid);
        const debt = runtime.debtLedger.getDebtForPlayer(roomName, uid);
        if (debt)
            cancelDebtTimeoutForDebt(debt, reason);
        const locks = runtime.getCardDraw().cancelTurnLocksForPlayer(roomName, uid, reason);
        runtime.debtLedger.cancelDebtForPlayer(roomName, uid, reason);
        if (player)
            player.inCardDraw = false;
        return {
            wasActive: player?.isActive === true,
            hadPendingDraw: locks.pending,
            hadDeferredCompletion: locks.deferred,
            hadCardDebtLock: locks.debt,
            debt,
        };
    };
    const finalizePlayerTurnExit = (roomName, uid, wasActive, _reason) => {
        if (!wasActive)
            return false;
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return false;
        return advanceTurnToNextEligible(roomName, uid, { skipDisconnected: true });
    };
    const surrender = (roomName, uid) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return { ok: false, reason: 'not-in-game' };
        const player = room.players.find((p) => p.uid === uid);
        if (!player)
            return { ok: false, reason: 'player-not-found' };
        const state = cancelPlayerCardState(roomName, uid, 'player-surrendered');
        runtime.returnAssetsToBank(roomName, player);
        player.surrendered = true;
        player.isActive = false;
        player.inCardDraw = false;
        runtime.emitToRoom(roomName, 'player-surrendered', {
            uid: player.uid,
            name: player.name,
            message: `${player.name} has surrendered and is now watching`,
        });
        const winCheck = runtime.checkWinCondition(roomName);
        if (winCheck.hasWinner && winCheck.winner) {
            runtime.endGame(roomName, winCheck.winner, 'last-standing');
            return { ok: true, gameEnded: true, turnPassed: false };
        }
        const turnPassed = finalizePlayerTurnExit(roomName, uid, state.wasActive, 'player-surrendered');
        if (!turnPassed)
            runtime.emitUpdateRooms(roomName);
        return { ok: true, gameEnded: false, turnPassed };
    };
    const leaveGame = (roomName, uid) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return { ok: false, reason: 'not-in-game' };
        const player = room.players.find((p) => p.uid === uid);
        if (!player)
            return { ok: false, reason: 'player-not-found' };
        const state = cancelPlayerCardState(roomName, uid, 'player-left');
        runtime.returnAssetsToBank(roomName, player);
        player.surrendered = true;
        player.disconnected = true;
        player.isActive = false;
        player.inCardDraw = false;
        const activePlayers = room.players.filter((p) => !p.surrendered && !p.bankrupt);
        if (activePlayers.length === 1) {
            runtime.endGame(roomName, activePlayers[0], 'last-standing');
            return { ok: true, gameEnded: true, turnPassed: false };
        }
        const turnPassed = finalizePlayerTurnExit(roomName, uid, state.wasActive, 'player-left');
        runtime.emitUpdateRooms(roomName);
        return { ok: true, gameEnded: false, turnPassed };
    };
    const payDebt = (roomName, uid, ownerUid, amount, propertyIndex, debtId) => {
        const room = runtime.getRoom(roomName);
        if (!room || room.status !== 'in-game')
            return { ok: false, reason: 'room-unavailable' };
        const validation = runtime.debtLedger.validatePendingDebt(roomName, uid, ownerUid, amount, propertyIndex, debtId);
        if (!validation.ok || !validation.debt) {
            return { ok: false, reason: validation.reason || 'invalid-debt' };
        }
        const debt = validation.debt;
        const payment = applyPendingDebtPayment(room, debt);
        if (!payment.ok)
            return { ok: false, reason: payment.reason || 'payment-failed' };
        // Remove the timeout and then the debt record before turn completion so a
        // duplicate pay-debt request or old timeout can never pay/advance twice.
        cancelDebtTimeoutForDebt(debt, 'card-debt-paid');
        runtime.debtLedger.cancelDebt(roomName);
        runtime.emitToRoom(roomName, 'debt-paid', {
            fromUid: uid,
            toUid: ownerUid,
            amount,
            propertyIndex,
        });
        if (debt.source === 'card') {
            const turnCompleted = runtime
                .getCardDraw()
                .completePendingDebtTurn(roomName, uid, 'card-debt-paid');
            if (!turnCompleted) {
                // Lock was already invalidated/cancelled; never fall back to a second
                // direct next-turn emission.
                runtime.emitUpdateRooms(roomName);
            }
            return { ok: true, debtSource: debt.source, turnCompleted };
        }
        const turnPassed = advanceTurnToNextEligible(roomName, uid, { skipDisconnected: false });
        if (!turnPassed)
            runtime.emitUpdateRooms(roomName);
        return { ok: true, debtSource: debt.source, turnPassed };
    };
    return {
        advanceTurnToNextEligible,
        completeHumanCardTurn,
        cancelPlayerCardState,
        finalizePlayerTurnExit,
        surrender,
        leaveGame,
        payDebt,
        scheduleDebtTimeout,
        cancelDebtTimeoutForDebt,
        getPendingDebtReplay,
        emitPendingDebtToSocket,
    };
}
