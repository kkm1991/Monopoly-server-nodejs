import { rooms, gameTimers, activeAuctions, propertyBuildings } from './gameState.js';
import { cancelAuctionForRoomInstance } from './auctionLifecycleService.js';
import { buildPublicRoomsSnapshot } from './publicRoomService.js';
import { updatePlayerStats, rewardPlayers } from './dbService.js';
import { broadcastToRoom } from './socketService.js';
import { calculateRent as calculateRentPure, hasColorMonopoly as hasColorMonopolyPure, findPropertyOwner, checkWinConditionForRoom, } from '../rules/rentRules.js';
import { findWealthiestPlayer } from '../rules/winnerRules.js';
// M0 extraction: rent/ownership/win-condition logic moved to src/rules/rentRules.ts
// as pure functions that take the room explicitly. The exports below keep their
// original signatures and delegate only - no behaviour changes.
export { findPropertyOwner };
const gameEndCleanupCallbacks = new Set();
export const registerGameEndCleanup = (callback) => {
    gameEndCleanupCallbacks.add(callback);
    return () => {
        gameEndCleanupCallbacks.delete(callback);
    };
};
const runGameEndCleanup = (roomName, reason, room) => {
    for (const callback of Array.from(gameEndCleanupCallbacks)) {
        try {
            callback(roomName, reason, room);
        }
        catch (error) {
            console.error(`Game-end cleanup failed for ${roomName}:`, error);
        }
    }
};
export const hasColorMonopoly = (room, playerUid, color) => hasColorMonopolyPure(room, playerUid, color);
export const calculateRent = (room, propertyIndex, roomName, diceRoll = 0, buildingLevel = 0) => calculateRentPure(room, propertyIndex, roomName, diceRoll, buildingLevel);
export { railroads, nearestCell, utilities, nearestUtility } from '../rules/boardRules.js';
export const checkWinCondition = (roomName) => checkWinConditionForRoom(rooms[roomName]);
export const resolveWinnerEffect = (winner) => {
    const effect = winner.equippedItems?.effect;
    return typeof effect === 'string' && effect.length > 0 ? effect : 'default';
};
export const endGame = async (roomName, winner, reason) => {
    const room = rooms[roomName];
    if (!room)
        return;
    // Set guards FIRST to prevent race conditions
    if (room.status === "finished" && room.winner) {
        console.log(`\u26a0\ufe0f Game already ended in ${roomName}, skipping duplicate endGame call`);
        return;
    }
    if (room.statsUpdated) {
        console.log(`\u26a0\ufe0f Player stats already updated for ${roomName}, skipping`);
        return;
    }
    // Mark as finished and stats updated BEFORE any async operations
    room.status = "finished";
    room.winner = winner.uid;
    room.statsUpdated = true;
    const now = new Date().toISOString();
    const gameStartTime = room.gameStartTime || Date.now();
    const gameDurationSeconds = Math.floor((Date.now() - gameStartTime) / 1000);
    if (gameTimers[roomName]) {
        clearTimeout(gameTimers[roomName]);
        delete gameTimers[roomName];
    }
    if (gameTimers[roomName + "_duration"]) {
        clearTimeout(gameTimers[roomName + "_duration"]);
        delete gameTimers[roomName + "_duration"];
    }
    // Cancel/invalidate pending card draws, deferred auto-draw completion timers,
    // and pending card-debt workflows before any game-ended broadcast or async
    // work. Already-scheduled callbacks become no-ops via coordinator epochs.
    runGameEndCleanup(roomName, `game-ended:${reason}`, room);
    cancelAuctionForRoomInstance(activeAuctions, roomName, room);
    const playerData = room.players.map(p => ({
        uid: p.uid,
        name: p.name,
        money: p.money,
        position: p.position,
        properties: p.inventory.properties?.length || 0,
        surrendered: p.surrendered || false,
        isWinner: p.uid === winner.uid,
    }));
    broadcastToRoom(roomName, "game-ended", {
        winner: {
            uid: winner.uid,
            name: winner.name,
            money: winner.money,
            properties: winner.inventory.properties?.length || 0,
            effect: resolveWinnerEffect(winner),
        },
        reason,
        roomName,
        gameDurationSeconds,
        minDurationMet: room.minDurationMet || false,
        totalPlayers: room.originalPlayerCount || room.players.length,
        players: playerData,
        endedAt: now,
        ranked: room.gameRules?.ranked !== false,
    });
    console.log(`\ud83c\udfc6 Game ended in ${roomName}! Winner: ${winner.name} (${reason}) | Ranked: ${room.gameRules?.ranked !== false}`);
    console.log(`\u23f1\ufe0f Game duration: ${gameDurationSeconds}s | Min duration met: ${room.minDurationMet || false}`);
    const isRanked = room.gameRules?.ranked !== false; // defaults to true
    if (room.minDurationMet) {
        // Only update rankings if this is a ranked game
        if (isRanked) {
            const gameId = `${roomName}_${room.gameStartTime || Date.now()}`;
            console.log(`\ud83d\udcca Updating stats for game: ${gameId}`);
            await updatePlayerStats({ uid: winner.uid, name: winner.name }, room.players.map(p => ({
                uid: p.uid,
                name: p.name,
                money: p.money,
                surrendered: p.surrendered,
                isBot: p.isBot
            })), gameId);
        }
        else {
            console.log(`\ud83c\udfae Unranked game in ${roomName} \u2014 skipping ranking update`);
        }
        const coinsCost = room.gameRules?.coinsCost ?? 50;
        const { winnerReward } = await rewardPlayers(winner.uid, room.players, coinsCost, room.originalPlayerCount);
        if (winnerReward > 0) {
            broadcastToRoom(roomName, "coins-awarded", { amount: winnerReward, winnerUid: winner.uid });
        }
    }
    else {
        console.log(`\u23ed\ufe0f Game ended too early (${gameDurationSeconds}s). Stats and coins NOT updated.`);
        broadcastToRoom(roomName, "game-ended-early", {
            message: "၅ မိနစ်ထက်ပိုမကြာသောကြောင့် coins မရပါ Rankings score သာရမည်။",
            durationSeconds: gameDurationSeconds
        });
    }
    // --- ROOM CLEANUP LOGIC ---
    // Wait 60 seconds after game ends, then delete the room and redirect anyone still inside
    const CLEANUP_TIMEOUT = 60000; // 60 seconds
    const endedRoom = room;
    console.log(`🧹 Room cleanup scheduled for "${roomName}" in ${CLEANUP_TIMEOUT / 1000}s`);
    const cleanupTimer = setTimeout(() => {
        const finalRoom = rooms[roomName];
        // Never let an old game's cleanup delete a newer room that happens to reuse
        // the same room name.
        if (!finalRoom || finalRoom !== endedRoom)
            return;
        console.log(`🧹 Executing cleanup for room: ${roomName}`);
        // 1. Notify all clients still in the room to return to lobby
        broadcastToRoom(roomName, "kick-to-lobby", {
            message: "ဂိမ်းပြီးဆုံးသွားပြီဖြစ်သောကြောင့် Lobby သို့ပြန်ပို့ပေးပါမည်။"
        });
        // 2. Clear all timers
        if (gameTimers[roomName]) {
            clearTimeout(gameTimers[roomName]);
            delete gameTimers[roomName];
        }
        if (gameTimers[roomName + "_duration"]) {
            clearTimeout(gameTimers[roomName + "_duration"]);
            delete gameTimers[roomName + "_duration"];
        }
        // 3. Cancel any auction still bound to this room and delete the room
        cancelAuctionForRoomInstance(activeAuctions, roomName, endedRoom);
        delete rooms[roomName];
        // 4. Update the lobby list for everyone through the public serializer
        import('./socketService.js').then(({ getIO }) => {
            getIO().emit("update-rooms", {
                rooms: buildPublicRoomsSnapshot(rooms, propertyBuildings),
                serverTime: Date.now(),
            });
        }).catch(e => {
            console.error("Failed to emit room update during cleanup:", e);
        });
        console.log(`✅ Room "${roomName}" successfully cleaned up.`);
    }, CLEANUP_TIMEOUT);
    cleanupTimer.unref?.();
};
export const startGameTimer = (roomName) => {
    const room = rooms[roomName];
    if (!room)
        return;
    room.gameStartTime = Date.now();
    if (gameTimers[roomName]) {
        clearTimeout(gameTimers[roomName]);
    }
    if (gameTimers[roomName + "_duration"]) {
        clearTimeout(gameTimers[roomName + "_duration"]);
    }
    // Minimum duration timer (1 min) to qualify for rankings
    gameTimers[roomName] = setTimeout(() => {
        const room = rooms[roomName];
        if (!room || room.status !== "in-game")
            return;
        room.minDurationMet = true;
        console.log(`\u23f1\ufe0f Minimum 1-minute duration met for ${roomName} - games now qualify for rankings`);
        const activePlayers = room.players.filter(p => !p.surrendered && !p.bankrupt);
        if (activePlayers.length === 1) {
            endGame(roomName, activePlayers[0], "last-standing");
        }
    }, 1 * 60 * 1000);
    // Custom Game Rules Timer
    const customTimerMinutes = room.gameRules?.timer;
    if (customTimerMinutes && customTimerMinutes !== "unlimited") {
        const timerMs = customTimerMinutes * 60 * 1000;
        gameTimers[roomName + "_duration"] = setTimeout(() => {
            const room = rooms[roomName];
            if (!room || room.status !== "in-game")
                return;
            console.log(`\u23f1\ufe0f Custom timer (${customTimerMinutes}m) ended for ${roomName}`);
            const activePlayers = room.players.filter(p => !p.surrendered && !p.bankrupt);
            if (activePlayers.length === 0)
                return;
            // M0 extraction: cash + property face value, first player wins ties
            const wealthiestPlayer = findWealthiestPlayer(activePlayers);
            if (!wealthiestPlayer)
                return;
            endGame(roomName, wealthiestPlayer, "time-limit");
        }, timerMs);
        console.log(`\u23f1\ufe0f Custom game timer started: ${customTimerMinutes} minutes for ${roomName}`);
    }
    console.log(`\u23f1\ufe0f 1-minute minimum duration timer started for ${roomName}`);
};
