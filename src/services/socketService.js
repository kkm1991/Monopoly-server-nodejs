let ioInstance = null;
export const initSocketService = (io) => {
    ioInstance = io;
};
export const getIO = () => {
    if (!ioInstance) {
        throw new Error("Socket.io not initialized. Call initSocketService first.");
    }
    return ioInstance;
};
// Helpful broadcasts
export const broadcastToRoom = (roomName, event, payload) => {
    getIO().to(roomName).emit(event, payload);
};
/**
 * Deliver a private event directly to a live socket instance. Socket.IO's
 * room broadcast (`io.to(id)`) also targets a room with the same name, so any
 * socket that joined such a room would receive a copy. Addressing the socket
 * registry entry avoids that room-name collision.
 */
export const emitToConnectedSocket = (io, socketId, event, payload) => {
    if (!io || typeof socketId !== 'string' || socketId.length === 0)
        return false;
    const sockets = io?.sockets?.sockets;
    const target = sockets && typeof sockets.get === 'function' ? sockets.get(socketId) : sockets?.[socketId];
    if (!target || typeof target.emit !== 'function')
        return false;
    target.emit(event, payload);
    return true;
};
export const emitToSocket = (socketId, event, payload) => emitToConnectedSocket(getIO(), socketId, event, payload);
