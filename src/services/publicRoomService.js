/**
 * Fields that exist only for server-side authority and must never be included
 * in public room snapshots or `update-rooms` broadcasts.
 */
export const SERVER_ONLY_ROOM_FIELDS = ['pendingCardOffers', 'pendingTradeOffers'];
/**
 * Participant fields that are internal routing details and must never be
 * exposed in public room snapshots. Private events are delivered through the
 * server's live socket registry instead of public socket-id room addressing.
 */
export const SERVER_ONLY_PARTICIPANT_FIELDS = ['socketId'];
const clonePlayer = (player) => {
    if (!player || typeof player !== 'object')
        return player;
    const publicPlayer = { ...player };
    for (const field of SERVER_ONLY_PARTICIPANT_FIELDS) {
        delete publicPlayer[field];
    }
    const inventory = publicPlayer.inventory;
    return {
        ...publicPlayer,
        inventory: inventory && typeof inventory === 'object'
            ? {
                ...inventory,
                chanceCards: Array.isArray(inventory.chanceCards)
                    ? [...inventory.chanceCards]
                    : inventory.chanceCards,
                communityChestCards: Array.isArray(inventory.communityChestCards)
                    ? [...inventory.communityChestCards]
                    : inventory.communityChestCards,
                properties: Array.isArray(inventory.properties)
                    ? [...inventory.properties]
                    : inventory.properties,
            }
            : inventory,
    };
};
/**
 * Authoritative public room serializer. Returns a copy containing only public
 * state; server-only offer maps are removed by an explicit denylist so they can
 * never leak through shallow object spreads.
 */
export function serializePublicRoom(room, buildings) {
    if (!room || typeof room !== 'object')
        return {};
    const publicRoom = {};
    for (const [key, value] of Object.entries(room)) {
        if (SERVER_ONLY_ROOM_FIELDS.includes(key))
            continue;
        if (key === 'players' && Array.isArray(value)) {
            publicRoom[key] = value.map(clonePlayer);
        }
        else if (key === 'viewers' && Array.isArray(value)) {
            publicRoom[key] = value.map(clonePlayer);
        }
        else {
            publicRoom[key] = value;
        }
    }
    // Buildings live in a room-keyed server map rather than on the room object.
    // Expose only an immutable public copy so player/spectator snapshots share
    // the same authoritative building levels without exposing server state.
    const buildingState = buildings || room.propertyBuildings;
    if (buildingState && typeof buildingState === 'object') {
        publicRoom.propertyBuildings = { ...buildingState };
    }
    return publicRoom;
}
export function buildPublicRoomsSnapshot(rooms, buildingsByRoom) {
    const snapshot = {};
    for (const [roomName, room] of Object.entries(rooms)) {
        if (!room)
            continue;
        snapshot[roomName] = serializePublicRoom(room, buildingsByRoom?.[roomName]);
    }
    return snapshot;
}
export function buildPublicRoomsUpdatePayload(rooms, now = () => Date.now(), buildingsByRoom) {
    return {
        rooms: buildPublicRoomsSnapshot(rooms, buildingsByRoom),
        serverTime: now(),
    };
}
