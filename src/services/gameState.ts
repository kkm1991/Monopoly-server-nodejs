import { Room } from '../types/index.js';

// Centralize game state
export const rooms: Record<string, Room> = {};
export const gameTimers: Record<string, NodeJS.Timeout> = {};
export const propertyBuildings: Record<string, Record<number, number>> = {};
export const voiceChannels: Record<string, Set<string>> = {};
export const voiceMessageChunks: Record<string, { chunks: Buffer[]; timestamp: number }> = {};
export const processingBots = new Set<string>();
export const pendingPurchases: Record<string, Set<number>> = {};
// M2a (H-4): `startedBy` records which verified player opened the auction, so
// `end-auction` can distinguish the auctioneer from an unrelated member.
export const activeAuctions: Record<string, { propertyIndex: number; currentBid: number; highestBidder: string | null; bids: Array<{ uid: string; name: string; amount: number }>; active: boolean; endTime: number; startedBy?: string }> = {};
export const animatingPlayers: Record<string, Set<string>> = {};
export const turnCooldowns: Record<string, number> = {};
// M4 (R-2): rooms whose `start-game` has passed validation but is still awaiting
// coin deduction. Claimed synchronously before the first `await` so a second
// start cannot charge entry fees twice.
export const startingGames = new Set<string>();
