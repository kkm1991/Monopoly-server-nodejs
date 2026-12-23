import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";

import { updatePlayerStats, fetchPlayerWins, fetchPlayerEconomy, fetchPlayerEconomyOrNull, rewardPlayers } from './src/services/dbService.js';

const app = express();
const __serverStartedGlobally = !(globalThis as any).__MYANMOD_SERVER_TEST_NO_START__;
const NODE_ENV = process.env.NODE_ENV || "development";
const isProdLike = NODE_ENV === 'production' || 
                   process.env.CLIENT_API_URL?.includes('myanmarpoly') || 
                   process.env.CLIENT_API_URL?.includes('khaingkyawmin') ||
                   process.env.CLIENT_API_URL?.includes('vercel.app');

const DEFAULT_API_URL = isProdLike
  ? (process.env.CLIENT_API_URL || "https://myanmarpoly.online")
  : "http://127.0.0.1:3000";

const CLIENT_API_URL = process.env.CLIENT_API_URL || DEFAULT_API_URL;

// ================= DATABASE / PERSISTENCE =================
// Using client-side Neon PostgreSQL via API calls

// API endpoint to get player rankings (for dashboard) - proxy to client API
app.get("/api/rankings", async (req, res) => {
  try {
    const response = await fetch(`${CLIENT_API_URL}/api/rankings`, {
      headers: {
        "x-api-key": process.env.SERVER_API_KEY || ""
      }
    });
    if (!response.ok) throw new Error("Failed to fetch from client API");
    const data = await response.json();
    res.json(data);
  } catch (error) {
    console.error("Error proxying rankings:", error);
    res.status(500).json({ error: "Failed to fetch rankings" });
  }
});

// API endpoint to get individual player stats - proxy to client API
app.get("/api/player/:uid/stats", async (req, res) => {
  const { uid } = req.params;
  try {
    const response = await fetch(`${CLIENT_API_URL}/api/rankings`, {
      headers: {
        "x-api-key": process.env.SERVER_API_KEY || ""
      }
    });
    if (!response.ok) throw new Error("Failed to fetch from client API");
    const data = await response.json();
    const player = data.rankings?.find((r: any) => r.uid === uid);
    if (!player) {
      return res.status(404).json({ error: "Player not found" });
    }
    res.json({ uid, ...player });
  } catch (error) {
    console.error("Error proxying player stats:", error);
    res.status(500).json({ error: "Failed to fetch player stats" });
  }
});

const PORT = process.env.PORT || 4000;
const SERVER_START_TIME = Date.now();
// Server capacity config for e2-micro (2 vCPUs, 1 GB Memory)
const MAX_CONNECTIONS = parseInt(process.env.MAX_CONNECTIONS || "500");
const CAPACITY_WARNING_THRESHOLD = 0.8; // 80% = warn
const CAPACITY_BLOCK_THRESHOLD = 0.95; // 95% = block room creation

// Voice feature tracking (module level)
const voiceChannels: Record<string, Set<string>> = {};
// M2a (M-6): each in-flight voice message records its owner so only that
// socket/user may append chunks, plus the room it will be published to.
const voiceMessageChunks: Record<
  string,
  { chunks: Buffer[]; timestamp: number; ownerUid: string; ownerSocketId: string; roomName: string }
> = {};
// Configure CORS with dynamic origin matching for credentials support
const allowedOrigins = [
  "https://monopoly-project-phi.vercel.app",
  "https://monopoly-project-git-main-kkm1991s-projects.vercel.app",
  "https://www.myanmarpoly.online",
  "https://myanmarpoly.online",
  "https://khaingkyawmin.com",
  "https://www.khaingkyawmin.com",
  "https://socket.khaingkyawmin.com"
];

const corsOrigins = (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
  // Allow requests with no origin (like mobile apps or curl)
  if (!origin) return callback(null, true);
  
  if (allowedOrigins.includes(origin) || NODE_ENV !== "production") {
    callback(null, true);
  } else {
    console.warn(`🚫 CORS blocked origin: ${origin}`);
    callback(new Error("Not allowed by CORS"));
  }
};

// Apply CORS middleware to Express app for HTTP API endpoints
app.use(cors({
  origin: corsOrigins,
  methods: ["GET", "POST"],
  credentials: true
}));

/**
 * POST /internal/admin-push  (M2a)
 *
 * Server-to-server only: called by the Next.js API route, never by a browser.
 * The handler trusts nothing from the caller beyond a claim of identity, which
 * it re-verifies against `users.role` before delivering anything, so a leaked
 * internal key alone cannot push notifications.
 */
app.post("/internal/admin-push", async (req, res) => {
  const auth = verifyInternalRequest(
    req.headers["x-internal-key"],
    process.env.SERVER_API_KEY,
    req.headers["x-requester-uid"],
  );

  if (!auth.ok) {
    console.warn(`[SECURITY] Rejected internal admin-push (${auth.reason})`);
    return res.status(auth.status).json({ error: "Not authorized" });
  }

  // Independent authority check: the requester must be an admin *right now*.
  if (!(await isAdminUser(auth.requesterUid))) {
    console.warn(`[SECURITY] Internal admin-push refused: requester lacks the admin role`);
    return res.status(403).json({ error: "Not authorized" });
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const outcome = adminPush.authorize(
    { notification: body.notification, targetUserId: body.targetUserId },
    true,
  );

  if (!outcome.ok) {
    const status = outcome.reason === "rate-limited" ? 429 : outcome.reason === "unauthorized" ? 403 : 400;
    return res.status(status).json({ error: "Invalid notification payload", reason: outcome.reason });
  }

  const notification = sanitizeNotification((body.notification ?? {}) as unknown);
  if (!notification) {
    return res.status(400).json({ error: "Invalid notification payload" });
  }

  let delivered = 0;
  if (outcome.scope === "user") {
    const target = onlineUsers.get(body.targetUserId as string);
    if (target) {
      for (const sid of target.socketIds) {
        if (emitToConnectedSocket(io, sid, "new-notification", notification)) {
          delivered += 1;
        }
      }
    }
  } else {
    for (const [, userData] of onlineUsers.entries()) {
      for (const sid of userData.socketIds) {
        if (emitToConnectedSocket(io, sid, "new-notification", notification)) {
          delivered += 1;
        }
      }
    }
  }

  // `emit` confirms the server queued the packet; it is not a delivery receipt
  // from each client. `delivered` therefore counts sockets, not acknowledgements.
  return res.json({ ok: true, scope: outcome.scope, delivered });
});

 

const server = createServer((req, res) => {
  // Health check endpoint for Render.com
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ 
      status: "healthy", 
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: NODE_ENV
    }));
    return;
  }
  
  // Server stats endpoint for admin dashboard
  if (req.url === "/api/server/stats" && req.method === "GET") {
    // Verify API key for security
    const authHeader = req.headers["x-api-key"];
    if (authHeader !== process.env.SERVER_API_KEY) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden" }));
      return;
    }

    const memUsage = process.memoryUsage();
    const connectedSockets = io?.engine?.clientsCount || 0;
    const capacityRatio = connectedSockets / MAX_CONNECTIONS;
    
    const roomList = Object.entries(rooms as Record<string, Room>).map(([name, room]) => ({
      name,
      status: room.status,
      playerCount: room.players.length,
      maxPlayers: room.maxPlayers,
    }));

    const activeGames = roomList.filter(r => r.status === "in-game").length;
    const waitingRooms = roomList.filter(r => r.status === "waiting").length;
    const totalPlayersInRooms = roomList.reduce((sum, r) => sum + r.playerCount, 0);

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      machine: {
        type: "e2-micro",
        vCPUs: 2,
        memoryGB: 1,
        cpuPlatform: "Intel Broadwell",
        architecture: "x86/64",
      },
      capacity: {
        maxConnections: MAX_CONNECTIONS,
        currentConnections: connectedSockets,
        capacityRatio: Math.round(capacityRatio * 100) / 100,
        warningThreshold: CAPACITY_WARNING_THRESHOLD,
        blockThreshold: CAPACITY_BLOCK_THRESHOLD,
        status: capacityRatio >= CAPACITY_BLOCK_THRESHOLD ? "critical" : capacityRatio >= CAPACITY_WARNING_THRESHOLD ? "warning" : "healthy",
        roomCreationAllowed: capacityRatio < CAPACITY_BLOCK_THRESHOLD,
      },
      server: {
        uptime: process.uptime(),
        startTime: new Date(SERVER_START_TIME).toISOString(),
        environment: NODE_ENV,
        nodeVersion: process.version,
        pid: process.pid,
      },
      memory: {
        rss: Math.round(memUsage.rss / 1024 / 1024),
        heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
        heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
        external: Math.round(memUsage.external / 1024 / 1024),
        maxRSS: 1024, // 1GB machine
      },
      rooms: {
        total: roomList.length,
        activeGames,
        waitingRooms,
        totalPlayersInRooms,
        list: roomList,
      },
      onlineUsers: onlineUsers.size,
      timestamp: new Date().toISOString(),
    }));
    return;
  }

  // Root endpoint
  if (req.url === "/" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ 
      message: "Monopoly Socket Server",
      version: "1.0.0",
      status: "running"
    }));
    return;
  }
  
  // Pass all other requests to Express app (handles /api/rankings, /api/player/*)
  app(req, res);
});

const io = new Server(server, {
  cors: { 
    origin: corsOrigins,
    methods: ["GET", "POST"],
    credentials: true
  },
  transports: ["websocket", "polling"],
  // Aggressive ping settings to keep Render connection alive
  pingTimeout: 30000,   // 30 seconds - faster detection of closed browsers
  pingInterval: 10000,  // 10 seconds - frequent keep-alive pings
  // Connection recovery settings
  connectTimeout: 30000,
  maxHttpBufferSize: 1e6,
  // Allow upgrade from polling to websocket for reliability
  allowUpgrades: true,
  perMessageDeflate: false // Disable compression to reduce overhead
});

import { initSocketService, broadcastToRoom, emitToConnectedSocket } from './src/services/socketService.js';
import { AdminPushAuthorizer, sanitizeNotification } from './src/security/adminAuthorization.js';
import { consumeTicket, startTicketCleanup } from './src/security/ticketStore.js';
import { isAdminUser, getUsernameByUid, areFriends } from './src/security/adminRole.js';
import { authorizePlayerAction, ownsPlayer, isRoomHost, selectNextHost } from './src/security/socketIdentity.js';
import {
  authorizeGameplayParticipant,
  authorizeRoomParticipant,
  isActivePlayerUid,
  resolveRoomParticipant,
  resolveRoomRole,
} from './src/security/roomRoles.js';
import { buildTrustedEquippedItems, refreshPlayersCosmeticsBeforeStart, resolveCosmeticsUpdate } from './src/security/cosmeticsUpdate.js';
import { verifyInternalRequest } from './src/security/internalAuth.js';
import { settleBankruptcy, findNextTurnIndex } from './src/rules/bankruptcyRules.js';
initSocketService(io);

// M2a: every Socket.IO connection must present a single-use ticket. This runs
// before any handler is registered, so an unauthenticated socket never reaches
// gameplay code. There is no bypass: a missing, malformed, expired, reused or
// unknown ticket - and any database failure - rejects the connection.
io.use(async (socket, next) => {
  const ticket = (socket.handshake.auth as Record<string, unknown> | undefined)?.ticket;
  const result = await consumeTicket(ticket);

  if (!result.ok) {
    // Generic message: the client must not learn which check failed.
    return next(new Error('unauthorized'));
  }

  // Identity is bound here and only here. Handlers trust this, never a payload.
  socket.data.uid = result.uid;
  next();
});

startTicketCleanup();

// M2a: M1 payload hardening + rate limiting, now driven by the database role
// instead of a shared admin key. Hoisted so the internal HTTP endpoint below
// can use the same instance.
const adminPush = new AdminPushAuthorizer();

const chanceDeck = [...Array(16)].map((_, i) => i + 1);
const communityDeck = [...Array(16)].map((_, i) => i + 1);
const drawCard = (deck: number[]) => {
  if (deck.length === 0) {
    // Refill deck if empty
    for (let i = 1; i <= 16; i++) deck.push(i);
    console.log("Deck refilled!");
  }
  const index = Math.floor(Math.random() * deck.length);
  console.log("random Card generated: " + deck[index]);
  return deck.splice(index, 1)[0];
};

// Chance (ကံစမ်းမဲ) ကတ်များ၏ Logic
import { propertyRentData, colorGroups } from './src/utils/constants.js';
import type { Player, CardOffer, Room } from './src/types/index.js';

// In-memory rooms
import { rooms, gameTimers, propertyBuildings, activeAuctions, pendingPurchases, animatingPlayers, turnCooldowns, startingGames } from './src/services/gameState.js';
// M4: R-1 (turn ownership) and R-2 (duplicate start) guards, extracted so the
// decision logic is unit-tested directly rather than by source inspection.
import { verifyActiveTurn, claimGameStart, releaseGameStart, planEntryFees } from './src/services/gameGuards.js';

// Online user tracking for friends system: userId -> { socketIds, friendIds }
// M2a: presence is keyed by the verified `socket.data.uid`, and a user may hold
// several sockets (phone + laptop). A user is online while the set is non-empty
// and only becomes offline when the last socket goes away.
//
// ============================================================================
// I-2: SINGLE-INSTANCE ASSUMPTION — READ BEFORE SCALING
// ============================================================================
// This Map, `rooms`, `activeAuctions`, `voiceChannels`, `voiceMessageChunks`
// and `animatingPlayers` are PLAIN IN-PROCESS STATE. They are not replicated and
// there is no Socket.IO adapter configured (see the `new Server(...)` options
// below: no `adapter` property, no Redis dependency in package.json).
//
// That is safe for exactly ONE server process. With two or more instances
// behind a load balancer:
//   * presence is fragmented — a user on instance A is invisible to friends
//     connected to instance B, shown as offline;
//   * `io.to(roomName).emit(...)` only reaches sockets on the emitting process,
//     so players in the same room on different instances see divergent game
//     state (silently, which is worse than an error);
//   * friend notifications, auctions, voice signalling and turn timers are all
//     per-process and would double-fire or miss targets.
//
// Multi-instance operation REQUIRES, at minimum: the Redis adapter
// (`@socket.io/redis-adapter`) so broadcasts cross processes; `rooms` and the
// other game state moved into shared storage; and sticky sessions if HTTP
// long-polling is left enabled (see `transports` below).
//
// This is NOT implemented, and must not be claimed. The socket ticket store is
// the exception: it is fully database-backed (`socket_tickets`), so single-use
// consumption is correct across any number of instances.
//
// The actual replica count of the Waifly deployment has NOT been verified from
// evidence in this repository. Do not assume one; confirm it before scaling.
// ============================================================================
const onlineUsers = new Map<string, { socketIds: Set<string>; friendIds: string[] }>();

/** Registers a socket for a verified user, returning true if they just came online. */
const registerOnlineSocket = (uid: string, socketId: string, friendIds: string[]): boolean => {
  const entry = onlineUsers.get(uid);
  if (entry) {
    entry.socketIds.add(socketId);
    entry.friendIds = friendIds;
    return false; // already online on another device
  }
  onlineUsers.set(uid, { socketIds: new Set([socketId]), friendIds });
  return true;
};

/** Removes a socket, returning the user's remaining socket ids (empty = offline). */
const unregisterOnlineSocket = (uid: string, socketId: string): { remaining: number; friendIds: string[] } => {
  const entry = onlineUsers.get(uid);
  if (!entry) return { remaining: 0, friendIds: [] };
  entry.socketIds.delete(socketId);
  if (entry.socketIds.size === 0) {
    onlineUsers.delete(uid);
    return { remaining: 0, friendIds: entry.friendIds };
  }
  return { remaining: entry.socketIds.size, friendIds: entry.friendIds };
};

// Helper to deduplicate players in a room by uid
const deduplicatePlayers = <T extends { uid: string }>(players: T[]): T[] => {
  return players.reduce((acc: T[], player) => {
    if (!acc.find(p => p.uid === player.uid)) {
      acc.push(player);
    }
    return acc;
  }, []);
};

// Helper to emit rooms with deduplicated players/viewers through the
// authoritative public serializer (which strips server-only offer maps).
const buildRoomListSnapshot = (): Record<string, any> => {
  const deduplicatedRooms: Record<string, any> = {};
  for (const [roomName, room] of Object.entries(rooms)) {
    const publicRoom = serializePublicRoom(room, propertyBuildings[roomName]);
    publicRoom.players = deduplicatePlayers(
      Array.isArray(publicRoom.players) ? publicRoom.players : [],
    );
    publicRoom.viewers = deduplicatePlayers(
      Array.isArray(publicRoom.viewers) ? publicRoom.viewers : [],
    );
    deduplicatedRooms[roomName] = publicRoom;
  }
  return deduplicatedRooms;
};

const buildPublicRoomsPayload = () => ({
  rooms: buildRoomListSnapshot(),
  serverTime: Date.now(),
});

// Helper to emit rooms with deduplicated players
const emitRooms = () => {
  io.emit("update-rooms", buildPublicRoomsPayload());
};

// Helper to emit rooms to a specific socket
const emitRoomsToSocket = (socket: any) => {
  socket.emit("update-rooms", buildPublicRoomsPayload());
};

// Route every direct update-rooms emission through the public serializer.
const emitRoomUpdate = (roomName: string) => {
  io.to(roomName).emit("update-rooms", buildPublicRoomsPayload());
};

const getParticipantSocketId = (room: any, uid: string): string | null => {
  const participant =
    (Array.isArray(room?.players) ? room.players.find((p: any) => p.uid === uid) : undefined) ||
    (Array.isArray(room?.viewers) ? room.viewers.find((v: any) => v.uid === uid) : undefined);
  const socketId = participant?.socketId;
  return typeof socketId === "string" && socketId.length > 0 && socketId !== "bot"
    ? socketId
    : null;
};

const emitPrivateParticipant = (
  room: any,
  uid: string,
  event: string,
  payload: any,
  fallbackSocket?: any,
) => {
  const socketId = getParticipantSocketId(room, uid);
  const delivered = socketId
    ? emitToConnectedSocket(io, socketId, event, payload)
    : false;
  if (!delivered && fallbackSocket) {
    fallbackSocket.emit(event, payload);
  }
};

const emitActionError = (
  socket: any,
  reason: string | undefined,
  messages: Record<string, string>,
  fallback = "Action not allowed",
) => {
  socket.emit("error", (reason && messages[reason]) || fallback);
};

// Private force-sell prompt: only the indebted active player receives the
// debt id/amount/deadline. Viewers and other players only see public events.
const emitForceSellRequiredToPlayer = (roomName: string, uid: string, payload: unknown): boolean => {
  const room = rooms[roomName];
  const target = room?.players.find((p) => p.uid === uid);
  if (!target || target.isBot || !target.socketId) return false;
  const targetSocket = io.sockets.sockets.get(target.socketId);
  if (!targetSocket) return false;
  targetSocket.emit("force-sell-required", payload);
  return true;
};

/**
 * M2a (L-4): host transfer.
 *
 * When the host leaves (explicitly or by disconnecting), the room would
 * otherwise keep a `creatorUid` that no longer belongs to anyone present, and
 * every host-only action — start, kick, add/remove bot, delete, auctions —
 * would be permanently unavailable. This promotes a remaining eligible player.
 *
 * Policy (only what the existing design safely implies):
 *   - the next host is a connected human player, never a bot;
 *   - disconnected, surrendered and bankrupt players are skipped;
 *   - if nobody is eligible the room keeps its previous `creatorUid`; the room
 *     is either empty (and about to be deleted) or has only bots left.
 *
 * There is deliberately no client-facing "make me host" event: promotion is
 * server-side only, so authority can never be requested by a client.
 */
const transferHostIfNeeded = (roomName: string, room: any, previousHostUid: string) => {
  if (!room || room.creatorUid !== previousHostUid) return;

  const nextHostUid = selectNextHost(previousHostUid, room.players);
  if (!nextHostUid) {
    console.log(`👑 No eligible player to take over as host in ${roomName}`);
    return;
  }

  room.creatorUid = nextHostUid;
  const newHost = room.players.find((p: any) => p.uid === nextHostUid);
  console.log(`👑 Host of ${roomName} transferred to ${newHost?.name ?? nextHostUid}`);

  io.to(roomName).emit("host-transferred", {
    roomName,
    previousHostUid,
    newHostUid: nextHostUid,
    newHostName: newHost?.name ?? "",
    message: `${newHost?.name ?? "A player"} is now the host`,
  });
};

// Removed local declarations of state variables already imported from gameState.js above




import { calculateRent, checkWinCondition, hasColorMonopoly, nearestCell, nearestUtility, railroads, utilities, findPropertyOwner, endGame, startGameTimer, registerGameEndCleanup } from './src/services/gameLogic.js';
import { registerTradeHandlers } from './src/controllers/tradeController.js';
import type { CardDeck } from './src/rules/cardRules.js';
import { createCardDrawCoordinator } from './src/services/cardDrawCoordinator.js';
import { createDebtLedger, buildForceSellRequiredPayload, countSellableProperties } from './src/services/debtLedger.js';
import { applyCardEffectWithContext } from './src/services/cardEffectService.js';
import { createCardTurnService } from './src/services/cardTurnService.js';
import { createBotTurnService } from './src/services/botTurnService.js';
import { createPropertyDecisionService } from './src/services/propertyDecisionService.js';
import {
  resolveBankruptcyCreditor,
  applyPropertyPurchase,
  applyBuildingAction,
  executeSellPropertyToBank,
  validateJailCardDecision,
  validateAuctionStart,
  validateAuctionBid,
  validateAuctionSettlement,
  settleAuctionAward,
  createStoredTradeOffer,
  acceptStoredTradeOffer,
  declineStoredTradeOffer,
} from './src/services/gameActionService.js';
import {
  createBoundAuction,
  cancelAuctionForRoom,
  cancelAuctionForRoomInstance,
  getBoundActiveAuction,
  isAuctionBoundToRoom,
  scheduleBoundAuctionTimeout,
  validateBoundAuctionCompletion,
  completeBoundAuction,
} from './src/services/auctionLifecycleService.js';
import { serializePublicRoom } from './src/services/publicRoomService.js';

// M0 extraction: chanceEffects / communityEffects now live in ./src/rules/cardRules.js.
// They are pure functions that record their socket emissions instead of emitting them.
/**
 * ကတ်များ၏ အကျိုးသက်ရောက်မှုကို လက်တွေ့အသုံးချသော Function
 * @param roomName - လက်ရှိအခန်းအမည်
 * @param uid - ကတ်ဆွဲသော player ၏ ID
 * @param deckType - Chance (ကံစမ်းမဲ) သို့မဟုတ် Community (ပဟေဠိ)
 * @param cardId - ဆွဲလိုက်သော ကတ်၏ နံပါတ် (ID)
 */
// M0 extraction: the deck tables now live in ./src/rules/cardRules.js as pure
// functions. applyCardEffect keeps its signature and all of its side effects
// (logging, move-result, rent, bankruptcy, update-rooms) but delegates steps 1-4
// (room lookup, player lookup, deck selection, card lookup + inCardDraw reset)
// to resolveCardEffect.
// Server-authoritative pending force-sell/debt records (shared by the card
// effect path and the pay-debt / bankruptcy handlers).
let cardTurnService: ReturnType<typeof createCardTurnService>;
const debtLedger = createDebtLedger({
  onDebtOpened: (debt) => cardTurnService.scheduleDebtTimeout(debt),
  onDebtCancelled: (debt, reason) => cardTurnService.cancelDebtTimeoutForDebt(debt, reason),
});

const applyCardEffect = (
  roomName: string,
  uid: string,
  deckType: CardDeck,
  cardId: number,
) => applyCardEffectWithContext(
  {
    getRoom: (name) => rooms[name],
    getPropertyBuildings: (name) => propertyBuildings[name],
    emitToRoom: (name, event, payload) => {
      io.to(name).emit(event, payload);
    },
    emitToPlayerSocket: (name, targetUid, event, payload) => {
      if (event === "force-sell-required") {
        return emitForceSellRequiredToPlayer(name, targetUid, payload);
      }
      const target = rooms[name]?.players.find((p) => p.uid === targetUid);
      if (!target || target.isBot || !target.socketId) return false;
      const targetSocket = io.sockets.sockets.get(target.socketId);
      if (!targetSocket) return false;
      targetSocket.emit(event, payload);
      return true;
    },
    emitUpdateRooms: (name) => {
      emitRoomUpdate(name);
    },
    endGame: (name, winner, reason) => {
      void endGame(name, winner, reason);
    },
    debtLedger,
  },
  roomName,
  uid,
  deckType,
  cardId,
);

/**
 * Complete a turn after a pending card draw (manual confirm or automatic draw)
 * has fully resolved and no nested draw remains.
 */
function completeCardTurn(roomName: string, uid: string, reason: string) {
  const room = rooms[roomName];
  if (!room || room.status !== "in-game") {
    processingBots.delete(`${roomName}_${uid}`);
    return;
  }

  const player = room.players.find((p) => p.uid === uid);
  if (!player) {
    processingBots.delete(`${roomName}_${uid}`);
    return;
  }

  if (player.isBot) {
    const botKey = `${roomName}_${uid}`;
    void passBotTurn(roomName, uid)
      .catch((error) => console.error(`❌ passBotTurn failed after card for ${uid} in ${roomName}:`, error))
      .finally(() => {
        processingBots.delete(botKey);
      });
    return;
  }

  player.inCardDraw = false;
  const advanced = cardTurnService.completeHumanCardTurn(roomName, uid, reason);
  if (advanced) {
    const nextPlayer = room.players.find((p) => p.isActive);
    console.log(`✅ Card turn complete for ${uid} in ${roomName} (${reason}); next: ${nextPlayer?.uid}`);
  } else {
    emitRoomUpdate(roomName);
  }
}

const cardDraw = createCardDrawCoordinator({
  getRoom: (roomName) => rooms[roomName],
  now: () => Date.now(),
  drawCard: (deckType) => drawCard(deckType === "chance" ? chanceDeck : communityDeck),
  applyCardEffect: (roomName, uid, deckType, cardId) => {
    const room = rooms[roomName];
    const player = room?.players.find((p) => p.uid === uid);
    if (player?.isBot) {
      // Preserve the bot animation-start signal that preceded effect application
      // in the previous bot card flow.
      io.to(roomName).emit("animation-start", { roomName, uid });
    }
    return applyCardEffect(roomName, uid, deckType, cardId);
  },
  emitToRoom: (roomName, event, payload) => {
    io.to(roomName).emit(event, payload);
  },
  emitToSocket: (socket, event, payload) => {
    socket.emit(event, payload);
  },
  emitUpdateRooms: (roomName) => {
    emitRoomUpdate(roomName);
  },
  completeTurn: completeCardTurn,
  onPendingDrawStarted: (roomName) => {
    const room = rooms[roomName];
    if (room) room.lastTurnTimestamp = Date.now();
  },
  onPendingDrawResolved: (roomName) => {
    const room = rooms[roomName];
    if (room) room.lastTurnTimestamp = Date.now();
  },
  markActivity: (roomName) => {
    const room = rooms[roomName];
    if (room) room.lastTurnTimestamp = Date.now();
  },
  schedule: (callback, ms) => setTimeout(callback, ms),
  cancel: (handle) => clearTimeout(handle),
  onError: (error, context) => {
    console.error(`❌ Card draw error (${context}):`, error);
  },
});



// Helper function to return player assets to bank
const returnAssetsToBank = (roomName: string, player: Player) => {
  const room = rooms[roomName];
  if (!room) return;

  // Get all properties to return
  const propertiesToReturn = [...player.inventory.properties];
  const chanceCards = [...player.inventory.chanceCards];
  const communityCards = [...player.inventory.communityChestCards];

  // Clear player's inventory
  player.inventory.properties = [];
  player.inventory.chanceCards = [];
  player.inventory.communityChestCards = [];

  // Remove buildings from all properties
  if (propertyBuildings[roomName]) {
    propertiesToReturn.forEach(propIndex => {
      if (propertyBuildings[roomName][propIndex] !== undefined) {
        delete propertyBuildings[roomName][propIndex];
      }
    });
  }

  console.log(`🏦 Assets returned to bank from ${player.name}: ${propertiesToReturn.length} properties, ${chanceCards.length} chance cards, ${communityCards.length} community cards`);

  // Emit event to notify all players that assets are back to bank
  io.to(roomName).emit("assets-returned-to-bank", {
    uid: player.uid,
    name: player.name,
    properties: propertiesToReturn,
    message: `${player.name}'s assets have been returned to the bank and are now available for purchase`,
  });

  return { properties: propertiesToReturn, chanceCards, communityCards };
};

cardTurnService = createCardTurnService({
  getRoom: (roomName) => rooms[roomName],
  getCardDraw: () => cardDraw,
  debtLedger,
  emitToRoom: (roomName, event, payload) => {
    io.to(roomName).emit(event, payload);
  },
  emitToSocket: (socket, event, payload) => {
    socket.emit(event, payload);
  },
  emitUpdateRooms: (roomName) => {
    emitRoomUpdate(roomName);
  },
  returnAssetsToBank,
  checkWinCondition,
  endGame: (roomName, winner, reason) => {
    void endGame(roomName, winner, reason);
  },
  getRoomGeneration: (roomName) => cardDraw.getRoomGeneration(roomName),
  schedule: (callback, ms) => setTimeout(callback, ms),
  cancel: (handle) => clearTimeout(handle),
});

const propertyDecisionService = createPropertyDecisionService({
  applyPurchase: (params) => applyPropertyPurchase(params),
  advanceTurn: (roomName, uid, options) =>
    cardTurnService.advanceTurnToNextEligible(roomName, uid, options),
  onPurchaseApplied: ({ roomName, uid, propertyIndex, purchase }) => {
    const player = purchase.player;
    console.log(`✅ Player ${player.name} bought property ${propertyIndex} for $${purchase.price}`);
    console.log(`📦 Player inventory now:`, player.inventory);
    io.to(roomName).emit("property-bought", {
      uid,
      propertyIndex,
      price: purchase.price,
    });
  },
});

const clearPendingDecisionForParticipant = (
  roomName: string,
  room: any,
  uid: string,
  reason: string,
) => {
  const pending = propertyDecisionService.getPending(room);
  if (!pending || pending.uid !== uid) return false;
  if (pending.mode === "auction") {
    const auction = activeAuctions[roomName];
    if (auction && auction.roomRef === room && auction.active === true) {
      cancelAuctionForRoomInstance(activeAuctions, roomName, room);
      io.to(roomName).emit("auction-ended", {
        propertyIndex: pending.propertyIndex,
        winnerUid: null,
        finalPrice: 0,
        message: "Auction cancelled because the player left the property decision.",
      });
    }
  }
  propertyDecisionService.clearForPlayer(room, uid);
  console.log(`🧹 Cleared pending property decision for ${uid} in ${roomName} (${reason})`);
  return true;
};

registerGameEndCleanup((roomName, reason, endedRoom) => {
  if (endedRoom) {
    cancelAuctionForRoomInstance(activeAuctions, roomName, endedRoom);
    propertyDecisionService.clearRoom(endedRoom);
  }
  cardDraw.invalidateRoom(roomName, reason);
  debtLedger.cancelDebt(roomName, reason);
  for (const key of Array.from(processingBots)) {
    if (key.startsWith(`${roomName}_`)) processingBots.delete(key);
  }
});


io.on("connection", (socket) => {
  // Check capacity on every new connection
  const currentConns = io.engine.clientsCount || 0;
  const capRatio = currentConns / MAX_CONNECTIONS;
  if (capRatio >= CAPACITY_WARNING_THRESHOLD) {
    // Broadcast capacity warning to ALL connected clients
    io.emit("server-capacity-warning", {
      message: capRatio >= CAPACITY_BLOCK_THRESHOLD
        ? "⚠️ ဆာဗာပြည့်နေပါသည်။ Room အသစ်ဖန်တီး၍ မရနိုင်ပါ။"
        : "⚠️ ဆာဗာ၏ ခံနိုင်ရည်အား " + Math.round(capRatio * 100) + "% ရောက်နေပါပြီ။",
      currentConnections: currentConns,
      maxConnections: MAX_CONNECTIONS,
      capacityPercent: Math.round(capRatio * 100),
      roomCreationAllowed: capRatio < CAPACITY_BLOCK_THRESHOLD,
    });
  }

  // Send all rooms on new connection
  emitRoomsToSocket(socket);

  // Lobby requests current rooms
  socket.on("get-rooms", () => {
    emitRoomsToSocket(socket);
  });

  // Create a new room
  socket.on("create-room", async ({ roomName, maxPlayers, user }) => {
    // M2a: room ownership is bound to the authenticated identity. `user.uid`
    // came from the payload, so anyone could create a room as somebody else.
    const creatorUid = socket.data.uid;
    if (!creatorUid) return;
    const creatorName = (await getUsernameByUid(creatorUid)) ?? user?.name ?? "Player";

    // Check server capacity before allowing room creation
    const currentConns = io.engine.clientsCount || 0;
    const capacityRatio = currentConns / MAX_CONNECTIONS;
    if (capacityRatio >= CAPACITY_BLOCK_THRESHOLD) {
      socket.emit("server-capacity-blocked", {
        message: "ဆာဗာ၏ ခံနိုင်ရည်အား ပြည့်နေသောကြောင့် Room အသစ်ဖန်တီး၍ မရနိုင်ပါ။ ခဏစောင့်ပြီး ပြန်ကြိုးစားပါ။",
        currentConnections: currentConns,
        maxConnections: MAX_CONNECTIONS,
      });
      return;
    }

    if (!roomName || rooms[roomName]) {
      socket.emit("error", "Room invalid or already exists");
      return;
    }

    // Fetch player's wins and economy/cosmetics from database
    const playerWins = await fetchPlayerWins(creatorUid);
    const economyAndCosmetics = await fetchPlayerEconomy(creatorUid);

    rooms[roomName] = {
      name: roomName,
      creatorUid,
      players: [
        {
          uid: creatorUid,
          name: creatorName,
          socketId: socket.id,
          identifier: user.identifier,
          money: 1500,
          position: 0,
          inCardDraw: false,
          isActive: false,
          color: user.color || "",
          wins: playerWins,
          equippedItems: buildTrustedEquippedItems(economyAndCosmetics),
          inventory: {
            chanceCards: [],
            communityChestCards: [],
            properties: [],
          },
        },
      ],
      viewers: [],
      maxPlayers,
      status: "waiting",
    };

    socket.join(roomName);
    emitRooms();
    socket.emit("room-created", roomName);
  });

  // Join existing room
  // M2a (C-1): identity is taken ONLY from the authenticated socket. The payload
  // used to supply `user.uid`, which let any authenticated user reclaim another
  // player's seat by having `existingPlayer.socketId` rewritten to their socket,
  // or inject an arbitrary uid into the roster. `user` is still read for
  // cosmetic/presentation fields, but never for identity.
  socket.on("join-room", async ({ roomName, user }) => {
    const joinerUid = socket.data.uid;
    if (!joinerUid) return;

    const room = rooms[roomName];
    if (!room) {
      socket.emit("error", "Room does not exist");
      return;
    }

    if (room.status === "finished") {
      socket.emit("error", "ဂိမ်းပြီးဆုံးသွားပြီဖြစ်၍ ဝင်ရောက်၍မရတော့ပါ။");
      return;
    }

    // A payload uid may be echoed by the client for display, but a mismatch means
    // the client is trying to join as somebody else: refuse rather than ignore,
    // so the attempt is visible instead of silently succeeding as someone else.
    const claimedUid = user?.uid;
    if (claimedUid !== undefined && claimedUid !== null && claimedUid !== joinerUid) {
      socket.emit("error", "You can only join a room as yourself");
      return;
    }

    // Check if player already exists in the room (reconnecting or taking over)
    // Only the owner of this seat can match, because joinerUid cannot be forged.
    const existingPlayer = room.players.find((p) => p.uid === joinerUid);
    if (existingPlayer) {
      // C-1 (same-tab / multi-device case): this seat is already held by a LIVE
      // socket. Rewriting `socketId` here would let a second tab or device of the
      // SAME user silently take the seat away from the first, which is the same
      // takeover mechanism as the payload-spoofing bug. Only a seat whose socket
      // has gone away may be reclaimed.
      const seatIsLive = !existingPlayer.disconnected && typeof existingPlayer.socketId === "string" && existingPlayer.socketId !== "";
      if (seatIsLive && existingPlayer.socketId !== socket.id) {
        socket.emit("error", "You are already in this room in another tab or device");
        return;
      }

      // Reconnect the player - update socket ID and status
      existingPlayer.disconnected = false;
      existingPlayer.socketId = socket.id;
      if (existingPlayer.bankrupt || existingPlayer.surrendered) {
        existingPlayer.isActive = false;
        socket.emit("joined-as-viewer", { roomName });
      }

      // Refresh their cosmetics returning from the shop
      const economyAndCosmetics = await fetchPlayerEconomy(joinerUid);
      existingPlayer.equippedItems = buildTrustedEquippedItems(economyAndCosmetics);

      console.log(`🔌 Player ${existingPlayer.name} reconnected/joined back to ${roomName}`);
      
      socket.join(roomName);
      emitRooms();
      socket.emit("room-joined", roomName);
      socket.emit("player-reconnected", {
        uid: existingPlayer.uid,
        name: existingPlayer.name,
        message: "Welcome back! You have rejoined the game.",
      });

      // Pending card/debt replay is private to an ACTIVE player. Bankrupt or
      // surrendered viewers reconnect with viewer status only.
      const reconnectedRole = resolveRoomRole(room, existingPlayer.uid);
      if (reconnectedRole === "ACTIVE_PLAYER") {
        // If the player reconnects while a card draw is pending, replay the
        // authoritative prompt/card to this socket so they can finish it (or let
        // the backend deadline auto-resolve it).
        cardDraw.emitPendingToSocket(socket, roomName, existingPlayer.uid);

        // Replay any pending card/dice force-sell debt to this player only, so a
        // full browser reload can restore the existing dialog/workflow without
        // creating a duplicate debt record.
        cardTurnService.emitPendingDebtToSocket(socket, roomName, existingPlayer.uid);
      }
      
      // Notify other players
      io.to(roomName).emit("player-reconnected-notification", {
        uid: existingPlayer.uid,
        name: existingPlayer.name,
        message: `${existingPlayer.name} has reconnected to the game`,
      });
      return;
    }

    // Reconnect an existing viewer without ever promoting them or creating a
    // duplicate viewer entry.
    if (!Array.isArray(room.viewers)) room.viewers = [];
    const existingViewer = room.viewers.find((v) => v.uid === joinerUid);
    if (existingViewer) {
      const viewerSocketIsLive =
        !existingViewer.disconnected &&
        typeof existingViewer.socketId === "string" &&
        existingViewer.socketId !== "";
      if (viewerSocketIsLive && existingViewer.socketId !== socket.id) {
        socket.emit("error", "You are already in this room in another tab or device");
        return;
      }
      existingViewer.disconnected = false;
      existingViewer.socketId = socket.id;
      socket.join(roomName);
      emitRooms();
      socket.emit("room-joined", roomName);
      socket.emit("joined-as-viewer", { roomName });
      return;
    }

    // Before the game starts, available player slots keep the existing lobby
    // join rules. Once the game starts (or the lobby is full), new participants
    // can only join as viewers; they are never seated as active players.
    const canJoinAsWaitingPlayer =
      room.status === "waiting" && room.players.length < room.maxPlayers;

    // Fetch player's wins and economy/cosmetics from database
    const playerWins = await fetchPlayerWins(joinerUid);
    const economyAndCosmetics = await fetchPlayerEconomy(joinerUid);

    // Display name comes from the database, not the payload, so a client cannot
    // join under another player's name.
    const joinerName = (await getUsernameByUid(joinerUid)) ?? user?.name ?? "Player";

    if (canJoinAsWaitingPlayer) {
      room.players.push({
        uid: joinerUid,
        name: joinerName,
        identifier: user?.identifier,
        socketId: socket.id,
        money: 1500,
        position: 0,
        inCardDraw: false,
        isActive: false,
        color: user.color || "",
        wins: playerWins,
        equippedItems: buildTrustedEquippedItems(economyAndCosmetics),
        inventory: {
          chanceCards: [],
          communityChestCards: [],
          properties: [],
        },
      });
    } else {
      room.viewers.push({
        uid: joinerUid,
        name: joinerName,
        identifier: user?.identifier,
        socketId: socket.id,
        disconnected: false,
        color: user.color || "",
        wins: playerWins,
        equippedItems: buildTrustedEquippedItems(economyAndCosmetics),
        joinedAt: Date.now(),
      });
    }

    socket.join(roomName);
    emitRooms();
    socket.emit("room-joined", roomName);
    if (!canJoinAsWaitingPlayer) {
      socket.emit("joined-as-viewer", { roomName });
    }
  });

  // Add bot to room (only in waiting status)
  socket.on("add-bot", ({ roomName, botDifficulty }) => {
    const room = rooms[roomName];
    if (!room) return;
    if (room.status !== "waiting") {
      socket.emit("error", "Can only add bots before the game starts");
      return;
    }
    // M2a (M-2): bot management is a host control (it changes who is in the
    // game), so membership alone is not enough.
    if (!isRoomHost(socket.data.uid, room)) {
      socket.emit("error", "Only the host can add bots");
      return;
    }
    if (room.players.length >= room.maxPlayers) {
      socket.emit("error", "Room is full");
      return;
    }

    const botId = `bot_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const botName = `Bot (${botDifficulty})`;

    room.players.push({
      uid: botId,
      name: botName,
      identifier: botId,
      socketId: "bot",
      money: 1500,
      position: 0,
      inCardDraw: false,
      isActive: false,
      color: "gray",
      isBot: true,
      botDifficulty: botDifficulty || "medium",
      wins: 0,
      inventory: {
        chanceCards: [],
        communityChestCards: [],
        properties: [],
      },
    });

    emitRooms();
  });

  // Remove bot from room
  socket.on("remove-bot", ({ roomName, botUid }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a (M-2): host-only, and only bots may be removed through this path.
    if (!isRoomHost(socket.data.uid, room)) {
      socket.emit("error", "Only the host can remove bots");
      return;
    }
    // A bankrupt/surrendered former player remains in the room as a viewer and
    // must not mutate live game state through host privileges.
    if (room.status === "in-game" && !isActivePlayerUid(room, socket.data.uid)) {
      socket.emit("error", "Only an active player host can remove bots");
      return;
    }

    const botTarget = room.players.find((p) => p.uid === botUid);
    if (!botTarget || !botTarget.isBot) {
      socket.emit("error", "That player is not a bot");
      return;
    }

    // Remove bot from processing set if it's currently taking a turn
    const botKey = `${roomName}_${botUid}`;
    if (processingBots.has(botKey)) {
      processingBots.delete(botKey);
    }
    cardDraw.cancelTurnLocksForPlayer(roomName, botUid, "bot-removed");
    debtLedger.cancelDebtForPlayer(roomName, botUid, "bot-removed");

    // Pass turn to next player if the bot was active. Compute the next player
    // from the remaining list because the removed bot can no longer be indexed.
    const botPlayer = room.players.find((p) => p.uid === botUid);
    const botWasActive = !!(botPlayer && botPlayer.isActive && room.status === "in-game");
    const removedIndex = room.players.findIndex((p) => p.uid === botUid);
    room.players = room.players.filter((p) => p.uid !== botUid);

    if (botWasActive && room.players.length > 0 && room.status === "in-game") {
      let nextIndex = removedIndex >= 0 ? removedIndex % room.players.length : 0;
      let loops = 0;
      while ((room.players[nextIndex]?.surrendered || room.players[nextIndex]?.bankrupt || room.players[nextIndex]?.disconnected) && loops < room.players.length) {
        nextIndex = (nextIndex + 1) % room.players.length;
        loops++;
      }
      if (!room.players[nextIndex]?.surrendered && !room.players[nextIndex]?.bankrupt && !room.players[nextIndex]?.disconnected) {
        room.players = room.players.map((p, i) => ({
          ...p,
          isActive: i === nextIndex,
        }));
        room.lastTurnTimestamp = Date.now();
        io.to(roomName).emit("next-turn", {
          nextPlayerUid: room.players[nextIndex].uid,
          nextPlayerIndex: nextIndex,
          lastTurnTimestamp: room.lastTurnTimestamp,
          turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
          serverTime: Date.now(),
        });
      }
    }

    emitRoomUpdate(roomName);
    
    // Check if the game needs to end after bot removal
    if (room.status === "in-game") {
      const activeRealPlayers = room.players.filter(p => !p.surrendered && !p.bankrupt);
      if (activeRealPlayers.length <= 1) {
        const winCheck = checkWinCondition(roomName);
        if (winCheck.hasWinner && winCheck.winner) {
          endGame(roomName, winCheck.winner, "last-standing");
        }
      }
    }
  });

  // Leave room
  socket.on("leave-room", ({ roomName, uid: claimedUid }) => {
    const room = rooms[roomName];
    if (!room) return;

    // Bankrupt/surrendered former players are viewers; keep them in the room
    // while the game runs, but allow an explicit exit without touching turn or
    // bankruptcy settlement again.

    // Pure viewers may leave the room through the normal exit path, but may
    // never be promoted or touch any player state.
    const leaveParticipant = resolveRoomParticipant(room, socket.data.uid);
    if (
      leaveParticipant.player &&
      (leaveParticipant.player.bankrupt || leaveParticipant.player.surrendered)
    ) {
      if (claimedUid !== undefined && claimedUid !== null && claimedUid !== socket.data.uid) {
        socket.emit("error", "You can only act for your own player");
        return;
      }
      if (room.status === "in-game") {
        leaveParticipant.player.disconnected = true;
        leaveParticipant.player.disconnectedAt = Date.now();
        leaveParticipant.player.socketId = "";
      } else {
        room.players = room.players.filter((p) => p.uid !== socket.data.uid);
      }
      socket.leave(roomName);
      emitRooms();
      return;
    }
    if (leaveParticipant.role === "VIEWER" && leaveParticipant.viewer) {
      if (claimedUid !== undefined && claimedUid !== null && claimedUid !== socket.data.uid) {
        socket.emit("error", "You can only act for your own player");
        return;
      }
      room.viewers = (room.viewers || []).filter((v) => v.uid !== socket.data.uid);
      socket.leave(roomName);
      if (room.players.length === 0 && (room.viewers?.length || 0) === 0) {
        cancelAuctionForRoomInstance(activeAuctions, roomName, room);
        delete rooms[roomName];
      }
      emitRooms();
      return;
    }

    // M2a: a player may only leave the room as themselves; nobody can remove
    // somebody else's player by naming their uid. Viewers were already handled
    // above; former players keep the existing leave/reconnect semantics.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    const leavingPlayer = room.players.find(p => p.uid === uid);
    
    // Save the full player list BEFORE removing the leaving player (for stats)
    const allPlayersBeforeLeave = room.players.map(p => ({ 
      uid: p.uid, name: p.name, money: p.money, 
      surrendered: p.surrendered || false, bankrupt: p.bankrupt || false,
      isBot: p.isBot,
      position: p.position || 0,
      properties: p.inventory?.properties?.length || 0,
    }));
    const totalPlayersBeforeLeave = room.players.length;
    
    // 1. Mark player as disconnected/surrendered if game is in progress
    // 2. OR remove them immediately if game is NOT in progress OR already finished
    if (leavingPlayer && room.status === "in-game") {
      console.log(`📡 ${leavingPlayer.name} left the room during game - marking as surrendered/disconnected`);
      // Cancels any pending draw/deferred auto-draw/debt lock for the leaver,
      // returns assets, and hands off the turn whenever the leaver was active
      // (including the deferred auto-draw lock window).
      clearPendingDecisionForParticipant(roomName, room, uid, "player-left");
      cardTurnService.leaveGame(roomName, uid);
    } else {
      // Pre-game or post-game (finished): actually remove them
      // This is crucial for cleanup after game ends
      console.log(`📡 ${leavingPlayer?.name || uid} left room ${roomName} (${room.status}) - removing from player list`);
      room.players = room.players.filter((p) => p.uid !== uid);
      
      // Delete room when no players or viewers remain
      if (room.players.length === 0 && (room.viewers?.length || 0) === 0) {
        cancelAuctionForRoomInstance(activeAuctions, roomName, room);
        delete rooms[roomName];
        console.log(`🗑️ Room "${roomName}" deleted - no participants left`);
      }
    }

    // M2a (L-4): host transfer. If the departing player is the host, promote a
    // remaining eligible player so the room never becomes unadministrable.
    if (room.creatorUid === uid && rooms[roomName]) {
      transferHostIfNeeded(roomName, room, uid);
    }

    socket.leave(roomName);
    emitRooms();
  });

  // ================= Surrender (Stop playing but watch) =================
  socket.on("surrender", ({ roomName, uid: claimedUid }) => {
    const room = rooms[roomName];
    if (!room || room.status !== "in-game") {
      socket.emit("error", "Cannot surrender - game not in progress");
      return;
    }

    // M2a: only the owner may surrender their own player.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    const player = room.players.find((p) => p.uid === uid);
    if (!player) {
      socket.emit("error", "Player not found");
      return;
    }

    console.log(`🏳️ ${player.name} surrendered in ${roomName}`);

    // Cancels only this player's pending draw/deferred/debt state. A non-active
    // player surrendering during someone else's pending draw leaves the active
    // player's pending draw and turn untouched; an active surrender hands off
    // exactly one turn.
    clearPendingDecisionForParticipant(roomName, room, uid, "player-surrendered");
    const result = cardTurnService.surrender(roomName, uid);
    if (!result.ok) {
      socket.emit("error", "Cannot surrender right now");
    }
  });

  // H-04: a second `declare-bankruptcy` registration used to live here. socket.io
  // keeps both listeners, so the body below ran twice per emit (assets returned twice,
  // `player-bankrupt` emitted twice). Removed; see the "Declare Bankruptcy" handler
  // further down for the surviving, prompt-aware implementation.

  // ================= Pay Debt After Selling Properties =================
  // This handler is now redundant as there's another one at line 1058
  // I will remove it to avoid confusion and ensure we use the centralized one.

  // Kick player (only room host, only before game starts)
  socket.on("kick-player", ({ roomName, uid }) => {
    const room = rooms[roomName];
    if (!room) return;
    if (room.status !== "waiting") return;

    // M2a (M-1): host-only, with no socket-id fallback. The old fallback let a
    // caller be authorized by whatever player happened to share a socket id.
    if (!isRoomHost(socket.data.uid, room)) {
      socket.emit("error", "Only the host can kick players");
      return;
    }

    const targetPlayer = room.players.find(p => p.uid === uid);
    if (!targetPlayer) return;

    // The host kicking themselves would leave the room hostless.
    if (targetPlayer.uid === socket.data.uid) {
      socket.emit("error", "The host cannot kick themselves");
      return;
    }

    room.players = room.players.filter((p) => p.uid !== uid);

    // Notify the kicked player
    const targetSocket = io.sockets.sockets.get(targetPlayer.socketId);
    if (targetSocket) {
      targetSocket.leave(roomName);
      targetSocket.emit("kicked-from-room", { roomName });
    }

    emitRooms();
    console.log(`\ud83d\udeab ${targetPlayer.name} was kicked from ${roomName}`);
  });

  // Delete room
  // M2a (H-1): host-only. The previous condition was
  //   room.creatorUid === uid || room.players.some(p => p.uid === uid)
  // i.e. "owner OR any member", despite being named `isCreator` and documented as
  // creator-only, so any ordinary member could destroy an active room.
  socket.on("delete-room", ({ roomName }) => {
    const room = rooms[roomName];
    if (!room) return;

    if (!isRoomHost(socket.data.uid, room)) {
      socket.emit("error", "Only the host can delete this room");
      return;
    }

    cancelAuctionForRoomInstance(activeAuctions, roomName, room);
    propertyDecisionService.clearRoom(room);
    cardDraw.invalidateRoom(roomName, "room-deleted");
    debtLedger.cancelDebt(roomName, "room-deleted");
    delete rooms[roomName];
    emitRooms();
  });

  // ================= Animation Complete Handler =================
  // M2a (L-2): the animation flag is per authenticated player, not per payload
  // uid, so a client cannot clear another player's animation state.
  socket.on("animation-complete", ({ roomName, uid: claimedUid }) => {
    const room = rooms[roomName];
    if (!room) return;
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) return;

    if (!animatingPlayers[roomName]) {
      animatingPlayers[roomName] = new Set();
    }
    animatingPlayers[roomName].delete(auth.uid);
    console.log(`✅ Animation complete for player ${auth.uid} in ${roomName}`);
  });

  // ================= Animation Start Handler =================
  socket.on("animation-start", ({ roomName, uid: claimedUid }) => {
    const room = rooms[roomName];
    if (!room) return;
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) return;

    if (!animatingPlayers[roomName]) {
      animatingPlayers[roomName] = new Set();
    }
    animatingPlayers[roomName].add(auth.uid);
    console.log(`🎬 Animation started for player ${auth.uid} in ${roomName}`);
  });

// ================= Pay Debt =================
socket.on("pay-debt", ({ roomName, uid: claimedUid, ownerUid, amount, propertyIndex, debtId }) => {
  const room = rooms[roomName];
  if (!room || room.status !== "in-game") return;

  // M2a: debt is paid from one's own wallet only.
  const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
  if (!auth.ok) {
    if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
    return;
  }
  const uid = auth.uid;

  const player = room.players.find((p) => p.uid === uid);
  if (!player) return;

  // Only the authoritative pending debt record can be paid. Card-sourced debt
  // completes the already-locked card turn once; normal dice debt passes once.
  // Duplicate/stale pay-debt requests are rejected without advancing a turn.
  cardTurnService.payDebt(roomName, uid, ownerUid, amount, propertyIndex, debtId);
});

// ================= Declare Bankruptcy =================
socket.on("declare-bankruptcy", async ({ roomName, uid: claimedUid, ownerUid, debtAmount, debtId }) => {
  const room = rooms[roomName];
  if (!room) return;

  // M2a: only the owner may declare their own bankruptcy.
  const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
  if (!auth.ok) {
    if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
    return;
  }
  const uid = auth.uid;

  // Guard carried over from the removed duplicate: bankruptcy is only meaningful
  // while a game is running.
  if (room.status !== "in-game") {
    socket.emit("error", "Cannot declare bankruptcy - game not in progress");
    return;
  }

  const player = room.players.find((p) => p.uid === uid);
  if (!player) return;

  // If this bankruptcy is resolving a force-sell debt, the request must still
  // match the authoritative debt amount. Capture active/card state before we
  // clear it so non-active bankruptcy never touches another player's pending
  // draw or active turn.
  const pendingDebt = debtLedger.getDebtForPlayer(roomName, uid);
  if (pendingDebt) {
    if (typeof debtId !== "string" || debtId.length === 0 || debtId !== pendingDebt.id) {
      socket.emit("error", "Debt id does not match the pending debt");
      return;
    }
    if (pendingDebt.totalRent !== Number(debtAmount)) {
      socket.emit("error", "Debt amount does not match the pending debt");
      return;
    }
  }
  // The creditor/recipient is derived from the server's pending debt record.
  // A client-supplied ownerUid is never trusted for payment or broadcast.
  const creditor = resolveBankruptcyCreditor(pendingDebt, ownerUid, room.players);
  if (!creditor.ok) {
    socket.emit("error", "Creditor does not match the pending debt");
    return;
  }
  const owner = creditor.owner;
  const authoritativeOwnerUid = creditor.ownerUid;
  const authoritativeDebtAmount = pendingDebt ? pendingDebt.totalRent : Number(debtAmount);
  const wasActive = player.isActive === true;
  clearPendingDecisionForParticipant(roomName, room, uid, "player-bankrupt");
  cardTurnService.cancelPlayerCardState(roomName, uid, 'player-bankrupt');

  // H-04: money split comes from a tested helper so the "paid twice" regression
  // cannot come back unnoticed.
  const { paidAmount: amountPaid, remainingDebt } = settleBankruptcy(player.money, authoritativeDebtAmount);
  player.money = 0;
  player.bankrupt = true;
  player.isActive = false;
  player.inCardDraw = false;

  if (owner) {
    owner.money += amountPaid;
  }

  returnAssetsToBank(roomName, player);

  broadcastToRoom(roomName, "player-bankrupt", {
    uid,
    name: player.name,
    debtAmount: remainingDebt,
    paidAmount: amountPaid,
    ownerUid: authoritativeOwnerUid,
    ownerName: owner?.name,
  });

  const winCheck = checkWinCondition(roomName);
  if (winCheck.hasWinner && winCheck.winner) {
    endGame(roomName, winCheck.winner, "last-standing");
  } else {
    // Only an active player's bankruptcy ends their own turn. A non-active
    // player's bankruptcy during another player's pending draw must leave the
    // active turn and pending draw completely untouched.
    const turnPassed = cardTurnService.finalizePlayerTurnExit(
      roomName,
      uid,
      wasActive,
      'player-bankrupt',
    );
    if (!turnPassed) {
      emitRoomUpdate(roomName);
    }
  }
});

// H-04: a second `jail-card-decision` registration used to live here. Both bodies ran,
// so the card was consumed twice and two `jail-card-used` toasts were shown. Removed;
// the surviving handler (below) is the one gated on `pendingJailDecision`, i.e. the one
// that actually belongs to the jail prompt flow, and it is the body whose position
// update already won (it ran last).

  socket.on("start-game", async ({ roomName, gameRules }) => {
    const room = rooms[roomName];
    if (!room || room.players.length < 2) {
      socket.emit("error", "Need at least 2 players to start the game");
      return;
    }

    // M2a (H-2): host-only. Membership alone used to authorize starting a game,
    // which let any member force-start (and choose `gameRules`) for everyone.
    if (!isRoomHost(socket.data.uid, room)) {
      socket.emit("error", "Only the host can start the game");
      return;
    }

    // M4 (R-2): claim the room synchronously, before the first `await` below.
    // Without this, two rapid `start-game` events both passed validation and both
    // ran the entry-fee loop, charging every player twice. `room.status` is only
    // set to "in-game" after the awaits, so it could not serve as the guard.
    const claim = claimGameStart(roomName, room, startingGames);
    if (!claim.ok) {
      socket.emit(
        "error",
        claim.reason === "already-starting"
          ? "The game is already starting"
          : "The game has already started",
      );
      return;
    }

    // Advance the room's card-draw epoch synchronously so any old timer/callback
    // from a previous game in this room name cannot resolve or complete a draw
    // for the new game, even while the async start work below is running.
    cardDraw.invalidateRoom(roomName, "game-start");
    debtLedger.cancelDebt(roomName, "game-start");
    cancelAuctionForRoom(activeAuctions, roomName);

    try {
    // Apply game rules if provided (with server-side validation)
    if (gameRules) {
      // Sanitize gameRules to prevent exploits (e.g., negative coinsCost)
      const MAX_TIME_LIMIT = 120; // max minutes

      const sanitizedRules: any = {};
      
      if (gameRules.coinsCost !== undefined) {
        const cost = Number(gameRules.coinsCost);
        // Must be a non-negative integer within allowed range (0-1000)
        sanitizedRules.coinsCost = (Number.isInteger(cost) && cost >= 0 && cost <= 1000) ? cost : 0;
      }
      if (gameRules.startingMoney !== undefined) {
        const money = Number(gameRules.startingMoney);
        // Must be a positive integer within allowed range (500-5000)
        sanitizedRules.startingMoney = (Number.isInteger(money) && money >= 500 && money <= 5000) ? money : 1500;
      }
      if (gameRules.timeLimit !== undefined) {
        const time = Number(gameRules.timeLimit);
        sanitizedRules.timeLimit = (Number.isInteger(time) && time > 0 && time <= MAX_TIME_LIMIT) ? time : 30;
      }
      // Pass through non-sensitive boolean rules as-is
      if (typeof gameRules.auctionEnabled === 'boolean') sanitizedRules.auctionEnabled = gameRules.auctionEnabled;
      if (typeof gameRules.doubleRentOnMonopoly === 'boolean') sanitizedRules.doubleRentOnMonopoly = gameRules.doubleRentOnMonopoly;
      // Ranked flag: defaults to true if not provided
      sanitizedRules.ranked = typeof gameRules.ranked === 'boolean' ? gameRules.ranked : true;

      room.gameRules = sanitizedRules;
    }

    const coinsCost = room.gameRules?.coinsCost ?? 0;

    // Deduplicate players by uid BEFORE any operations (prevent double coin deduction)
    const uniquePlayers = room.players.reduce((acc: any[], p: any) => {
      if (!acc.find(existing => existing.uid === p.uid)) {
        acc.push(p);
      }
      return acc;
    }, []);
    
    if (uniquePlayers.length !== room.players.length) {
      console.log(`⚠️ Removed ${room.players.length - uniquePlayers.length} duplicate players from room ${roomName} BEFORE coin deduction`);
      room.players = uniquePlayers;
    }

    // Refresh trusted cosmetics before the game starts. Players who changed
    // equipment in the Shop while already seated should carry that state into
    // the game. A failed lookup keeps the existing equippedItems untouched.
    await refreshPlayersCosmeticsBeforeStart(
      room.players,
      fetchPlayerEconomyOrNull,
    );

    // Deduct coins from all players if entry fee is set
    if (coinsCost > 0) {
      // M4 (R-2): collect every balance first, then decide, then charge. The old
      // loop charged as it went, so a short player found late left everybody
      // before them already deducted. `planEntryFees` also treats an unreadable
      // balance as "short", so coins are never deducted blind.
      const balances: Record<string, number> = {};
      for (const p of room.players) {
        if (!p.isBot) balances[p.uid] = (await fetchPlayerEconomy(p.uid)).coins;
      }
      const plan = planEntryFees(room.players, coinsCost, balances);
      if (!plan.allAffordable) {
        const shortNames = plan.short.map((s) => s.name).join(", ");
        socket.emit("error", `Not enough coins (${coinsCost}) for: ${shortNames}`);
        // The `finally` below releases the claim, so the room can still start
        // once the short player's balance changes.
        return;
      }

      // Deduct coins. `deductCoins` is a single atomic
      // `UPDATE ... WHERE coins >= $1`, so one player cannot be charged twice.
      const { deductCoins } = await import('./src/services/dbService.js');
      for (const entry of plan.chargeable) {
        const p = room.players.find((pl) => pl.uid === entry.uid);
        const originalBalance = balances[entry.uid];
        const ok = await deductCoins(entry.uid, coinsCost);
        if (!ok) {
          // A player was charged at validation time but the atomic update found
          // an insufficient balance now (a concurrent spend) or the DB failed.
          // Later players are NOT charged. Earlier players remain charged; see
          // docs: no general refund API exists, so this is reported loudly and
          // the game is not started.
          console.error(
            `\u274c M4 R-2: entry fee could not be deducted for ${entry.name} in ${roomName}. ` +
              `Players already charged: ${plan.chargeable.slice(0, plan.chargeable.indexOf(entry)).map((c) => c.name).join(", ") || "none"}. ` +
              `Manual refund may be required.`,
          );
          socket.emit("error", "Could not collect the entry fee. The game was not started.");
          return;
        }
        const newBalance = originalBalance - coinsCost;
        // Emit dialog notification to each player individually.
        if (p) {
          emitPrivateParticipant(room, p.uid, "coin-deduction-dialog", {
            playerName: entry.name,
            originalBalance,
            deductedAmount: coinsCost,
            newBalance,
            message: `💰 ${entry.name} မှ မူလ ${originalBalance} coins မှ ${coinsCost} coins နှုတ်ယူခြင်း\nကျန်ရှိ ${newBalance} coins`,
          });
        }
      }
      broadcastToRoom(roomName, "coins-deducted", { amount: coinsCost });
    }

    const startingMoney = room.gameRules?.startingMoney ?? 1500;

    // Clear any stale pending card/debt state from a previous run of this room
    // name and make sure every player starts the new game unlocked.
    cardDraw.invalidateRoom(roomName, "game-start");
    debtLedger.cancelDebt(roomName, "game-start");
    cancelAuctionForRoom(activeAuctions, roomName);
    propertyDecisionService.clearRoom(room);
    room.pendingTradeOffers = {};
    room.pendingCardOffers = {};
    for (const p of room.players) {
      p.inCardDraw = false;
    }

    room.status = "in-game";
    room.gameStartTime = Date.now();
    room.winner = undefined;
    room.minDurationMet = false;
    room.statsUpdated = false;
    room.originalPlayerCount = room.players.length; // Store original count for prize calculation
    
    // Fetch wins for all players from the database
    const playerWinsPromises = room.players.map((p) => fetchPlayerWins(p.uid));
    const playerWins = await Promise.all(playerWinsPromises);
    // Set first human player as active (or first bot if no humans)
    const firstHumanIndex = room.players.findIndex((p: any) => !p.isBot);
    const startingIndex = firstHumanIndex !== -1 ? firstHumanIndex : 0;

    room.players = room.players.map((p, i) => ({
      ...p,
      isActive: i === startingIndex,
      money: startingMoney,
      position: 0,
      inCardDraw: false,
      surrendered: false,
      bankrupt: false,
      wins: playerWins[i],
      inventory: {
        chanceCards: [],
        communityChestCards: [],
        properties: [],
      },
    }));

    // Clear buildings
    propertyBuildings[roomName] = {};
    
    // Initialize turn timer
    room.lastTurnTimestamp = Date.now();
    room.players.forEach(p => p.missedTurns = 0);

    // Start centralized game timers
    startGameTimer(roomName);

    // Emit explicit next-turn event for reliable turn synchronization when game starts

    // Emit explicit next-turn event for reliable turn synchronization when game starts
    io.to(roomName).emit("next-turn", {
      nextPlayerUid: room.players[startingIndex].uid,
      nextPlayerIndex: startingIndex,
      lastTurnTimestamp: room.lastTurnTimestamp,
      turnDuration: room.players[startingIndex].disconnected ? 10 : 30,
      serverTime: Date.now(),
    });

    emitRoomUpdate(roomName);
    console.log(`\ud83c\udfae Game started in ${roomName} with ${room.players.length} players (Starting money: ${startingMoney}, Entry fee: ${coinsCost})`);
    console.log(`\ud83c\udfc6 Player wins loaded:`, room.players.map(p => `${p.name}: ${p.wins}`).join(', '));
    } finally {
      // M4 (R-2): always release the claim. A `return` on an insufficient
      // balance or a failed deduction must not leave the room permanently
      // "starting". Once the room is `in-game` the status check in
      // `claimGameStart` refuses further starts, so releasing here is safe.
      releaseGameStart(roomName, startingGames);
    }
  });

  // ================= Player Move (Dice Roll) =================
  socket.on("player-move", ({ roomName, uid: claimedUid }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: the payload uid is checked against the authenticated socket; a
    // client may only roll for its own player.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    // M4 (R-1): identity alone is not enough - it must be this player's turn.
    // `isActive` is read from the room's server-side player list; the payload's
    // uid was already rejected above, so it cannot influence this decision.
    // Runs before the dice roll so a rejected move emits nothing and changes no
    // state. Mirrors the guard `playBotTurn` already applies.
    const turn = verifyActiveTurn(uid, room.players);
    if (!turn.ok) {
      if (turn.reason === "not-active") socket.emit("error", "It is not your turn");
      return;
    }

    if (propertyDecisionService.hasPendingForPlayer(room, uid)) {
      socket.emit("error", "Resolve the property purchase decision before rolling again");
      return;
    }

    // A player with a pending Chance/Community Chest draw (or a deferred
    // auto-draw display lock / pending card-debt lock) must finish that workflow
    // before rolling again.
    if (
      cardDraw.hasPendingDraw(roomName, uid) ||
      cardDraw.hasBlockingTurnState(roomName, uid) ||
      debtLedger.hasDebt(roomName, uid) ||
      turn.player?.inCardDraw
    ) {
      socket.emit("error", "Please finish drawing your card first");
      return;
    }

    const dice = Math.floor(Math.random() * 6) + 1;
    // const dice = 2;
    // ✅ Broadcast dice value to all players
    io.to(roomName).emit("dice-rolled", {
      uid,
      dice,
    });

    const currentIndex = room.players.findIndex((p) => p.uid === uid);
    if (currentIndex === -1) return;
    const player = room.players[currentIndex];
    
    // Reset missed turns since they are taking action
    player.missedTurns = 0;

    // Move player
    const oldPos = player.position;
    let newPos = (player.position + dice) % 40;

    //Go to jail check First
    const goToJailPosition = 30;
    const jailPosition = 10;

    let sentToJail = false;

    if (newPos === goToJailPosition) {
      // Check if player has "Get Out of Jail Free" card
      const hasJailCard = player.inventory.chanceCards.includes(7) || 
                          player.inventory.communityChestCards.includes(5);
      
      if (hasJailCard) {
        // Ask player if they want to use the card
        player.pendingJailDecision = true;
        io.to(roomName).emit("jail-card-prompt", {
          uid: player.uid,
          message: "အချုပ်ခန်းသို့သွားရန် ကျသည်။ 'အချုပ်ခန်းမှ အခမဲ့ထွက်ခွင့်' ကတ်ကို သုံးလိုပါသလား?"
        });
        
        // Emit move result but stay at current position (don't go to jail yet)
        io.to(roomName).emit("move-result", {
          uid,
          from: oldPos,
          to: newPos, // Still show they landed on Go To Jail
          money: player.money,
          nextPlayerUid: uid, // Still current player's turn until they decide
        });
        
        emitRoomUpdate(roomName);
        return; // Stop here, wait for player decision
      } else {
        // No jail card, send to jail immediately
        sentToJail = true;
        newPos = jailPosition;
      }
    }
    player.position = newPos;

    // Collect $200 if passed Go // Jail သွားရင် Go ကိုဖြတ်တယ်ဆိုပြီး $200 မရပါ

    if (!sentToJail && newPos < oldPos) {
      // If player has reached "Go", collect $200
      io.to(roomName).emit("collect-money", {
        uid: player.uid,
        reason: "dice"
      });
      player.money += 200;
    }

    // Income tax on position 38 and 4
    if (player.position === 4) {
      player.money -= 200;
    } else if (player.position === 38) {
      player.money -= 100;
    }

    // ၂။ Game Logic (Move player)
    const chancePositions = [7, 22, 36];
    const communityPositions = [2, 17, 33];

    // Check if player lands on Chance/Community Chest
    if (chancePositions.includes(player.position)) {
      cardDraw.beginDraw(roomName, player.uid, "chance");

      // Emit move result but keep current player active
      io.to(roomName).emit("move-result", {
        uid,
        from: oldPos,
        to: player.position,
        money: player.money,
        nextPlayerUid: uid, // Still current player's turn
      });

      emitRoomUpdate(roomName);
      return; // Stop here, do not pass turn
    }

    if (communityPositions.includes(player.position)) {
      cardDraw.beginDraw(roomName, player.uid, "community");

      // Emit move result but keep current player active
      io.to(roomName).emit("move-result", {
        uid,
        from: oldPos,
        to: player.position,
        money: player.money,
        nextPlayerUid: uid, // Still current player's turn
      });

      emitRoomUpdate(roomName);
      return; // Stop here, do not pass turn
    }

    // ================= RENT PAYMENT LOGIC =================
    // Check if landed property is owned and pay rent
    const moveBuildingLevel = propertyBuildings[roomName]?.[player.position] || 0;
    const rentResult = calculateRent(room, player.position, roomName, dice, moveBuildingLevel);
    
    if (rentResult.owner && rentResult.owner.uid !== player.uid && rentResult.rentAmount > 0) {
      // Check if player has enough money
      if (player.money < rentResult.rentAmount) {
        // Human player always enters a server-authoritative pending debt state.
        // 60s if they can sell at least one unbuilt property now, otherwise 10s.
        // The deadline is fixed at creation and is never extended by selling.
        const sellablePropertyCount = countSellableProperties(player, propertyBuildings[roomName]);
        console.log(`🏦 ${player.name} needs to pay Ks ${rentResult.rentAmount} rent (has Ks ${player.money}, sellable properties: ${sellablePropertyCount})`);
        const debt = debtLedger.openDebt({
          roomName,
          uid: player.uid,
          ownerUid: rentResult.owner.uid,
          totalRent: rentResult.rentAmount,
          propertyIndex: player.position,
          source: "dice",
          hasHotel: rentResult.hasHotel,
          hasMonopoly: rentResult.hasMonopoly,
          sellablePropertyCount,
        });
        
        emitForceSellRequiredToPlayer(
          roomName,
          player.uid,
          buildForceSellRequiredPayload(debt, player.money),
        );
        
        // DON'T pass turn - player must sell properties / pay / declare bankruptcy
        io.to(roomName).emit("move-result", {
          uid,
          from: oldPos,
          to: player.position,
          money: player.money,
          nextPlayerUid: uid, // Stay on current player
        });
        
        emitRoomUpdate(roomName);
        return; // Stop here - wait for player to resolve the debt
      } else {
        // Pay full rent
        player.money -= rentResult.rentAmount;
        rentResult.owner.money += rentResult.rentAmount;
        
        console.log(`💰 ${player.name} paid Ks ${rentResult.rentAmount} rent to ${rentResult.owner.name} ${rentResult.hasHotel ? '(with hotel)' : ''} ${rentResult.hasMonopoly ? '(monopoly bonus)' : ''}`);
        
        io.to(roomName).emit("rent-paid", {
          fromUid: player.uid,
          toUid: rentResult.owner.uid,
          propertyIndex: player.position,
          amount: rentResult.rentAmount,
          hasHotel: rentResult.hasHotel,
          hasMonopoly: rentResult.hasMonopoly,
          isPartial: false,
          baseRent: rentResult.baseRent,
          buildingLevel: rentResult.buildingLevel,
          houseCount: rentResult.houseCount,
        });
      }
    }

    // Human landed on an unowned, purchasable property: keep the active turn
    // until the purchase/auction decision is resolved by the server.
    if (
      propertyDecisionService.canPause(room, player, player.position, {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      })
    ) {
      propertyDecisionService.recordPurchase(room, uid, player.position);
      room.lastTurnTimestamp = Date.now();
      io.to(roomName).emit("move-result", {
        uid,
        from: oldPos,
        to: player.position,
        money: player.money,
        nextPlayerUid: uid,
      });
      emitRoomUpdate(roomName);
      return;
    }

    // Pass turn to next player (ONLY if not drawing a card)
    // Find next non-surrendered/non-bankrupt player
    let nextPlayerIndex = (currentIndex + 1) % room.players.length;
    let loops = 0;
    while ((room.players[nextPlayerIndex]?.surrendered || room.players[nextPlayerIndex]?.bankrupt) && loops < room.players.length) {
      nextPlayerIndex = (nextPlayerIndex + 1) % room.players.length;
      loops++;
    }
    
    room.players = room.players.map((p, i) => ({
      ...p,
      isActive: i === nextPlayerIndex,
    }));

    // Emit explicit next-turn event for reliable turn synchronization
    room.lastTurnTimestamp = Date.now(); // Update timer for next player
    io.to(roomName).emit("next-turn", {
      nextPlayerUid: room.players[nextPlayerIndex].uid,
      nextPlayerIndex: nextPlayerIndex,
      lastTurnTimestamp: room.lastTurnTimestamp,
      turnDuration: room.players[nextPlayerIndex].disconnected ? 10 : 30,
      serverTime: Date.now(),
    });

    // last move Result
    io.to(roomName).emit("move-result", {
      uid,
      from: oldPos,
      to: player.position,
      money: player.money,
      nextPlayerUid: room.players[nextPlayerIndex].uid,
    });

    // Broadcast updated state
    emitRoomUpdate(roomName);
  });

  // ၁။ Socket Listeners တွေကို အပြင်မှာ တစ်ခါပဲ ထားပါ
  // M2a (H-3): drawing from a deck is a state-changing action, so the drawer must
  // own the player. `uid` used to come from the payload, letting anyone draw cards
  // (and consume deck entries) for another player.
  socket.on("show-card-effect", ({ roomName, uid: claimedUid, deckType, pendingDrawId }) => {
    const room = rooms[roomName];
    if (!room) return;

    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only draw cards for your own player");
      return;
    }
    const uid = auth.uid;

    const result = cardDraw.handleManualDraw(roomName, uid, deckType, pendingDrawId);
    if (!result.ok) {
      if (result.reason === "forbidden" || result.reason === "not-active") {
        socket.emit("error", "It is not your turn or you cannot draw this card");
      } else if (result.reason === "wrong-deck") {
        socket.emit("error", "Card deck does not match the pending draw");
      } else if (result.reason === "no-pending-draw" || result.reason === "already-drawn" || result.reason === "stale-draw" || result.reason === "missing-pending-id") {
        socket.emit("error", "No pending card draw is available");
      }
      return;
    }
  });

  // client ဘက်က chance နဲ့ community card ကိုရရှိကြောင်း စောင့်ကြည့်ပြီးမှ applyCardEffect ကိုလုပ်မယ်
  socket.on("confirm-card-effect", ({ roomName, uid: claimedUid, deckType, cardId, pendingDrawId }) => {
    // M2a: a card effect may only be applied to the caller's own player.
    const roomBefore = rooms[roomName];
    if (!roomBefore) return;
    const auth = authorizePlayerAction(socket.data.uid, roomBefore.players, claimedUid, roomBefore);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    console.log(`🎴 confirm-card-effect received: ${deckType} card ${cardId} for uid ${uid}`);

    const result = cardDraw.handleConfirm(roomName, uid, deckType, cardId, pendingDrawId);
    if (!result.ok) {
      if (result.reason === "forbidden" || result.reason === "not-active") {
        socket.emit("error", "It is not your turn or you cannot confirm this card");
      } else if (result.reason === "wrong-deck" || result.reason === "wrong-card") {
        socket.emit("error", "Card confirmation does not match the drawn card");
      } else if (result.reason === "no-pending-draw" || result.reason === "already-confirmed" || result.reason === "stale-draw" || result.reason === "not-drawn" || result.reason === "missing-pending-id") {
        socket.emit("error", "No drawn card is waiting for confirmation");
      }
      return;
    }
  });

  // ================= Buy Property =================
  socket.on("buy-property", ({ roomName, uid: claimedUid, propertyIndex, price }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: buyer identity comes from the socket, never from the payload.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    const purchaseMessages: Record<string, string> = {
      "no-pending-property-decision": "No pending property purchase for this player",
      "pending-auction": "An auction is already in progress for this property",
      "pending-decision-mismatch": "This property decision does not match your pending purchase",
      "game-not-in-progress": "Cannot buy property - game not in progress",
      "not-active-player": "You can only act for your own player",
      "not-your-turn": "It is not your turn",
      "action-locked": "Finish resolving the pending card or debt first",
      "invalid-property": "Invalid property",
      "not-on-property": "You can only buy the property you are currently on",
      "already-owned": "Property already owned",
      "insufficient-funds": "Not enough money",
    };
    const failPurchase = (reason: string | undefined) => {
      const message = (reason && purchaseMessages[reason]) || "Action not allowed";
      socket.emit("error", message);
      socket.emit("property-purchase-failed", {
        uid,
        propertyIndex,
        reason: reason || "purchase-failed",
        message,
      });
      emitRoomUpdate(roomName);
    };

    // The decision must belong to this authenticated player and this exact
    // property. A duplicate or stale request cannot charge twice or consume a
    // newer pending decision.
    const pendingValidation = propertyDecisionService.validatePurchase(room, uid, propertyIndex);
    if (!pendingValidation.ok) {
      failPurchase(pendingValidation.reason);
      return;
    }

    // Initialize pending purchases for this room if not exists
    if (!pendingPurchases[roomName]) {
      pendingPurchases[roomName] = new Set();
    }

    // Check if property is already being purchased (race condition protection)
    if (pendingPurchases[roomName].has(propertyIndex)) {
      failPurchase("purchase-in-progress");
      return;
    }

    // Authoritative validation/price: in-game, active turn, correct board cell,
    // unowned/property data, no pending card/debt lock, server price and funds.
    const propertyLocks = {
      pendingDebt: debtLedger.hasDebt(roomName),
      pendingCard: cardDraw.hasBlockingTurnState(roomName),
    };
    pendingPurchases[roomName].add(propertyIndex);
    let purchase: any;
    try {
      purchase = propertyDecisionService.resolvePurchase({
        roomName,
        room,
        uid,
        propertyIndex,
        locks: propertyLocks,
      });
    } finally {
      pendingPurchases[roomName].delete(propertyIndex);
    }

    if (!purchase.ok || !purchase.purchase || !purchase.purchase.player || purchase.purchase.price === undefined) {
      // A failed purchase does not consume the pending decision; the player can
      // still decline/auction it or resolve the blocking condition.
      failPurchase(purchase.reason || purchase.purchase?.reason);
      return;
    }

    const player = purchase.purchase.player;
    const activePlayer = room.players.find((p: any) => p.isActive);
    if (!purchase.advanced) {
      emitRoomUpdate(roomName);
    }
    io.to(roomName).emit("move-result", {
      uid,
      from: player.position,
      to: player.position,
      money: player.money,
      nextPlayerUid: activePlayer?.uid || uid,
    });
  });

  // ================= Build Hotel =================
  socket.on("build-hotel", ({ roomName, uid: claimedUid, propertyIndex, cost }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: only the owner may build for their own player.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    // Initialize hotels for room if not exists
    if (!propertyBuildings[roomName]) {
      propertyBuildings[roomName] = {};
    }

    const build = applyBuildingAction({
      room,
      uid,
      propertyIndex,
      kind: "hotel",
      buildings: propertyBuildings[roomName],
      clientCost: cost,
      locks: {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      },
    });
    if (!build.ok || !build.player || build.cost === undefined) {
      emitActionError(socket, build.reason, {
        "game-not-in-progress": "Building is only allowed during a game",
        "not-active-player": "You can only act for your own player",
        "not-your-turn": "It is not your turn",
        "action-locked": "Finish resolving the pending card or debt first",
        "invalid-building": "Invalid building",
        "invalid-property": "Cannot build hotel on this property",
        "not-owner": "You don't own this property",
        "no-monopoly": "You need monopoly to build hotel",
        "hotel-already-built": "Hotel already built on this property",
        "four-houses-required": "You need 4 houses before building a hotel",
        "insufficient-funds": "Not enough money to build hotel",
      });
      return;
    }
    const player = build.player;
    const authoritativeCost = build.cost;

    console.log(`🏨 Player ${player.name} built hotel on property ${propertyIndex} for Ks ${authoritativeCost}`);

    // Broadcast to all players
    io.to(roomName).emit("hotel-built", {
      uid,
      propertyIndex,
      cost: authoritativeCost,
    });

    emitRoomUpdate(roomName);
  });

  // ================= Build House =================
  socket.on("build-house", ({ roomName, uid: claimedUid, propertyIndex, cost }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: only the owner may build for their own player.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    // Initialize buildings for room if not exists
    if (!propertyBuildings[roomName]) {
      propertyBuildings[roomName] = {};
    }

    const build = applyBuildingAction({
      room,
      uid,
      propertyIndex,
      kind: "house",
      buildings: propertyBuildings[roomName],
      clientCost: cost,
      locks: {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      },
    });
    if (!build.ok || !build.player || build.cost === undefined || build.newLevel === undefined) {
      emitActionError(socket, build.reason, {
        "game-not-in-progress": "Building is only allowed during a game",
        "not-active-player": "You can only act for your own player",
        "not-your-turn": "It is not your turn",
        "action-locked": "Finish resolving the pending card or debt first",
        "invalid-building": "Invalid building",
        "invalid-property": "Cannot build house on this property",
        "not-owner": "You don't own this property",
        "no-monopoly": "You need monopoly to build houses",
        "max-houses": "Maximum houses reached - build a hotel instead",
        "insufficient-funds": "Not enough money to build house",
      });
      return;
    }
    const player = build.player;
    const authoritativeCost = build.cost;
    const newLevel = build.newLevel;
    const isHotel = newLevel === 5;

    console.log(`🏠 Player ${player.name} built ${isHotel ? 'hotel' : 'house ' + newLevel} on property ${propertyIndex} for $${authoritativeCost}`);

    // Broadcast to all players
    io.to(roomName).emit("house-built", {
      uid,
      propertyIndex,
      houseCount: newLevel >= 5 ? 4 : newLevel,
      hasHotel: isHotel,
      cost: authoritativeCost,
    });

    emitRoomUpdate(roomName);
  });

  // ================= AUCTION SYSTEM =================
  // Start auction when player declines to buy property
  // M2a (H-4): an auction is started by a player who is (a) authenticated,
  // (b) actually in this room and (c) trying to auction a real board cell.
  // Previously this handler had no checks at all: any connected socket could
  // start an auction in any room.
  socket.on("start-auction", ({ roomName, propertyIndex, startingPrice }) => {
    const room = rooms[roomName];
    if (!room) return;
    if (room.status !== "in-game") {
      socket.emit("error", "Auctions are only available during a game");
      return;
    }

    // Membership: the auctioneer must own a player in this room.
    const auth = authorizePlayerAction(socket.data.uid, room.players, undefined, room);
    if (!auth.ok) {
      socket.emit("error", "You are not a player in this room");
      return;
    }

    // A surrendered or bankrupt player has no authority to run an auction.
    const auctioneer = room.players.find((p) => p.uid === auth.uid);
    if (!auctioneer || auctioneer.surrendered || auctioneer.bankrupt) {
      socket.emit("error", "You cannot start an auction right now");
      return;
    }

    // The property index must be a real, auctionable board cell. `propertyRentData`
    // is the same source the rest of the game uses to price properties.
    if (
      typeof propertyIndex !== "number" ||
      !Number.isInteger(propertyIndex) ||
      propertyIndex < 0 ||
      !Object.prototype.hasOwnProperty.call(propertyRentData, propertyIndex)
    ) {
      socket.emit("error", "Invalid property for auction");
      return;
    }

    // Starting price must be a sane positive number, not client-chosen nonsense.
    const price = Number(startingPrice);
    if (!Number.isFinite(price) || price < 1 || price > 100000) {
      socket.emit("error", "Invalid starting price");
      return;
    }
    startingPrice = Math.floor(price);

    // Check if auction already active. A stale auction bound to a deleted or
    // replaced room instance is canceled instead of blocking the new room.
    const existingAuction = activeAuctions[roomName];
    if (existingAuction?.active) {
      if (!isAuctionBoundToRoom(existingAuction, roomName, room)) {
        cancelAuctionForRoom(activeAuctions, roomName);
      } else {
        socket.emit("error", "Auction already in progress");
        return;
      }
    }

    const pendingDecision = propertyDecisionService.getPending(room);
    if (
      pendingDecision &&
      (pendingDecision.uid !== auth.uid ||
        pendingDecision.propertyIndex !== propertyIndex ||
        pendingDecision.mode !== "purchase")
    ) {
      socket.emit("error", "Resolve the pending property decision before starting an auction");
      return;
    }

    // Server-authoritative checks: active turn, current property cell, unowned
    // property and no pending debt/card lock.
    const auctionStartCheck = validateAuctionStart({
      room,
      uid: auth.uid,
      propertyIndex,
      locks: {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      },
    });
    if (!auctionStartCheck.ok) {
      emitActionError(socket, auctionStartCheck.reason, {
        "game-not-in-progress": "Auctions are only available during a game",
        "not-active-player": "You cannot start an auction right now",
        "not-your-turn": "It is not your turn to start an auction",
        "action-locked": "Finish resolving the pending card or debt first",
        "invalid-property": "Invalid property for auction",
        "not-on-property": "You can only auction the property you are currently on",
        "already-owned": "Property is already owned",
      });
      return;
    }

    const decisionStart = propertyDecisionService.beginAuction(room, auth.uid, propertyIndex);
    if (!decisionStart.ok) {
      emitActionError(socket, decisionStart.reason, {
        "pending-auction": "An auction is already in progress for this property",
        "pending-decision-mismatch": "Resolve the pending property decision before starting an auction",
      });
      return;
    }
    room.lastTurnTimestamp = Date.now();

    const cell = propertyRentData[propertyIndex];
    const propertyName = cell ? `Property ${propertyIndex}` : `Property ${propertyIndex}`;

    // Initialize auction. `startedBy` records who may end it early, and the
    // auction is bound to this exact room instance so a same-name room created
    // after deletion can never be settled by this auction or its old timer.
    const startedAuction = createBoundAuction({
      room,
      startedBy: auth.uid,
      propertyIndex,
      startingPrice: startingPrice || 10,
    });
    activeAuctions[roomName] = startedAuction;

    // Broadcast auction start to all players in room
    io.to(roomName).emit("auction-started", {
      propertyIndex,
      startingPrice: startingPrice || 10,
      propertyName,
      message: `🔨 Auction started for ${propertyName}! Starting bid: $${startingPrice || 10}`,
      endTime: startedAuction.endTime,
    });

    console.log(`🔨 Auction started in ${roomName} for property ${propertyIndex} at $${startingPrice || 10}`);

    // Auto-end auction after 30 seconds. The scheduler checks map identity,
    // room binding and liveness; cancellation clears the timer on deletion,
    // game start and game end, and stale callbacks still fail closed.
    scheduleBoundAuctionTimeout({
      activeAuctions,
      roomName,
      room,
      auction: startedAuction,
      timeoutMs: Math.max(0, startedAuction.endTime - Date.now()),
      schedule: (callback, ms) => setTimeout(callback, ms),
      cancel: (handle) => clearTimeout(handle),
      isRoomLive: () => rooms[roomName] === room,
      onTimeout: () => {
        console.log(`⏰ Auto-ending auction in ${roomName}`);
        const ended = endAuctionInternal(roomName, room);
        if (!ended) {
          const current = activeAuctions[roomName];
          if (current === startedAuction && current.active === true && current.roomRef === room) {
            cancelAuctionForRoom(activeAuctions, roomName);
            io.to(roomName).emit("auction-ended", {
              propertyIndex: startedAuction.propertyIndex,
              winnerUid: null,
              finalPrice: 0,
              message: "Auction ended without an award",
            });
            const decision = propertyDecisionService.finishAuction({
              roomName,
              room,
              auction: startedAuction,
            });
            if (!decision.advanced) emitRoomUpdate(roomName);
          }
        }
      },
    });
  });

  // Place bid in auction
  socket.on("place-bid", ({ roomName, uid: claimedUid, bidAmount }) => {
    const room = rooms[roomName];
    if (!room) return;

    const auction = getBoundActiveAuction(activeAuctions, roomName, room);
    if (!auction) {
      if (
        activeAuctions[roomName]?.active &&
        !isAuctionBoundToRoom(activeAuctions[roomName], roomName, room)
      ) {
        cancelAuctionForRoom(activeAuctions, roomName);
      }
      socket.emit("error", "No active auction");
      return;
    }

    // M2a: bids are placed by the bidder's own authenticated identity.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }

    const bidCheck = validateAuctionBid({
      room,
      uid: auth.uid,
      auction,
      bidAmount,
      locks: {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      },
    });
    if (!bidCheck.ok || !bidCheck.player) {
      if (bidCheck.reason === "bid-too-low") {
        socket.emit("error", `Bid must be higher than current bid ($${auction.currentBid})`);
      } else {
        emitActionError(socket, bidCheck.reason, {
          "game-not-in-progress": "Auctions are only available during a game",
          "not-active-player": "You can only act for your own player",
          "action-locked": "Finish resolving the pending card or debt first",
          "no-active-auction": "No active auction",
          "room-mismatch": "No active auction",
          "auction-expired": "Auction has ended",
          "invalid-bid": "Invalid bid amount",
          "bid-too-low": `Bid must be higher than current bid ($${auction.currentBid})`,
          "invalid-funds": "Invalid player balance",
          "insufficient-funds": "Not enough money for this bid",
        });
      }
      return;
    }
    const player = bidCheck.player;

    // Update auction
    auction.currentBid = bidAmount;
    auction.highestBidder = auth.uid;
    auction.bids.push({ uid: auth.uid, name: player.name, amount: bidAmount });

    console.log(`💰 ${player.name} placed bid of $${bidAmount} in ${roomName}`);

    // Broadcast bid to all players
    io.to(roomName).emit("bid-placed", {
      uid: auth.uid,
      bidAmount,
      propertyIndex: auction.propertyIndex,
      message: `${player.name} bid $${bidAmount}`,
    });
  });

  // Internal function to end auction (used by both timeout and socket event).
  // Settlement validation happens before any irreversible auction completion:
  // a rejected award leaves the auction active, mapped, timed and retryable.
  const endAuctionInternal = (roomName: string, room: any, allowEarlyEnd = false): boolean => {
    const completionCheck = validateBoundAuctionCompletion({
      activeAuctions,
      roomName,
      room,
      rooms,
      allowEarlyEnd,
    });
    if (!completionCheck.ok || !completionCheck.auction) return false;
    const auction = completionCheck.auction;

    if (auction.highestBidder) {
      const settlementCheck = validateAuctionSettlement(room, auction);
      if (!settlementCheck.ok) {
        console.log(`⚠️ Auction settlement rejected in ${roomName}: ${settlementCheck.reason}`);
        return false;
      }

      // Validate and apply the award from authoritative room/auction state
      // before irreversible completion/removal. Any failed award leaves the
      // auction active and mapped so an authorized retry can still complete it.
      const award = settleAuctionAward(room, auction);
      if (!award.ok || !award.winner || typeof award.finalPrice !== "number") {
        console.log(`⚠️ Auction ended without an award in ${roomName}: ${award.reason}`);
        return false;
      }

      const completion = completeBoundAuction({
        activeAuctions,
        roomName,
        room,
        rooms,
        expectedAuction: auction,
        allowEarlyEnd,
      });
      if (!completion.ok || !completion.auction) return false;

      const winner = award.winner;
      console.log(`🏆 Auction ended in ${roomName}. ${winner.name} won property ${auction.propertyIndex} for $${award.finalPrice}`);

      io.to(roomName).emit("auction-ended", {
        propertyIndex: auction.propertyIndex,
        winnerUid: winner.uid,
        finalPrice: award.finalPrice,
        message: `🏆 ${winner.name} won the auction for $${award.finalPrice}!`,
      });

      io.to(roomName).emit("property-bought", {
        uid: winner.uid,
        propertyIndex: auction.propertyIndex,
        price: award.finalPrice,
      });

      const decision = propertyDecisionService.finishAuction({ roomName, room, auction });
      if (!decision.advanced) emitRoomUpdate(roomName);
      return true;
    }

    const completion = completeBoundAuction({
      activeAuctions,
      roomName,
      room,
      rooms,
      expectedAuction: auction,
      allowEarlyEnd,
    });
    if (!completion.ok || !completion.auction) return false;

    io.to(roomName).emit("auction-ended", {
      propertyIndex: auction.propertyIndex,
      winnerUid: null,
      finalPrice: 0,
      message: "🔨 Auction ended with no bids",
    });

    const decision = propertyDecisionService.finishAuction({ roomName, room, auction });
    if (!decision.advanced) emitRoomUpdate(roomName);
    return true;
  };

  // End auction manually or by timeout
  // M2a (H-4): only the host may end someone else's auction early. The
  // auctioneer is allowed too, so a player can still close their own auction.
  socket.on("end-auction", ({ roomName }) => {
    const room = rooms[roomName];
    if (!room) return;
    if (room.status !== "in-game") {
      socket.emit("error", "Auctions are only available during a game");
      return;
    }

    const auction = getBoundActiveAuction(activeAuctions, roomName, room);
    if (!auction) {
      // A rejected settlement leaves the auction active so a later authorized
      // retry or timeout can complete it when the underlying state is valid.
      if (
        activeAuctions[roomName]?.active &&
        !isAuctionBoundToRoom(activeAuctions[roomName], roomName, room)
      ) {
        cancelAuctionForRoom(activeAuctions, roomName);
      }
      socket.emit("error", "No active auction");
      return;
    }

    const uid = socket.data.uid;
    if (!isActivePlayerUid(room, uid)) {
      socket.emit("error", "You cannot end an auction right now");
      return;
    }
    const isHost = isRoomHost(uid, room);
    const isAuctioneer = typeof auction.startedBy === "string" && auction.startedBy === uid;
    if (!isHost && !isAuctioneer) {
      socket.emit("error", "Only the host can end this auction");
      return;
    }

    endAuctionInternal(roomName, room, true);
  });

  // ================= Sell Property to Bank =================
  socket.on("sell-property-to-bank", ({ roomName, uid: claimedUid, propertyIndex }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: only the owner may sell their own property.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }

    const sale = executeSellPropertyToBank({
      room,
      uid: auth.uid,
      propertyIndex,
      buildings: propertyBuildings[roomName],
    });
    if (!sale.ok || !sale.player || sale.sellPrice === undefined) {
      emitActionError(socket, sale.reason, {
        "game-not-in-progress": "Cannot sell property - game not in progress",
        "not-active-player": "You can only act for your own player",
        "not-your-turn": "It is not your turn",
        "invalid-property": "Invalid property",
        "not-owner": "You don't own this property",
        "has-buildings": "Sell all buildings first before selling property",
      });
      return;
    }
    const player = sale.player;
    const sellPrice = sale.sellPrice;
    const propertyInfo = propertyRentData[propertyIndex];

    console.log(`💰 Player ${player.name} sold property ${propertyIndex} (${propertyInfo ? 'priced at $' + propertyInfo.originalPrice : 'unknown price'}) to bank for $${sellPrice}`);

    // Broadcast to all players
    io.to(roomName).emit("property-sold-to-bank", {
      uid: auth.uid,
      propertyIndex,
      sellPrice,
      playerName: player.name,
    });

    emitRoomUpdate(roomName);
  });

  // ================= Handle Jail Card Decision =================
  socket.on("jail-card-decision", ({ roomName, uid: claimedUid, useCard }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: the card belongs to one player; only that player may spend it.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }
    const uid = auth.uid;

    const player = room.players.find((p) => p.uid === uid);
    if (!player || !player.pendingJailDecision) return;

    const jailCheck = validateJailCardDecision({ room, uid, useCard });
    if (!jailCheck.ok) {
      emitActionError(socket, jailCheck.reason, {
        "game-not-in-progress": "Cannot decide jail card - game not in progress",
        "not-active-player": "You can only act for your own player",
        "not-your-turn": "It is not your turn",
        "no-pending-decision": "No jail card decision is pending",
        "invalid-decision": "Invalid jail card decision",
        "no-jail-card": "You no longer have a Get Out of Jail Free card",
      });
      return;
    }

    // Clear the pending decision
    player.pendingJailDecision = false;

    const jailPosition = 10;
    const goToJailPosition = 30;

    if (useCard) {
      // Player chose to use the card - remove it from inventory
      const _chanceIndex = player.inventory.chanceCards.indexOf(7);
      if (_chanceIndex > -1) {
        player.inventory.chanceCards.splice(_chanceIndex, 1);
      } else {
        const _communityIndex = player.inventory.communityChestCards.indexOf(5);
        if (_communityIndex > -1) {
          player.inventory.communityChestCards.splice(_communityIndex, 1);
        }
      }

      // Player stays at position 30 (Go To Jail) but doesn't go to jail
      player.position = goToJailPosition;
      console.log(`✅ Player ${player.name} used Get Out of Jail Free card, staying at position ${goToJailPosition}`);
      
      io.to(roomName).emit("jail-card-used", {
        uid,
        message: `${player.name} က 'အချုပ်ခန်းမှ အခမဲ့ထွက်ခွင့်' ကတ်ကို သုံးခဲ့သည်!`
      });
      
      // Emit move result to ensure all clients update the player's position
      io.to(roomName).emit("move-result", {
        uid,
        from: goToJailPosition,
        to: goToJailPosition,
        money: player.money,
        nextPlayerUid: uid,
      });
    } else {
      // Player chose NOT to use the card - send them to jail
      player.position = jailPosition;
      console.log(`🔒 Player ${player.name} declined to use jail card and went to jail`);
      
      io.to(roomName).emit("move-result", {
        uid,
        from: goToJailPosition,
        to: jailPosition,
        money: player.money,
        nextPlayerUid: uid, // Will be updated below
      });
    }

    // Pass turn to next player
    const currentIndex = room.players.findIndex((p) => p.uid === uid);
    
    // Find next non-surrendered/non-bankrupt player
    let nextIndex = (currentIndex + 1) % room.players.length;
    let loops = 0;
    while ((room.players[nextIndex]?.surrendered || room.players[nextIndex]?.bankrupt) && loops < room.players.length) {
      nextIndex = (nextIndex + 1) % room.players.length;
      loops++;
    }
    
    room.players = room.players.map((p, i) => ({
      ...p,
      isActive: i === nextIndex,
    }));

    // Emit explicit next-turn event for reliable turn synchronization
    room.lastTurnTimestamp = Date.now(); // Update timer for next player
    io.to(roomName).emit("next-turn", {
      nextPlayerUid: room.players[nextIndex].uid,
      nextPlayerIndex: nextIndex,
      lastTurnTimestamp: room.lastTurnTimestamp,
      turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
      serverTime: Date.now(),
    });

    emitRoomUpdate(roomName);
  });

// ================= Set Player Color =================
  socket.on("set-player-color", ({ roomName, uid: claimedUid, color }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: a player may only recolour their own token.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }

    const player = room.players.find((p) => p.uid === auth.uid);
    if (!player) return;

    // Store color on server
    player.color = color;
    console.log(`🎨 Player ${player.name} color set to ${color}`);

    // Broadcast to ALL players in the room (including sender)
    io.to(roomName).emit("player-color-updated", { uid: auth.uid, color });

    // Also update room state
    emitRoomUpdate(roomName);
  });

  // ================= Chat Messages =================
  // M2a: `uid` and `name` used to be taken from the payload, so anyone could
  // post a message as another player. Both now come from the verified socket.
  socket.on("send-chat-message", (payload) => {
    try {
      if (!payload || typeof payload !== "object") return;
      const { roomName, message } = payload as { roomName?: unknown; message?: unknown };
      if (typeof roomName !== "string" || typeof message !== "string") return;

      const room = rooms[roomName];
      if (!room) return;

      // Chat is public to the room. The sender is resolved from room membership
      // (including viewers) and never from client-supplied identity fields.
      const playerSender = room.players.find((p) => p.uid === socket.data.uid);
      const viewerSender =
        !playerSender && Array.isArray(room.viewers)
          ? room.viewers.find((v) => v.uid === socket.data.uid)
          : undefined;
      const sender = playerSender || viewerSender;
      if (!sender) return;

      // Broadcast message to all participants in the room (public chat)
      const chatMessage = {
        uid: sender.uid,
        name: sender.name,
        message,
        timestamp: Date.now(),
      };
      console.log(`💬 Chat in ${roomName}: ${sender.name} says "${message}"`);

      // Emit to all clients in the room (including sender)
      io.to(roomName).emit("chat-message", chatMessage);
    } catch (err) {
      console.error(`❌ Failed to process chat message:`, err);
    }
  });

   

  // ================= Trade Between Players =================
  socket.on("send-trade-offer", ({ roomName, fromUid, toUid, offer, request }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: offers can only originate from the sender's own player.
    const auth = authorizePlayerAction(socket.data.uid, room.players, fromUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only trade your own assets");
      return;
    }

    // Store the normalized, server-authoritative offer. The recipient's accept
    // request must reference this stored record (never client-invented terms).
    const created = createStoredTradeOffer({
      room,
      uid: auth.uid,
      toUid,
      offer,
      request,
      locks: {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      },
    });
    if (!created.ok || !created.offer || !created.fromPlayer || !created.toPlayer) {
      emitActionError(socket, created.reason, {
        "game-not-in-progress": "Trades are only available during a game",
        "not-active-player": "You can only trade your own assets",
        "action-locked": "Finish resolving the pending card or debt first",
        "recipient-not-found": "Trade recipient not found",
        "recipient-not-active": "That participant is no longer an active player",
        "self-trade": "You cannot trade with yourself",
        "invalid-offer": "Invalid trade offer",
        "invalid-request": "Invalid trade request",
        "invalid-property": "Invalid property in trade",
        "duplicate-property": "Duplicate property in trade",
        "invalid-money": "Invalid trade money",
        "overlapping-properties": "Trade cannot exchange the same property both ways",
        "offer-property-not-owned": "You don't own all offered properties",
        "insufficient-funds": "Not enough money for this offer",
        "offer-limit-reached": "Too many pending trade offers in this room",
      });
      return;
    }

    const storedOffer = created.offer;
    console.log(`🤝 Trade offer from ${created.fromPlayer.name} to ${created.toPlayer.name}`);

    // Send authoritative stored trade offer only to the intended recipient.
    emitPrivateParticipant(room, storedOffer.toUid, "trade-offer-received", {
      tradeId: storedOffer.tradeId,
      fromUid: storedOffer.fromUid,
      fromName: created.fromPlayer.name,
      toUid: storedOffer.toUid,
      toName: created.toPlayer.name,
      offer: storedOffer.offer,
      request: storedOffer.request,
    });
  });

  socket.on("accept-trade", ({ roomName, tradeId, fromUid, toUid, offer, request }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: only the receiving party may accept.
    const auth = authorizePlayerAction(socket.data.uid, room.players, toUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only accept trades addressed to you");
      return;
    }

    // Execute only the stored offer after validating identity, status, terms,
    // current ownership/balances and room/game state. Duplicate accepts reject.
    const accepted = acceptStoredTradeOffer({
      room,
      uid: auth.uid,
      payload: { tradeId, fromUid, toUid, offer, request },
      locks: {
        pendingDebt: debtLedger.hasDebt(roomName),
        pendingCard: cardDraw.hasBlockingTurnState(roomName),
      },
    });
    if (!accepted.ok || !accepted.offer || !accepted.fromPlayer || !accepted.toPlayer) {
      if (
        accepted.reason === "offer-property-not-owned" ||
        accepted.reason === "request-property-not-owned" ||
        accepted.reason === "insufficient-funds"
      ) {
        socket.emit("trade-failed", {
          tradeId,
          message: "Trade validation failed",
        });
      } else {
        emitActionError(socket, accepted.reason, {
          "game-not-in-progress": "Trades are only available during a game",
          "not-active-player": "You can only accept trades addressed to you",
          "action-locked": "Finish resolving the pending card or debt first",
          "missing-trade-id": "Missing trade id",
          "offer-not-found": "Trade offer not found or expired",
          "offer-pending": "Trade offer is still pending",
          "offer-accepted": "Trade offer was already accepted",
          "offer-declined": "Trade offer was already declined",
          "invalid-offer": "Stored trade offer is invalid",
          "invalid-request": "Stored trade request is invalid",
          "invalid-funds": "Invalid participant balance",
          "not-recipient": "This trade offer was not made to you",
          "forged-sender": "Trade sender does not match the stored offer",
          "forged-recipient": "Trade recipient does not match the stored offer",
          "forged-terms": "Trade terms do not match the stored offer",
          "participants-not-found": "Trade participant not found",
          "participants-not-active": "Both trade parties must be active players",
          "invalid-inventory": "Invalid trade participant inventory",
          "offer-property-not-owned": "Trade validation failed",
          "request-property-not-owned": "Trade validation failed",
          "insufficient-funds": "Trade validation failed",
          "overlapping-properties": "Invalid trade terms",
          "self-trade": "You cannot trade with yourself",
        });
      }
      return;
    }

    const storedOffer = accepted.offer;
    const fromPlayer = accepted.fromPlayer;
    const toPlayer = accepted.toPlayer;
    console.log(`✅ Trade completed: ${fromPlayer.name} ↔ ${toPlayer.name}`);

    const completedPayload = {
      tradeId: storedOffer.tradeId,
      fromUid: storedOffer.fromUid,
      fromName: fromPlayer.name,
      toUid: storedOffer.toUid,
      toName: toPlayer.name,
      offer: storedOffer.offer,
      request: storedOffer.request,
    };
    emitPrivateParticipant(room, storedOffer.toUid, "trade-completed", completedPayload, socket);
    emitPrivateParticipant(room, storedOffer.fromUid, "trade-completed", completedPayload);

    emitRoomUpdate(roomName);
  });

  socket.on("decline-trade", ({ roomName, tradeId }) => {
    const room = rooms[roomName];
    if (!room) return;
    const auth = authorizePlayerAction(socket.data.uid, room.players, undefined, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") {
        socket.emit("error", "You cannot decline a trade right now");
      }
      return;
    }

    const declined = declineStoredTradeOffer({ room, uid: auth.uid, tradeId });
    if (!declined.ok || !declined.offer) {
      emitActionError(socket, declined.reason, {
        "game-not-in-progress": "Trades are only available during a game",
        "not-active-player": "You cannot decline a trade right now",
        "missing-trade-id": "Missing trade id",
        "offer-not-found": "Trade offer not found or expired",
        "offer-accepted": "Trade offer was already accepted",
        "offer-declined": "Trade offer was already declined",
        "invalid-offer": "Stored trade offer is invalid",
        "not-party": "You are not a party to this trade offer",
      });
      return;
    }
    const declinedPayload = { tradeId: declined.offer.tradeId };
    emitPrivateParticipant(room, declined.offer.fromUid, "trade-declined", declinedPayload);
    emitPrivateParticipant(room, declined.offer.toUid, "trade-declined", declinedPayload, socket);
  });

  // ================= Update Player Cosmetics =================
  socket.on("update-cosmetics", async ({ roomName, uid: claimedUid, equippedItems }) => {
    const room = rooms[roomName];
    if (!room) return;

    // M2a: cosmetics belong to one account; only that account may change them.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedUid, room);
    if (!auth.ok) {
      if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer") socket.emit("error", "You can only act for your own player");
      return;
    }

    const outcome = await resolveCosmeticsUpdate({
      auth,
      players: room.players,
      equippedItems,
      fetchPlayerEconomy,
    });

    if (!outcome.ok) {
      if (outcome.reason === "invalid") {
        socket.emit("error", "Invalid cosmetics update");
      }
      return;
    }

    if (outcome.updated) {
      console.log(`✨ Player ${outcome.player?.name} updated their cosmetics mid-game!`);
    } else {
      console.log(`✨ Player ${outcome.player?.name} updated their cosmetics via background fetch mid-game!`);
    }

    emitRoomUpdate(roomName);
  });

  registerTradeHandlers(socket);

  // ================= VOICE FEATURES =================

// Voice channel join
// M2a: `uid` and `name` are taken from the authenticated socket, so a caller
// cannot join the voice channel as another player.
socket.on("voice-join", ({ roomName }: { roomName: string }) => {
  const voiceRoom = rooms[roomName];
  if (!voiceRoom) return;
  const self = voiceRoom.players.find((p) => p.uid === socket.data.uid);
  if (!self) return;
  const uid = self.uid;
  const name = self.name;

  if (!voiceChannels[roomName]) {
    voiceChannels[roomName] = new Set();
  }  
  // Get existing participants BEFORE adding the new one
  const existingParticipants: Array<{ uid: string; name: string; socketId: string }> = [];
  const room = rooms[roomName];
  if (room) {
    for (const existingUid of voiceChannels[roomName]) {
      if (existingUid !== uid) {
        const player = room.players.find((p) => p.uid === existingUid);
        if (player) {
          existingParticipants.push({ uid: existingUid, name: player.name, socketId: player.socketId });
        }
      }
    }
  }
  
  voiceChannels[roomName].add(uid);
  socket.join(`voice-${roomName}`);
  
  console.log(`🎤 ${name} joined voice channel in ${roomName}`);
  console.log(`🎤 Existing participants:`, existingParticipants.map(p => p.name));
  
  io.to(roomName).emit("voice-channel-update", {
    roomName,
    participants: Array.from(voiceChannels[roomName]),
    joined: { uid, name }
  });
  
  // Notify existing peers about the new peer
  socket.to(`voice-${roomName}`).emit("voice-peer-join", {
    uid,
    name,
    socketId: socket.id
  });
  
  // Notify the new peer about all existing participants
  for (const participant of existingParticipants) {
    socket.emit("voice-peer-join", {
      uid: participant.uid,
      name: participant.name,
      socketId: participant.socketId
    });
  }
});

// WebRTC signaling
// M2a (M-4): the sender identity is the authenticated socket, never
// `signal.fromUid`. Forwarding a payload-supplied `fromUid` let any client relay
// signaling that appeared to come from another player (caller-ID spoofing, and
// a route for injecting an offer/answer into someone else's peer connection).
socket.on("voice-signal", ({
  roomName,
  targetUid,
  signal
}: {
  roomName: string;
  targetUid: string;
  signal: { type: "offer" | "answer" | "ice-candidate"; data: any; fromUid?: string };
}) => {
  const room = rooms[roomName];
  if (!room) return;

  // The sender must be a real player in this room.
  const sender = room.players.find((p) => p.uid === socket.data.uid);
  if (!sender) return;

  // A client may not relay signaling on behalf of another player.
  if (signal?.fromUid !== undefined && signal.fromUid !== sender.uid) {
    socket.emit("error", "You can only send your own voice signals");
    return;
  }

  // The recipient must also be a real, connected player in the same room.
  const targetPlayer = room.players.find((p) => p.uid === targetUid);
  if (!targetPlayer || !targetPlayer.socketId || targetPlayer.socketId === "bot") return;
  if (targetPlayer.uid === sender.uid) return;

  const VALID_SIGNAL_TYPES = ["offer", "answer", "ice-candidate"];
  if (!signal || typeof signal !== "object" || !VALID_SIGNAL_TYPES.includes(signal.type)) return;

  emitToConnectedSocket(io, targetPlayer.socketId, "voice-signal", {
    fromUid: sender.uid,
    type: signal.type,
    data: signal.data
  });
});

// Voice leave
// M2a: identity from the socket, so a caller cannot remove someone else from voice.
socket.on("voice-leave", ({ roomName }: { roomName: string }) => {
  const uid = socket.data.uid;
  if (!uid) return;
  const name = rooms[roomName]?.players.find((p) => p.uid === uid)?.name ?? "";
  if (voiceChannels[roomName]) {
    voiceChannels[roomName].delete(uid);
    socket.leave(`voice-${roomName}`);
    
    io.to(roomName).emit("voice-channel-update", {
      roomName,
      participants: Array.from(voiceChannels[roomName]),
      left: { uid, name }
    });
    
    socket.to(`voice-${roomName}`).emit("voice-peer-leave", { uid });
    
    if (voiceChannels[roomName].size === 0) {
      delete voiceChannels[roomName];
    }
  }
});

// Mute status
// M2a: a client may only mute itself.
socket.on("voice-mute", ({ roomName, muted }: { roomName: string; muted: boolean }) => {
  const uid = socket.data.uid;
  if (!uid) return;
  socket.to(`voice-${roomName}`).emit("voice-mute", { uid, muted });
});

// Voice message handling
// M2a: the recording is attributed to the authenticated sender, and each message
// is bound to the socket+user that started it (M-6). Without that binding any
// connected client could push chunks into somebody else's in-flight recording.
socket.on("voice-message-start", ({ roomName, messageId, duration }: any) => {
  const self = rooms[roomName]?.players.find((p) => p.uid === socket.data.uid);
  if (!self) return;
  if (typeof messageId !== "string" || messageId.length === 0) return;

  // A message id may only be started once, and never by overwriting someone
  // else's in-flight message.
  if (voiceMessageChunks[messageId]) return;

  const uid = self.uid;
  const name = self.name;
  voiceMessageChunks[messageId] = {
    chunks: [],
    timestamp: Date.now(),
    // Ownership: who may append chunks, and where the audio is published.
    ownerUid: uid,
    ownerSocketId: socket.id,
    roomName,
  };
  socket.to(roomName).emit("voice-message-recording", { uid, name });
});

socket.on("voice-message-chunk", ({ messageId, chunk, isLast }: any) => {
  const message = voiceMessageChunks[messageId];
  if (!message) return;

  // Only the socket that started the message may append to it.
  if (message.ownerSocketId !== socket.id || message.ownerUid !== socket.data.uid) {
    socket.emit("error", "You cannot add audio to another player's voice message");
    return;
  }

  message.chunks.push(Buffer.from(chunk));

  if (isLast) {
    const fullBuffer = Buffer.concat(message.chunks);
    const roomName = message.roomName;
    const senderUid = message.ownerUid;
    delete voiceMessageChunks[messageId];

    if (roomName && rooms[roomName]) {
      io.to(roomName).emit("voice-message", {
        messageId,
        senderUid,
        audioData: fullBuffer.toString("base64"),
        timestamp: Date.now()
      });
    }
  }
});

  // ================= ADMIN GAME MASTER CONSOLE =================
  // M2a: the shared admin key and its hardcoded fallback are gone. Authorization
  // is `users.role = 'admin'`, re-read from the database on every operation.
  // The per-socket rate limiter (M1) still applies to push notifications.

  socket.on("admin-set-money", async ({ roomName, uid, money }) => {
    if (!(await isAdminUser(socket.data.uid))) { socket.emit("admin-error", "Not authorized"); return; }
    const room = rooms[roomName];
    if (!room) { socket.emit("admin-error", `Room "${roomName}" not found`); return; }
    const player = room.players.find(p => p.uid === uid);
    if (!player) { socket.emit("admin-error", `Player "${uid}" not found`); return; }
    const oldMoney = player.money;
    player.money = money;
    console.log(`🔧 [ADMIN] Set ${player.name}'s money: Ks ${oldMoney} → Ks ${money}`);
    emitRoomUpdate(roomName);
    socket.emit("admin-success", `Set ${player.name}'s money to Ks ${money}`);
  });

  socket.on("admin-set-position", async ({ roomName, uid, position }) => {
    if (!(await isAdminUser(socket.data.uid))) { socket.emit("admin-error", "Not authorized"); return; }
    const room = rooms[roomName];
    if (!room) { socket.emit("admin-error", `Room "${roomName}" not found`); return; }
    const player = room.players.find(p => p.uid === uid);
    if (!player) { socket.emit("admin-error", `Player "${uid}" not found`); return; }
    const oldPos = player.position;
    player.position = position;
    console.log(`🔧 [ADMIN] Moved ${player.name}: position ${oldPos} → ${position}`);
    io.to(roomName).emit("move-result", {
      uid,
      from: oldPos,
      to: position,
      money: player.money,
      nextPlayerUid: uid,
    });
    emitRoomUpdate(roomName);
    socket.emit("admin-success", `Moved ${player.name} to position ${position}`);
  });

  socket.on("admin-give-properties", async ({ roomName, uid, properties }) => {
    if (!(await isAdminUser(socket.data.uid))) { socket.emit("admin-error", "Not authorized"); return; }
    const room = rooms[roomName];
    if (!room) { socket.emit("admin-error", `Room "${roomName}" not found`); return; }
    const player = room.players.find(p => p.uid === uid);
    if (!player) { socket.emit("admin-error", `Player "${uid}" not found`); return; }
    // Remove properties from other players first
    const newProps: number[] = Array.isArray(properties) ? properties : [];
    room.players.forEach(p => {
      p.inventory.properties = p.inventory.properties.filter(prop => !newProps.includes(prop));
    });
    // Add to target player (avoid duplicates)
    newProps.forEach(prop => {
      if (!player.inventory.properties.includes(prop)) {
        player.inventory.properties.push(prop);
      }
    });
    console.log(`🔧 [ADMIN] Gave ${player.name} properties: [${newProps.join(", ")}]`);
    emitRoomUpdate(roomName);
    socket.emit("admin-success", `Gave ${player.name} ${newProps.length} properties`);
  });

  socket.on("admin-set-buildings", async ({ roomName, propertyIndex, level }) => {
    if (!(await isAdminUser(socket.data.uid))) { socket.emit("admin-error", "Not authorized"); return; }
    const room = rooms[roomName];
    if (!room) { socket.emit("admin-error", `Room "${roomName}" not found`); return; }
    if (!propertyBuildings[roomName]) propertyBuildings[roomName] = {};
    propertyBuildings[roomName][propertyIndex] = level;
    const levelText = level === 0 ? "none" : level === 5 ? "hotel" : `${level} house(s)`;
    console.log(`🔧 [ADMIN] Set property ${propertyIndex} building level to ${levelText}`);
    // Emit house/hotel built to update client visuals
    if (level === 5) {
      io.to(roomName).emit("hotel-built", { uid: "admin", propertyIndex, cost: 0 });
    } else if (level > 0) {
      io.to(roomName).emit("house-built", { uid: "admin", propertyIndex, houseCount: level, hasHotel: false, cost: 0 });
    }
    emitRoomUpdate(roomName);
    socket.emit("admin-success", `Set property ${propertyIndex} to ${levelText}`);
  });

  socket.on("admin-get-state", async ({ roomName }) => {
    if (!(await isAdminUser(socket.data.uid))) { socket.emit("admin-error", "Not authorized"); return; }
    const room = rooms[roomName];
    if (!room) { socket.emit("admin-error", `Room "${roomName}" not found`); return; }
    // Deduplicate players by uid
    const seenUids = new Set<string>();
    const uniquePlayers = room.players.filter(p => {
      if (seenUids.has(p.uid)) return false;
      seenUids.add(p.uid);
      return true;
    });
    const state = {
      roomName,
      status: room.status,
      players: uniquePlayers.map(p => ({
        uid: p.uid,
        name: p.name,
        money: p.money,
        position: p.position,
        properties: p.inventory.properties,
        isActive: p.isActive,
        surrendered: p.surrendered,
        bankrupt: p.bankrupt,
        isBot: p.isBot,
      })),
      buildings: propertyBuildings[roomName] || {},
    };
    socket.emit("admin-state", state);
  });

  // ================= Friends System (Real-time, Push Model) =================
  
  // Register user as online + notify their friends
  // M2a: identity comes from the authenticated socket. The payload's `userId`
  // is ignored entirely, so a client cannot register as somebody else.
  socket.on("friend-register", ({ friendIds } = {} as any) => {
    const uid = socket.data.uid;
    if (!uid) return;
    const safeFriendIds = Array.isArray(friendIds) ? friendIds.filter((f: unknown) => typeof f === "string") : [];
    const justCameOnline = registerOnlineSocket(uid, socket.id, safeFriendIds);
    console.log(`👤 User ${uid} registered online (socket: ${socket.id}, friends: ${safeFriendIds.length})`);

    // Notify this user's friends that they came online. Skipped when the user
    // was already online on another device, so friends see no flip-flop.
    if (justCameOnline) {
      for (const fid of safeFriendIds) {
        const friendData = onlineUsers.get(fid);
        if (friendData) {
          for (const sid of friendData.socketIds) {
            emitToConnectedSocket(io, sid, "friend-status-changed", { userId: uid, online: true });
          }
        }
      }
    }

    // Tell this user which of their friends are already online
    const onlineStatuses: Record<string, boolean> = {};
    for (const fid of safeFriendIds) {
      onlineStatuses[fid] = onlineUsers.has(fid);
    }
    socket.emit("friend-online-bulk", onlineStatuses);
  });

  // Update friend list (e.g., after accepting a new friend)
  socket.on("friend-update-list", ({ friendIds } = {} as any) => {
    const uid = socket.data.uid;
    if (!uid) return;
    const existing = onlineUsers.get(uid);
    if (existing) {
      existing.friendIds = Array.isArray(friendIds) ? friendIds.filter((f: unknown) => typeof f === "string") : [];
    }
  });

  // Get online status of specific user IDs (kept as fallback)
  // M2a (L-1): presence is only disclosed for accepted friends. Previously any
  // authenticated socket could probe arbitrary ids and enumerate who is online.
  socket.on("friend-get-online", async ({ userIds }, callback) => {
    const uid = socket.data.uid;
    if (!uid || !Array.isArray(userIds)) return;

    const statuses: Record<string, boolean> = {};
    for (const target of userIds) {
      if (typeof target !== "string" || target.length === 0) continue;
      // Never disclose anything about a non-friend: the key is simply omitted.
      if (await areFriends(uid, target)) {
        statuses[target] = onlineUsers.has(target);
      }
    }
    if (typeof callback === 'function') callback(statuses);
  });

  // Relay a chat message to a friend in real-time + push unread delta
  // M2a: `fromUserId` in the payload identified the sender; it is now taken
  // from the authenticated socket, so nobody can send a message "as" another user.
  socket.on("friend-send-message", ({ toUserId, message }) => {
    const fromUserId = socket.data.uid;
    if (!fromUserId || !toUserId || !message) return;
    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      for (const sid of targetData.socketIds) {
        emitToConnectedSocket(io, sid, "friend-new-message", message);
        // Push unread count increment (so client doesn't need to fetch)
        emitToConnectedSocket(io, sid, "friend-unread-update", { fromUserId, delta: 1 });
      }
    }
  });

  // Notify friend of a new friend request
  // M2a (M-3): `fromUsername` came from the payload, so any authenticated user
  // could push a notification carrying a forged display name into another
  // player's UI. The name is now resolved from the sender's verified uid and is
  // never taken from the client.
  socket.on("friend-send-request", async ({ toUserId }) => {
    const fromUserId = socket.data.uid;
    if (!fromUserId || typeof toUserId !== "string" || !toUserId) return;

    const fromUsername = await getUsernameByUid(fromUserId);
    if (!fromUsername) return;

    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      for (const sid of targetData.socketIds) {
        emitToConnectedSocket(io, sid, "friend-request-received", { fromUsername, fromUserId });
      }
    }
  });

  // Notify friend that request was accepted
  socket.on("friend-accept-notify", async ({ toUserId }) => {
    const fromUserId = socket.data.uid;
    if (!fromUserId || typeof toUserId !== "string" || !toUserId) return;

    const fromUsername = await getUsernameByUid(fromUserId);
    if (!fromUsername) return;

    // Only an actual accepted friendship may produce an "accepted" notice.
    if (!(await areFriends(fromUserId, toUserId))) return;

    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      for (const sid of targetData.socketIds) {
        emitToConnectedSocket(io, sid, "friend-request-accepted", { fromUsername, fromUserId });
      }
    }
  });

  // Notify friend of a gift received
  socket.on("friend-send-gift-notify", async ({ toUserId, giftType, giftAmount }) => {
    const fromUserId = socket.data.uid;
    if (!fromUserId || typeof toUserId !== "string" || !toUserId) return;

    const fromUsername = await getUsernameByUid(fromUserId);
    if (!fromUsername) return;

    // Gifts are a friend-only interaction.
    if (!(await areFriends(fromUserId, toUserId))) return;

    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      for (const sid of targetData.socketIds) {
        emitToConnectedSocket(io, sid, "friend-gift-received", { fromUsername, fromUserId, giftType, giftAmount });
      }
    }
  });

  // Admin push notification to online user(s)
  // M2a: authority no longer comes from a browser-supplied admin key. The
  // requester's identity comes from the socket ticket and their admin status is
  // re-read from `users.role` on every call, so revoking a role takes effect
  // immediately. Payload validation and rate limiting are unchanged from M1.
  socket.on("admin-push-notification", async (payload) => {
    const body = (payload && typeof payload === "object" ? payload : {}) as any;

    const uid = socket.data.uid;
    const requesterIsAdmin = await isAdminUser(uid);
    const outcome = adminPush.authorize(body, requesterIsAdmin);

    if (!outcome.ok) {
      // Only the rate limit is disclosed; every other failure is indistinguishable,
      // so the reply does not reveal which check rejected the caller.
      socket.emit(
        "admin-error",
        outcome.reason === "rate-limited" ? "Too many notifications, slow down" : "Not authorized",
      );
      if (outcome.reason === "unauthorized") {
        console.warn(`[SECURITY] Rejected admin-push-notification from socket ${socket.id}`);
      }
      return;
    }

    const notification = sanitizeNotification(body.notification);
    if (!notification) {
      socket.emit("admin-error", "Invalid notification payload");
      return;
    }

    if (outcome.scope === "user") {
      const targetData = onlineUsers.get(body.targetUserId);
      if (targetData) {
        for (const sid of targetData.socketIds) {
          emitToConnectedSocket(io, sid, "new-notification", notification);
        }
      }
    } else {
      for (const [, userData] of onlineUsers.entries()) {
        for (const sid of userData.socketIds) {
          emitToConnectedSocket(io, sid, "new-notification", notification);
        }
      }
    }
  });

  // Handle disconnect
  socket.on("disconnect", () => {
    // M2a: a user is offline only once their LAST socket is gone. Closing the
    // laptop must not mark the phone's session offline.
    const uid = socket.data.uid;
    if (uid) {
      const { remaining, friendIds } = unregisterOnlineSocket(uid, socket.id);
      if (remaining === 0) {
        for (const fid of friendIds) {
          const friendData = onlineUsers.get(fid);
          if (friendData) {
            for (const sid of friendData.socketIds) {
              emitToConnectedSocket(io, sid, "friend-status-changed", { userId: uid, online: false });
            }
          }
        }
        console.log(`👤 User ${uid} went offline`);
      } else {
        console.log(`👤 User ${uid} closed one socket (${remaining} still connected)`);
      }
    }

    console.log("❌ Client disconnected", socket.id);

    // M2a (M-6): release any voice message this socket was still recording, and
    // drop it from the voice channel. Abandoned recordings would otherwise leak
    // buffered audio and leave a stale owner binding behind.
    for (const messageId of Object.keys(voiceMessageChunks)) {
      if (voiceMessageChunks[messageId]?.ownerSocketId === socket.id) {
        delete voiceMessageChunks[messageId];
      }
    }
    if (uid) {
      for (const roomName of Object.keys(voiceChannels)) {
        if (voiceChannels[roomName].delete(uid)) {
          io.to(roomName).emit("voice-channel-update", {
            roomName,
            participants: Array.from(voiceChannels[roomName]),
            left: { uid, name: "" },
          });
          if (voiceChannels[roomName].size === 0) delete voiceChannels[roomName];
        }
      }
    }

    for (const roomName in rooms) {
      // 1. Find the player who disconnected
      const disconnectedPlayer = rooms[roomName].players.find(
        (p) => p.socketId === socket.id,
      );

      if (disconnectedPlayer) {
        // If the room is in 'waiting' status, remove the player immediately
        if (rooms[roomName].status === "waiting") {
          console.log(`🗑️ Player ${disconnectedPlayer.name} disconnected in waiting room - removing immediately`);
          rooms[roomName].players = rooms[roomName].players.filter(p => p.socketId !== socket.id);
          
          // Delete room if empty
          if (rooms[roomName].players.length === 0) {
            cancelAuctionForRoomInstance(activeAuctions, roomName, rooms[roomName]);
            delete rooms[roomName];
            console.log(`🗑️ Room "${roomName}" deleted - no players left`);
          } else if (disconnectedPlayer.uid && rooms[roomName].creatorUid === disconnectedPlayer.uid) {
            // M2a (L-4): the host left the lobby - promote someone still present.
            transferHostIfNeeded(roomName, rooms[roomName], disconnectedPlayer.uid);
          }
        } else {
          // 2. In-game: Mark player as disconnected instead of removing them
          disconnectedPlayer.disconnected = true;
          disconnectedPlayer.disconnectedAt = Date.now(); // Set timestamp for grace period
          disconnectedPlayer.socketId = ""; // Clear socketId
          clearPendingDecisionForParticipant(roomName, rooms[roomName], disconnectedPlayer.uid, "player-disconnected");

          // M2a (L-4): an in-game host disconnect does not transfer host: the
          // seat may come back within the grace period, and swapping host mid-game
          // would change who controls the room for a transient network blip.
          // Host transfer happens once they actually leave (leave-room).
          
          // If it was their turn, pass to next player. Exception: if a Chance /
          // Community Chest draw is pending (or an auto-draw display/debt lock is
          // still active), keep them active and let the backend coordinator
          // resolve and then advance the turn.
          if (disconnectedPlayer.isActive && rooms[roomName].status === "in-game") {
            if (
              cardDraw.hasPendingDraw(roomName, disconnectedPlayer.uid) ||
              cardDraw.hasBlockingTurnState(roomName, disconnectedPlayer.uid) ||
              debtLedger.hasDebt(roomName, disconnectedPlayer.uid)
            ) {
              console.log(`⏳ ${disconnectedPlayer.name} disconnected during a pending card draw; the card timeout will resolve it (or the pending-debt timeout)`);
            } else {
              cardDraw.cancelTurnLocksForPlayer(roomName, disconnectedPlayer.uid, "player-disconnected");
              debtLedger.cancelDebtForPlayer(roomName, disconnectedPlayer.uid, "player-disconnected");
              disconnectedPlayer.inCardDraw = false;
              disconnectedPlayer.isActive = false;

              // Find next non-surrendered/non-bankrupt/non-disconnected player
              const currentIndex = rooms[roomName].players.findIndex((p) => p.uid === disconnectedPlayer.uid);
              let nextIndex = (currentIndex + 1) % rooms[roomName].players.length;
              let loops = 0;
              while (
                (rooms[roomName].players[nextIndex]?.surrendered || 
                 rooms[roomName].players[nextIndex]?.bankrupt ||
                 rooms[roomName].players[nextIndex]?.disconnected) && 
                loops < rooms[roomName].players.length
              ) {
                nextIndex = (nextIndex + 1) % rooms[roomName].players.length;
                loops++;
              }
              
              // Set next player as active if found
              const nextPlayer = rooms[roomName].players[nextIndex];
              if (nextPlayer && !nextPlayer.surrendered && !nextPlayer.bankrupt && !nextPlayer.disconnected) {
                nextPlayer.isActive = true;
                rooms[roomName].lastTurnTimestamp = Date.now();
                io.to(roomName).emit("next-turn", {
                  nextPlayerUid: nextPlayer.uid,
                  nextPlayerIndex: nextIndex,
                  lastTurnTimestamp: rooms[roomName].lastTurnTimestamp,
                  turnDuration: nextPlayer.disconnected ? 10 : 30,
                  serverTime: Date.now(),
                });
              }
            }
          } else if (
            cardDraw.hasPendingDraw(roomName, disconnectedPlayer.uid) ||
            cardDraw.hasBlockingTurnState(roomName, disconnectedPlayer.uid) ||
            debtLedger.hasDebt(roomName, disconnectedPlayer.uid)
          ) {
            cardDraw.cancelTurnLocksForPlayer(roomName, disconnectedPlayer.uid, "inactive-disconnect");
            debtLedger.cancelDebtForPlayer(roomName, disconnectedPlayer.uid, "inactive-disconnect");
            disconnectedPlayer.inCardDraw = false;
          }

          // 3. Emit the specific 'player-disconnected' event with the UID
          io.to(roomName).emit("player-disconnected", { 
            uid: disconnectedPlayer.uid,
            name: disconnectedPlayer.name,
            message: `${disconnectedPlayer.name} has disconnected. They have a short time to reconnect before being surrendered.`,
            disconnectedAt: disconnectedPlayer.disconnectedAt
          });
          console.log(`🔌 Player ${disconnectedPlayer.name} (${disconnectedPlayer.uid}) marked as disconnected in ${roomName}`);
          
          // 4. Check if game should end (all remaining active players disconnected or eliminated)
          const activePlayers = rooms[roomName].players.filter(
            p => !p.surrendered && !p.bankrupt && !p.disconnected
          );
          if (activePlayers.length === 1 && rooms[roomName].minDurationMet) {
            console.log(`🏆 Game ending in ${roomName} (all others disconnected/eliminated)`);
            endGame(roomName, activePlayers[0], "last-standing");
          }
        }
      } else if (Array.isArray(rooms[roomName].viewers)) {
        // Viewers remain in the participant list while in-game so they can
        // reconnect with viewer status; waiting-room viewers are removed.
        const disconnectedViewerIndex = rooms[roomName].viewers.findIndex(
          (v) => v.socketId === socket.id,
        );
        if (disconnectedViewerIndex !== -1) {
          if (rooms[roomName].status === "waiting") {
            rooms[roomName].viewers.splice(disconnectedViewerIndex, 1);
          } else {
            const viewer = rooms[roomName].viewers[disconnectedViewerIndex];
            viewer.disconnected = true;
            viewer.disconnectedAt = Date.now();
            viewer.socketId = "";
          }
        }
      }
    }

    // Voice cleanup
    for (const roomName in voiceChannels) {
      const room = rooms[roomName];
      if (room) {
        const player = room.players.find((p) => p.socketId === socket.id);
        if (player && voiceChannels[roomName].has(player.uid)) {
          voiceChannels[roomName].delete(player.uid);
          io.to(roomName).emit("voice-channel-update", {
            roomName,
            participants: Array.from(voiceChannels[roomName]),
            left: { uid: player.uid, name: player.name }
          });
          socket.to(`voice-${roomName}`).emit("voice-peer-leave", { uid: player.uid });
          if (voiceChannels[roomName].size === 0) {
            delete voiceChannels[roomName];
          }
        }
      }
    }

    // Final sync for the room list UI
    emitRooms();
  });
});

// ================= Bot Logic =================
const processingBots = new Set<string>();

const passBotTurn = async (roomName: string, botUid: string) => {
  // Always get fresh room reference
  let room = rooms[roomName];
  if (!room || room.status !== "in-game") return;
  const initialRoom = room;
  const initialGameStartTime = room.gameStartTime;
  
  // Wait for bot's own animation to complete
  const maxWaitTime = 10000; // Max 10 seconds wait
  const startTime = Date.now();
  
  while (animatingPlayers[roomName]?.has(botUid) && (Date.now() - startTime) < maxWaitTime) {
    await new Promise(res => setTimeout(res, 200));
    // Refresh room reference in case it changed
    room = rooms[roomName];
    if (!room || room !== initialRoom || room.status !== "in-game" || room.gameStartTime !== initialGameStartTime) return;
  }
  
  // Clear animating flag (in case timeout reached or client never sent complete)
  animatingPlayers[roomName]?.delete(botUid);
  
  // Give a small buffer after animation completes
  await new Promise(res => setTimeout(res, 500));
  
  // Get fresh room reference again
  room = rooms[roomName];
  if (!room || room !== initialRoom || room.status !== "in-game" || room.gameStartTime !== initialGameStartTime) return;
  const activeBeforePass = room.players.find(p => p.isActive);
  if (activeBeforePass && activeBeforePass.uid !== botUid) return;
  
  // Debug: Log bot position before turn change
  const botPlayer = room.players.find(p => p.uid === botUid);
  console.log(`🔄 passBotTurn: Bot ${botPlayer?.name} position before turn change: ${botPlayer?.position}`);
  
  const currentIndex = room.players.findIndex(p => p.uid === botUid);
  if (currentIndex === -1) return;
  
  let nextIndex = (currentIndex + 1) % room.players.length;
  let loops = 0;
  while ((room.players[nextIndex]?.surrendered || room.players[nextIndex]?.bankrupt || room.players[nextIndex]?.disconnected) && loops < room.players.length) {
    nextIndex = (nextIndex + 1) % room.players.length;
    loops++;
  }
  
  // Update isActive for all players using fresh data
  room.players = room.players.map((p, i) => ({
    ...p,
    isActive: i === nextIndex
  }));
  
  // Debug: Log bot position after mapping
  const botPlayerAfter = room.players.find(p => p.uid === botUid);
  console.log(`🔄 passBotTurn: Bot ${botPlayerAfter?.name} position after mapping: ${botPlayerAfter?.position}`);
  
  // Clear the outgoing bot's card state before handing over the turn.
  const outgoingBot = room.players.find(p => p.uid === botUid);
  if (outgoingBot) outgoingBot.inCardDraw = false;

  // Set a cooldown for the next player to prevent immediate re-triggering
  turnCooldowns[roomName] = Date.now() + 3000; // 3 second cooldown

  // Reset the authoritative turn timestamp so the next human is not timed out
  // immediately by stale time from the bot's turn.
  room.lastTurnTimestamp = Date.now();

  io.to(roomName).emit("next-turn", {
    nextPlayerUid: room.players[nextIndex].uid,
    nextPlayerIndex: nextIndex,
    lastTurnTimestamp: room.lastTurnTimestamp,
    turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
    serverTime: Date.now(),
  });
  
  emitRoomUpdate(roomName);
  
  // Debug: Verify rooms data after emit
  const verifyBot = rooms[roomName]?.players.find(p => p.uid === botUid);
  console.log(`🔄 passBotTurn: Bot ${verifyBot?.name} position in rooms after emit: ${verifyBot?.position}`);
};

const botTurnService = createBotTurnService({
  getRoom: (roomName) => rooms[roomName],
  getCardDraw: () => cardDraw,
  debtLedger,
  beginBotProcessing: (roomName, botUid, cooldownMs) => {
    processingBots.add(`${roomName}_${botUid}`);
    turnCooldowns[roomName] = Date.now() + cooldownMs;
  },
  passBotTurn: (roomName, botUid) => passBotTurn(roomName, botUid),
  onError: (error, context) => {
    console.error(`❌ Bot turn error (${context}):`, error);
  },
});

const playBotTurn = async (roomName: string, botUid: string) => {
  // Check cooldown at the very start
  const cooldownEnd = turnCooldowns[roomName] || 0;
  if (Date.now() < cooldownEnd) {
    console.log(`⏳ playBotTurn: Bot ${botUid} blocked by cooldown, waiting...`);
    return;
  }
  
  let room = rooms[roomName];
  if (!room || room.status !== "in-game") return;
  const initialRoom = room;
  const initialGameStartTime = room.gameStartTime;
  const initialGeneration = cardDraw.getRoomGeneration(roomName);
  
  let player = room.players.find(p => p.uid === botUid);
  if (!player || player.surrendered || player.bankrupt || !player.isActive) return;
  if (
    debtLedger.hasDebt(roomName, botUid) ||
    cardDraw.hasPendingDraw(roomName, botUid) ||
    cardDraw.hasBlockingTurnState(roomName, botUid)
  ) return;

  // Let bot think
  await new Promise(res => setTimeout(res, 1500));
  
  // Verify room/player states again after awaiting
  if (
    !rooms[roomName] ||
    rooms[roomName] !== initialRoom ||
    rooms[roomName].status !== "in-game" ||
    rooms[roomName].gameStartTime !== initialGameStartTime ||
    cardDraw.getRoomGeneration(roomName) !== initialGeneration
  ) return;
  const recheckedPlayer = rooms[roomName].players.find(p => p.uid === botUid);
  if (!recheckedPlayer || !recheckedPlayer.isActive || recheckedPlayer.bankrupt || recheckedPlayer.surrendered) return;

  // Let bot think
  await new Promise(res => setTimeout(res, 1500));
  
  if (
    !rooms[roomName] ||
    rooms[roomName] !== initialRoom ||
    rooms[roomName].status !== "in-game" ||
    rooms[roomName].gameStartTime !== initialGameStartTime ||
    cardDraw.getRoomGeneration(roomName) !== initialGeneration
  ) return;
  
  // CRITICAL: Re-fetch player reference to ensure it's not stale
  // (passBotTurn may have recreated player objects via .map())
  const freshPlayer = rooms[roomName].players.find(p => p.uid === botUid);
  if (!freshPlayer || !freshPlayer.isActive || freshPlayer.bankrupt || freshPlayer.surrendered) return;
  player = freshPlayer;
  if (
    debtLedger.hasDebt(roomName, botUid) ||
    cardDraw.hasPendingDraw(roomName, botUid) ||
    cardDraw.hasBlockingTurnState(roomName, botUid)
  ) return;
  
  // Also refresh room reference to ensure it has latest player data
  room = rooms[roomName];

  const dice = Math.floor(Math.random() * 6) + 1;
  io.to(roomName).emit("dice-rolled", { uid: botUid, dice });

  const oldPos = player.position;
  let newPos = (player.position + dice) % 40;
  
  console.log(`🎲 playBotTurn: ${player.name} rolling ${dice}, moving from ${oldPos} to ${newPos}`);
  
  let sentToJail = false;
  if (newPos === 30) {
    const hasJailCard = player.inventory.chanceCards.includes(7) || player.inventory.communityChestCards.includes(5);
    if (hasJailCard) {
      player.inventory.chanceCards = player.inventory.chanceCards.filter(id => id !== 7);
      player.inventory.communityChestCards = player.inventory.communityChestCards.filter(id => id !== 5);
      io.to(roomName).emit("jail-card-used", {
        uid: player.uid,
        message: `${player.name} used a Get Out of Jail Free card!`
      });
    } else {
      sentToJail = true;
      newPos = 10;
    }
  }
  
  player.position = newPos;
  
  console.log(`📍 playBotTurn: ${player.name} position set to ${player.position}, rooms data: ${rooms[roomName]?.players.find(p => p.uid === botUid)?.position}`);

  if (!sentToJail && newPos < oldPos) {
    io.to(roomName).emit("collect-money", { uid: botUid, reason: "dice" });
    player.money += 200;
  }

  if (player.position === 4) player.money -= 200;
  if (player.position === 38) player.money -= 100;

  let isDrawingCard = false;
  const chancePositions = [7, 22, 36];
  const communityPositions = [2, 17, 33];
  
  if (chancePositions.includes(player.position)) {
    const cardStart = await botTurnService.startBotCardDraw({
      roomName,
      botUid,
      deckType: "chance",
      expectedRoom: initialRoom,
      expectedGameStartTime: initialGameStartTime,
      expectedGeneration: initialGeneration,
      cooldownMs: 5000,
    });
    if (cardStart.status !== "started") return;
    isDrawingCard = true;
  } else if (communityPositions.includes(player.position)) {
    const cardStart = await botTurnService.startBotCardDraw({
      roomName,
      botUid,
      deckType: "community",
      expectedRoom: initialRoom,
      expectedGameStartTime: initialGameStartTime,
      expectedGeneration: initialGeneration,
      cooldownMs: 6000,
    });
    if (cardStart.status !== "started") return;
    isDrawingCard = true;
  }

  if (!isDrawingCard) {
    const botBuildingLevel = propertyBuildings[roomName]?.[player.position] || 0;
    const rentResult = calculateRent(room, player.position, roomName, dice, botBuildingLevel);
    if (rentResult.owner && rentResult.owner.uid !== player.uid && rentResult.rentAmount > 0) {
      if (player.money >= rentResult.rentAmount) {
         player.money -= rentResult.rentAmount;
         rentResult.owner.money += rentResult.rentAmount;
         io.to(roomName).emit("rent-paid", {
           fromUid: player.uid,
           toUid: rentResult.owner.uid,
           propertyIndex: player.position,
           amount: rentResult.rentAmount,
           hasHotel: rentResult.hasHotel,
           hasMonopoly: rentResult.hasMonopoly,
           isPartial: false,
           baseRent: rentResult.baseRent,
           buildingLevel: rentResult.buildingLevel,
           houseCount: rentResult.houseCount,
         });
      } else {
         const amountPaid = player.money;
         player.money = 0;
         player.bankrupt = true;
         player.isActive = false;
         rentResult.owner.money += amountPaid;
         returnAssetsToBank(roomName, player);
         io.to(roomName).emit("player-bankrupt", {
             uid: player.uid,
             name: player.name,
             debtAmount: rentResult.rentAmount - amountPaid,
             paidAmount: amountPaid,
             ownerUid: rentResult.owner.uid,
             ownerName: rentResult.owner.name,
         });
         const winCheck = checkWinCondition(roomName);
         if (winCheck.hasWinner && winCheck.winner) {
             endGame(roomName, winCheck.winner, "last-standing");
         }
      }
    } else if (!rentResult.owner && propertyRentData[player.position]) {
       const propertyInfo = propertyRentData[player.position];
       const price = propertyInfo.originalPrice;
       let willBuy = false;
       if (player.money >= price) {
         const diff = player.botDifficulty;
         if (diff === "hard") willBuy = player.money > price + 100;
         else if (diff === "medium") willBuy = player.money > price + 200 && Math.random() > 0.3;
         else willBuy = Math.random() > 0.6;
       }
       if (willBuy) {
         player.money -= price;
         player.inventory.properties.push(player.position);
         io.to(roomName).emit("property-bought", { uid: player.uid, propertyIndex: player.position, price });
       }
    }

    io.to(roomName).emit("move-result", {
      uid: botUid,
      from: oldPos,
      to: player.position,
      money: player.money,
      nextPlayerUid: room.players.find(p => p.isActive)?.uid || botUid,
    });
    
    // Add bot to animating players so passBotTurn waits for animation
    if (!animatingPlayers[roomName]) {
      animatingPlayers[roomName] = new Set();
    }
    animatingPlayers[roomName].add(botUid);
    
    if (!player.bankrupt && (player.botDifficulty === "medium" || player.botDifficulty === "hard")) {
       const monopolies: string[] = [];
       for (const color in colorGroups) {
          if (hasColorMonopoly(room, player.uid, color) && color !== "rail" && color !== "utility") {
             monopolies.push(color);
          }
       }
       if (monopolies.length > 0) {
          const threshold = player.botDifficulty === "hard" ? 200 : 500;
          if (player.money > threshold) {
             for (const color of monopolies) {
                const props = colorGroups[color];
                for (const propIdx of props) {
                   const houseCost = propIdx < 11 ? 50 : (propIdx < 21 ? 100 : (propIdx < 31 ? 150 : 200));
                   if (player.money > threshold + houseCost) {
                      if (!propertyBuildings[roomName]) propertyBuildings[roomName] = {};
                      const currentLevel = propertyBuildings[roomName][propIdx] || 0;
                      if (currentLevel < 4) {
                         propertyBuildings[roomName][propIdx] = currentLevel + 1;
                         player.money -= houseCost;
                         io.to(roomName).emit("house-built", {
                            uid: player.uid, propertyIndex: propIdx, houseCount: currentLevel + 1, hasHotel: false
                         });
                      } else if (currentLevel === 4) {
                         propertyBuildings[roomName][propIdx] = 5;
                         player.money -= houseCost;
                         io.to(roomName).emit("hotel-built", { uid: player.uid, propertyIndex: propIdx, cost: houseCost });
                      }
                   }
                }
             }
          }
       }
    }

    passBotTurn(roomName, botUid);
  }
};

/**
 * Test-only escape hatch: real Socket.IO integration tests can import this
 * module without listening on a port or starting background timers. Production
 * startup remains completely unchanged unless this explicit flag is present.
 */
if ((globalThis as any).__MYANMOD_SERVER_TEST_EXPORTS__) {
  (globalThis as any).__MYANMOD_SERVER_TEST_EXPORTS__.app = app;
  (globalThis as any).__MYANMOD_SERVER_TEST_EXPORTS__.server = server;
  (globalThis as any).__MYANMOD_SERVER_TEST_EXPORTS__.io = io;
}

if (__serverStartedGlobally) {
  setInterval(() => {
  for (const roomName in rooms) {
    const room = rooms[roomName];
    if (room.status === "in-game") {
      // Safety-net check for expired card-draw deadlines. Per-draw setTimeout
      // timers are primary; this catches any delayed timer and is idempotent
      // because the pending id/phase is validated before resolution.
      cardDraw.checkExpired();
      const activePlayer = room.players.find(p => p.isActive);
      
      // 1. Handle Grace Period for ALL Disconnected Players (regardless of whose turn it is)
      const GRACE_PERIOD_MS = 60000; // 60 seconds
      const autoSurrenderActiveUids: string[] = [];
      const expiredDisconnected = room.players.filter(p =>
        p.disconnected && p.disconnectedAt && !p.surrendered && !p.bankrupt &&
        (Date.now() - p.disconnectedAt) > GRACE_PERIOD_MS
      );
      for (const p of expiredDisconnected) {
        console.log(`⏰ Grace period expired for ${p.name} in ${roomName}. Auto-surrendering.`);
        clearPendingDecisionForParticipant(roomName, room, p.uid, "auto-surrendered");
        const state = cardTurnService.cancelPlayerCardState(roomName, p.uid, "auto-surrendered");
        p.surrendered = true;
        p.bankrupt = true;
        p.money = 0;
        p.inCardDraw = false;
        p.isActive = false;
        
        returnAssetsToBank(roomName, p);
        
        io.to(roomName).emit("player-surrendered", {
            uid: p.uid,
            name: p.name,
            message: `${p.name} was auto-surrendered after failing to reconnect within 60 seconds.`,
        });
        
        const winCheck = checkWinCondition(roomName);
        if (winCheck.hasWinner && winCheck.winner) {
            endGame(roomName, winCheck.winner, "last-standing");
        } else if (state.wasActive) {
            autoSurrenderActiveUids.push(p.uid);
        }
      }
      if (room.status !== "in-game") continue;
      for (const uid of autoSurrenderActiveUids) {
        if (room.status !== "in-game") break;
        const passed = cardTurnService.finalizePlayerTurnExit(roomName, uid, true, "auto-surrendered");
        if (!passed) emitRoomUpdate(roomName);
      }

      // 2. Turn Timeout/Auto-pass Logic
      // Do not let the normal 30s turn timer steal a pending card draw; the
      // card-draw coordinator owns that deadline and auto-resolves it. Also yield
      // while a deferred auto-draw display lock or pending card-debt workflow owns
      // the turn.
      const pendingDecision = propertyDecisionService.getPending(room);
      const pendingAuction = pendingDecision?.mode === "auction";
      if (activePlayer && !activePlayer.isBot && !activePlayer.bankrupt && !activePlayer.surrendered && !pendingAuction && !cardDraw.hasPendingDraw(roomName) && !cardDraw.hasBlockingTurnState(roomName) && !debtLedger.hasDebt(roomName)) {
        const turnDuration = Date.now() - (room.lastTurnTimestamp || Date.now());
        
        // If player is disconnected, wait a shorter time (10s) before passing turn
        const timeoutLimit = activePlayer.disconnected ? 10000 : 30000; 

        if (turnDuration > timeoutLimit) {
            console.log(`⏱️ Turn timeout for ${activePlayer.name} ${activePlayer.disconnected ? '(disconnected)' : ''} in ${roomName}`);
            clearPendingDecisionForParticipant(roomName, room, activePlayer.uid, "turn-timeout");
            cardDraw.cancelTurnLocksForPlayer(roomName, activePlayer.uid, "turn-timeout");
            debtLedger.cancelDebtForPlayer(roomName, activePlayer.uid, "turn-timeout");
            activePlayer.inCardDraw = false;
            
            // Increment missed turns only if NOT disconnected (disconnected handled by grace period)
            if (!activePlayer.disconnected) {
              activePlayer.missedTurns = (activePlayer.missedTurns || 0) + 1;
              
              if (activePlayer.missedTurns >= 2) {
                console.log(`💀 Player ${activePlayer.name} missed 2 turns. Auto-eliminating.`);
                activePlayer.bankrupt = true;
                activePlayer.surrendered = true;
                activePlayer.money = 0;
                activePlayer.inCardDraw = false;
                activePlayer.isActive = false;
                
                returnAssetsToBank(roomName, activePlayer);
                
                io.to(roomName).emit("player-surrendered", {
                    uid: activePlayer.uid,
                    name: activePlayer.name,
                    message: `${activePlayer.name} has been eliminated for being inactive (missed 2 turns).`,
                });
                
                const winCheck = checkWinCondition(roomName);
                if (winCheck.hasWinner && winCheck.winner) {
                    endGame(roomName, winCheck.winner, "last-standing");
                }
              }
            }
            
            // Never emit next-turn after endGame has marked the room finished.
            if (room.status === "in-game") {
              const passed = cardTurnService.finalizePlayerTurnExit(roomName, activePlayer.uid, true, "turn-timeout");
              if (!passed) emitRoomUpdate(roomName);
            }
        }
      }

      if (room.status !== "in-game") continue;

      if (activePlayer && activePlayer.isBot) {
        const botKey = `${roomName}_${activePlayer.uid}`;
        // Skip if already processing or still animating
        if (!processingBots.has(botKey) && !animatingPlayers[roomName]?.has(activePlayer.uid)) {
          // Check turn cooldown to prevent immediate re-triggering after card draws
          const cooldownEnd = turnCooldowns[roomName] || 0;
          if (Date.now() < cooldownEnd) {
            continue; // Wait for cooldown to expire
          }
          processingBots.add(botKey);
          playBotTurn(roomName, activePlayer.uid).catch(console.error).finally(() => {
            // If a card draw is still pending, the card coordinator owns cleanup
            // and will release this key after the final card resolves. Otherwise
            // always release it, including error/early-return paths.
            if (!cardDraw.hasPendingDraw(roomName, activePlayer.uid)) {
              processingBots.delete(botKey);
            }
          });
        }
      }
    }
  }
}, 1000);
}

if (__serverStartedGlobally) {
  server.listen(PORT, () => {
    console.log(`✅ Socket.IO server running on port ${PORT}`);
    console.log(`📊 Health check: http://localhost:${PORT}/health`);
    console.log(`🌍 Environment: ${NODE_ENV}`);
    console.log(`🌐 CORS origins: ${JSON.stringify(corsOrigins)}`);
  });
}