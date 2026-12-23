export function createBotTurnService(runtime) {
    const recoveryInFlight = new Set();
    const recoveryHandled = new Set();
    const isSameTurn = (room, botUid, expectedRoom, expectedGameStartTime, expectedGeneration) => {
        if (!room || room !== expectedRoom || room.status !== 'in-game')
            return false;
        if (room.gameStartTime !== expectedGameStartTime)
            return false;
        if (runtime.getCardDraw().getRoomGeneration(room.name) !== expectedGeneration)
            return false;
        const player = room.players.find((p) => p.uid === botUid);
        return !!player && player.isActive === true && !player.bankrupt && !player.surrendered;
    };
    const startBotCardDraw = async (params) => {
        const { roomName, botUid, deckType, expectedRoom, expectedGameStartTime, expectedGeneration, cooldownMs, } = params;
        let room = runtime.getRoom(roomName);
        if (!isSameTurn(room, botUid, expectedRoom, expectedGameStartTime, expectedGeneration)) {
            return { status: 'aborted', reason: 'room-or-player-changed' };
        }
        const cardDraw = runtime.getCardDraw();
        if (runtime.debtLedger.hasDebt(roomName, botUid) ||
            cardDraw.hasPendingDraw(roomName, botUid) ||
            cardDraw.hasBlockingTurnState(roomName, botUid)) {
            return { status: 'blocked', reason: 'turn-locked' };
        }
        const pending = cardDraw.beginDraw(roomName, botUid, deckType, { mode: 'bot' });
        if (pending) {
            runtime.beginBotProcessing(roomName, botUid, cooldownMs);
            return { status: 'started', pending };
        }
        // beginDraw returned null. Recheck room identity/status, lifecycle epoch,
        // gameStartTime, and active player before attempting any recovery.
        room = runtime.getRoom(roomName);
        if (!isSameTurn(room, botUid, expectedRoom, expectedGameStartTime, expectedGeneration)) {
            return { status: 'aborted', reason: 'room-or-player-changed' };
        }
        if (runtime.debtLedger.hasDebt(roomName, botUid) ||
            cardDraw.hasPendingDraw(roomName, botUid) ||
            cardDraw.hasBlockingTurnState(roomName, botUid)) {
            return { status: 'blocked', reason: 'turn-locked' };
        }
        const recoveryKey = `${roomName}:${botUid}:${expectedGeneration}:${expectedGameStartTime ?? 0}:${room.lastTurnTimestamp ?? 0}`;
        if (recoveryHandled.has(recoveryKey)) {
            return { status: 'recovery-handled' };
        }
        if (recoveryInFlight.has(recoveryKey)) {
            return { status: 'recovery-pending' };
        }
        recoveryInFlight.add(recoveryKey);
        try {
            await runtime.passBotTurn(roomName, botUid);
            recoveryHandled.add(recoveryKey);
            return { status: 'recovered' };
        }
        catch (error) {
            runtime.onError?.(error, 'bot-card-draw-null-recovery');
            return { status: 'recovery-failed', reason: 'pass-turn-failed' };
        }
        finally {
            recoveryInFlight.delete(recoveryKey);
        }
    };
    return {
        startBotCardDraw,
        hasRecoveryInFlight: (roomName, botUid) => Array.from(recoveryInFlight).some((key) => key.startsWith(`${roomName}:${botUid}:`)),
    };
}
