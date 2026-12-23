import { serializePublicRoom } from '../services/publicRoomService.js';
// In-memory game state
export const rooms = {};
export const gameTimers = {};
export const propertyBuildings = {};
export const voiceChannels = {};
export const voiceMessageChunks = {};
export const processingBots = new Set();
export const pendingPurchases = {};
export const activeAuctions = {};
export const animatingPlayers = {};
// Helper functions
export const deduplicatePlayers = (players) => {
    return players.reduce((acc, player) => {
        if (!acc.find(p => p.uid === player.uid)) {
            acc.push(player);
        }
        return acc;
    }, []);
};
// Game state emitter helper
let ioInstance = null;
export const setIO = (io) => {
    ioInstance = io;
};
export const getIO = () => {
    if (!ioInstance) {
        throw new Error('IO not initialized');
    }
    return ioInstance;
};
export const emitRooms = () => {
    if (!ioInstance)
        return;
    const deduplicatedRooms = {};
    for (const [roomName, room] of Object.entries(rooms)) {
        // Hide finished rooms from the lobby list
        if (room.status === "finished")
            continue;
        const publicRoom = serializePublicRoom(room);
        deduplicatedRooms[roomName] = {
            ...publicRoom,
            players: deduplicatePlayers(Array.isArray(publicRoom.players) ? publicRoom.players : []),
        };
    }
    ioInstance.emit("update-rooms", { rooms: deduplicatedRooms, serverTime: Date.now() });
};
export const emitRoomsToSocket = (socket) => {
    if (!ioInstance)
        return;
    const deduplicatedRooms = {};
    for (const [roomName, room] of Object.entries(rooms)) {
        // Hide finished rooms from the lobby list
        if (room.status === "finished")
            continue;
        const publicRoom = serializePublicRoom(room);
        deduplicatedRooms[roomName] = {
            ...publicRoom,
            players: deduplicatePlayers(Array.isArray(publicRoom.players) ? publicRoom.players : []),
        };
    }
    socket.emit("update-rooms", { rooms: deduplicatedRooms, serverTime: Date.now() });
};
export const broadcastToRoom = (roomName, event, data) => {
    if (!ioInstance)
        return;
    ioInstance.to(roomName).emit(event, data);
};
