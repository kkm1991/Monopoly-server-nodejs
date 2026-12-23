// Centralize game state
export const rooms = {};
export const gameTimers = {};
export const propertyBuildings = {};
export const voiceChannels = {};
export const voiceMessageChunks = {};
export const processingBots = new Set();
export const pendingPurchases = {};
// M2a (H-4): `startedBy` records which verified player opened the auction, so
// `end-auction` can distinguish the auctioneer from an unrelated member.
// Each auction is also bound to its originating room instance via `BoundAuction`.
export const activeAuctions = {};
export const animatingPlayers = {};
export const turnCooldowns = {};
// M4 (R-2): rooms whose `start-game` has passed validation but is still awaiting
// coin deduction. Claimed synchronously before the first `await` so a second
// start cannot charge entry fees twice.
export const startingGames = new Set();
