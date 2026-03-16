import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";
import dotenv from "dotenv";
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Try multiple locations for .env files to support both local and production layouts
const envLocations = [
  path.join(process.cwd(), '.env'),
  path.join(process.cwd(), '.env.local'),
  path.join(process.cwd(), '../monopoloy-project/.env.local'),
  path.join(__dirname, '../../.env'),
];

for (const location of envLocations) {
  if (fs.existsSync(location)) {
    dotenv.config({ path: location });
    console.log(`✅ Loaded environment from: ${location}`);
    break;
  }
}

import { updatePlayerStats, fetchPlayerWins, fetchPlayerEconomy, rewardPlayers } from './src/services/dbService.js';

const app = express();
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
const voiceMessageChunks: Record<string, { chunks: Buffer[]; timestamp: number }> = {};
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
    
    const roomList = Object.entries(rooms).map(([name, room]) => ({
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

import { initSocketService, broadcastToRoom } from './src/services/socketService.js';
initSocketService(io);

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
import { Player, CardOffer, Room } from './src/types/index.js';

// In-memory rooms
import { rooms, gameTimers, propertyBuildings, activeAuctions, pendingPurchases, animatingPlayers, turnCooldowns } from './src/services/gameState.js';

// Online user tracking for friends system: userId -> { socketId, friendIds }
const onlineUsers = new Map<string, { socketId: string; friendIds: string[] }>();

// Helper to deduplicate players in a room by uid
const deduplicatePlayers = <T extends { uid: string }>(players: T[]): T[] => {
  return players.reduce((acc: T[], player) => {
    if (!acc.find(p => p.uid === player.uid)) {
      acc.push(player);
    }
    return acc;
  }, []);
};

// Helper to emit rooms with deduplicated players
const emitRooms = () => {
  const deduplicatedRooms: Record<string, any> = {};
  for (const [roomName, room] of Object.entries(rooms)) {
    deduplicatedRooms[roomName] = {
      ...room,
      players: deduplicatePlayers(room.players),
    };
  }
  io.emit("update-rooms", { rooms: deduplicatedRooms, serverTime: Date.now() });
};

// Helper to emit rooms to a specific socket
const emitRoomsToSocket = (socket: any) => {
  const deduplicatedRooms: Record<string, any> = {};
  for (const [roomName, room] of Object.entries(rooms)) {
    deduplicatedRooms[roomName] = {
      ...room,
      players: deduplicatePlayers(room.players),
    };
  }
  socket.emit("update-rooms", { rooms: deduplicatedRooms, serverTime: Date.now() });
};

// Removed local declarations of state variables already imported from gameState.js above




import { calculateRent, checkWinCondition, hasColorMonopoly, nearestCell, nearestUtility, railroads, utilities, findPropertyOwner, endGame, startGameTimer } from './src/services/gameLogic.js';
import { registerTradeHandlers } from './src/controllers/tradeController.js';

const chanceEffects: Record<number, (player: Player, room: Room) => void> = {
  1: (p, room) => {
    // စတင် (GO) သို့ တိုက်ရိုက်သွားပါ
    p.position = 0;
    p.money += 200;
    io.to(room.name).emit("collect-money", { uid: p.uid, reason: "card" });
  },
  2: (p, room) => {
    // ပုဂံ သို့ သွားပါ (Pass GO = get 200)
    if (p.position > 34) {
      p.money += 200; // Passed GO
      io.to(room.name).emit("collect-money", { uid: p.uid, reason: "card" });
    }
    p.position = 34;
  },
  3: (p, room) => {
    // မေမြို့ သို့ သွားပါ (Pass GO = get 200)
    if (p.position > 24) {
      p.money += 200; // Passed GO
      io.to(room.name).emit("collect-money", { uid: p.uid, reason: "card" });
    }
    p.position = 24;
  },
  4: (p) => {
    // အနီးဆုံး လျှပ်စစ်/ရေပေးဝေရေးဌာနသို့ သွားပါ
    p.position = nearestUtility(p.position);
  },
  5: (p) => {
    // အနီးဆုံး ဘူတာ/ဆိပ်ကမ်း သို့ သွားပါ
    p.position = nearestCell(p.position);
  },
  6: (p) => {
    // ဘဏ်မှ အတိုးရငွေ ၅၀ ပေါင်းထည့်ပေးပါ
    p.money += 50;
  },
  7: (p) => {
    // အချုပ်ခန်းမှ အခမဲ့ထွက်ခွင့်ကတ်ကို inventory ထဲ ထည့်ပါ
    p.inventory.chanceCards.push(7);
  },
  8: (p, room) => {
    // လက်ရှိနေရာမှ ၃ ကွက် နောက်ဆုတ်ပါ
    p.position = (p.position - 3 + 40) % 40;

    // Check new position effects
    if (p.position === 0) {
      // Landed on GO (from 3) -> Collect 200
      p.money += 200;
      io.to(room.name).emit("collect-money", { uid: p.uid, reason: "card" });
    } else if (p.position === 33) {
      // Landed on Community Chest (from 36) -> Draw Card
      p.inCardDraw = true;
      io.to(room.name).emit("before-draw", {
        type: "community",
        uid: p.uid,
      });
      console.log(
        `Player ${p.name} moved back to Community Chest -> Triggering draw`,
      );
    } else if (p.position === 38) {
      // Landed on Luxury Tax (from 1) -> Pay 100
      p.money -= 100;
      io.to(room.name).emit("tax-paid", { uid: p.uid, amount: 100 });
    } else if (p.position === 4) {
      // Landed on Income Tax (from 7) -> Pay 200
      p.money -= 200;
      io.to(room.name).emit("tax-paid", { uid: p.uid, amount: 200 });
    }
  },
  9: (p) => {
    // အချုပ်ခန်းသို့ တိုက်ရိုက်သွားပါ
    p.position = 10;
  },
  10: (p) => {
    // အိမ်/ဟိုတယ် ပြုပြင်စရိတ် ၂၅ နှုတ်ပါ
    p.money -= 25;
  },
  11: (p) => {
    // ဒဏ်ကြေး ၁၅ နှုတ်ပါ
    p.money -= 15;
  },
  12: (p) => {
    // မင်္ဂလာဒုံလေဆိပ် သို့ သွားပါ
    p.position = 35;
  },
  13: (p) => {
    // ရန်ကုန် သို့ သွားပါ
    p.position = 39;
  },
  14: (p, room) => {
    // ဥက္ကဋ္ဌဖြစ်၍ အခြားသူများကို တစ်ဦးလျှင် ၅၀ စီ ပေးပါ
    const others = room.players.filter((pl: Player) => pl.uid !== p.uid);
    p.money -= 50 * others.length;
    others.forEach((pl: Player) => (pl.money += 50));
  },
  15: (p) => {
    // အဆောက်အဦးချေးငွေ သက်တမ်းစေ့၍ ၁၅၀ ရပါ
    p.money += 150;
  },
  16: (p) => {
    // ပြိုင်ပွဲနိုင်၍ ၁၀၀ ရပါ
    p.money += 100;
  },
};

// Community Chest (ပဟေဠိ) ကတ်များ၏ Logic
const communityEffects: Record<number, (player: Player, room: Room) => void> = {
  1: (p, room) => {
    // စတင် (GO) သို့ တိုက်ရိုက်သွားပါ
    p.position = 0;
    p.money += 200;
    io.to(room.name).emit("collect-money", { uid: p.uid, reason: "card" });
  },
  2: (p) => {
    // ဘဏ်အမှားကြောင့် ၂၀၀ ရပါ
    p.money += 200;
  },
  3: (p) => {
    // ဆရာဝန်ခ ၅၀ ပေးဆောင်ပါ
    p.money -= 50;
  },
  4: (p) => {
    // ရှယ်ယာရောင်းရငွေ ၅၀ ရပါ
    p.money += 50;
  },
  5: (p) => {
    // အချုပ်ခန်းမှ အခမဲ့ထွက်ခွင့်ကတ်ကို inventory ထဲ ထည့်ပါ
    p.inventory.communityChestCards.push(5);
  },
  6: (p) => {
    // အချုပ်ခန်းသို့ တိုက်ရိုက်သွားပါ
    p.position = 10;
  },
  7: (p, room) => {
    // အော်ပရာပွဲအတွက် အခြားသူများဆီမှ ၅၀ စီ ရယူပါ
    const others = room.players.filter((pl: Player) => pl.uid !== p.uid);
    p.money += 50 * others.length;
    others.forEach((pl: Player) => (pl.money -= 50));
  },
  8: (p) => {
    // အားလပ်ရက်စုငွေ ၁၀၀ ရပါ
    p.money += 100;
  },
  9: (p) => {
    // အခွန်ပြန်အမ်းငွေ ၂၀ ရပါ
    p.money += 20;
  },
  10: (p, room) => {
    // မွေးနေ့လက်ဆောင်အဖြစ် အခြားသူများဆီမှ ၁၀ စီ ရယူပါ
    const others = room.players.filter((pl: Player) => pl.uid !== p.uid);
    p.money += 10 * others.length;
    others.forEach((pl: Player) => (pl.money -= 10));
  },
  11: (p) => {
    // အာမခံကြေး ၁၀၀ ရပါ
    p.money += 100;
  },
  12: (p) => {
    // ဆေးရုံစရိတ် ၁၀၀ ပေးဆောင်ပါ
    p.money -= 100;
  },
  13: (p) => {
    // ကျောင်းလစာ ၅၀ ပေးဆောင်ပါ
    p.money -= 50;
  },
  14: (p) => {
    // အတိုင်ပင်ခံကြေး ၂၅ ရပါ
    p.money += 25;
  },
  15: (p) => {
    // အလှမယ်ပြိုင်ပွဲဆုကြေး ၁၀ ရပါ
    p.money += 10;
  },
  16: (p) => {
    // အမွေရငွေ ၁၀၀ ရပါ
    p.money += 100;
  },
};
/**
 * ကတ်များ၏ အကျိုးသက်ရောက်မှုကို လက်တွေ့အသုံးချသော Function
 * @param roomName - လက်ရှိအခန်းအမည်
 * @param uid - ကတ်ဆွဲသော player ၏ ID
 * @param deckType - Chance (ကံစမ်းမဲ) သို့မဟုတ် Community (ပဟေဠိ)
 * @param cardId - ဆွဲလိုက်သော ကတ်၏ နံပါတ် (ID)
 */
const applyCardEffect = (
  roomName: string,
  uid: string,
  deckType: string,
  cardId: number,
) => {
  // ၁။ အခန်း (Room) ရှိမရှိ အရင်စစ်မည်
  const room = rooms[roomName];
  if (!room) return;

  // ၂။ ကတ်ဆွဲသည့် Player ကို ရှာမည်
  const player = room.players.find((p) => p.uid === uid);
  if (!player) return;

  // ၃။ Deck အမျိုးအစားအလိုက် အသုံးပြုမည့် Logic Map ကို ရွေးချယ်မည်
  // Chance ဖြစ်လျှင် chanceEffects ကိုသုံးပြီး၊ မဟုတ်လျှင် communityEffects ကိုသုံးမည်
  const effectMap = deckType === "chance" ? chanceEffects : communityEffects;

  // ၄။ Card ID နှင့် ကိုက်ညီသော Logic ရှိမရှိ စစ်ဆေးပြီး Run မည်
  if (effectMap[cardId]) {
    const oldPos = player.position;

    // Reset inCardDraw BEFORE applying effect.
    // This allows the effect (e.g. Card 8) to set it back to true if a new draw is triggered.
    player.inCardDraw = false;

    // သက်ဆိုင်ရာ function ထဲသို့ player နှင့် room data များ ပေးပို့လိုက်သည်
    effectMap[cardId](player, room);

    console.log(
      `✅ Applied ${deckType} card ID ${cardId} for player ${player.name}`,
    );
    console.log(player);

    // If position changed, emit move-result so client animates it
    if (player.position !== oldPos) {
      // Find next player index to match the move-result format (even though turn passes later)
      // Actually, we plan to pass turn AFTER this function based on the client call.
      // But move-result expects a nextPlayerUid.
      // Let's calculate who WOULD be next.
      const currentIndex = room.players.findIndex((p) => p.uid === uid);
      const nextIndex = (currentIndex + 1) % room.players.length;

      // Check for backward movement (Card 8: Go Back 3 Spaces)
      let isBackward = false;
      if (deckType === "chance" && cardId === 8) {
        isBackward = true;
      }

      let nextUid = room.players[nextIndex].uid;
      // If player triggered another draw (e.g. Chance -> Community), turn stays with them
      if (player.inCardDraw) {
        nextUid = player.uid;
      }

      io.to(roomName).emit("move-result", {
        uid,
        from: oldPos,
        to: player.position,
        money: player.money,
        nextPlayerUid: nextUid, // Correctly anticipate turn pass or stay
        isBackward,
      });

      // ================= RENT PAYMENT FOR CARD MOVEMENTS =================
      // Check if landed on owned property and pay rent (for cards that move to properties)
      // Skip rent check for: GO (0), Jail (10), Chance/Community positions
      const skipRentPositions = [0, 10, 2, 7, 17, 22, 33, 36]; // GO, Jail, Chance, Community
      if (!skipRentPositions.includes(player.position)) {
        const cardBuildingLevel = propertyBuildings[roomName]?.[player.position] || 0;
        const rentResult = calculateRent(room, player.position, roomName, 0, cardBuildingLevel); // dice=0 for card movement
        
        if (rentResult.owner && rentResult.owner.uid !== player.uid && rentResult.rentAmount > 0) {
          // Check if player has enough money
          if (player.money < rentResult.rentAmount) {
            // Player cannot pay full rent - check if they have assets to sell
            const hasProperties = player.inventory.properties.length > 0;
            const totalPropertiesValue = player.inventory.properties.reduce((sum: number, propIdx: number) => {
              let origPrice = 0;
              if (propIdx <= 10) origPrice = propIdx * 20;
              else if (propIdx <= 20) origPrice = propIdx * 15;
              else if (propIdx <= 30) origPrice = propIdx * 12;
              else origPrice = propIdx * 10;
              return sum + Math.floor(origPrice / 2); // Sell price is half
            }, 0);
            
            const canPayBySelling = totalPropertiesValue >= (rentResult.rentAmount - player.money);
            
            if (hasProperties && canPayBySelling) {
              // Player has properties to sell - emit force-sell event
              console.log(`🏦 ${player.name} needs to sell properties to pay Ks ${rentResult.rentAmount} rent from card (has Ks ${player.money})`);
              
              io.to(roomName).emit("force-sell-required", {
                uid: player.uid,
                debtAmount: rentResult.rentAmount - player.money,
                totalRent: rentResult.rentAmount,
                ownerUid: rentResult.owner.uid,
                propertyIndex: player.position,
                hasHotel: rentResult.hasHotel,
                hasMonopoly: rentResult.hasMonopoly,
              });
              
              io.to(roomName).emit("update-rooms", rooms);
              return; // Stop here - wait for player to sell
            } else {
              // Player has no properties or not enough - go bankrupt
              const amountPaid = player.money;
              player.money = 0;
              player.bankrupt = true;
              rentResult.owner.money += amountPaid;
              
              console.log(`💀 ${player.name} is BANKRUPT from card! Couldn't pay Ks ${rentResult.rentAmount}, paid Ks ${amountPaid}`);
              
              io.to(roomName).emit("player-bankrupt", {
                uid: player.uid,
                name: player.name,
                debtAmount: rentResult.rentAmount - amountPaid,
                paidAmount: amountPaid,
                ownerUid: rentResult.owner.uid,
                ownerName: rentResult.owner.name,
              });
              
              io.to(roomName).emit("rent-paid", {
                fromUid: player.uid,
                toUid: rentResult.owner.uid,
                propertyIndex: player.position,
                amount: amountPaid,
                hasHotel: rentResult.hasHotel,
                hasMonopoly: rentResult.hasMonopoly,
                isPartial: true,
                isBankruptcy: true,
                baseRent: rentResult.baseRent,
                buildingLevel: rentResult.buildingLevel,
                houseCount: rentResult.houseCount,
              });
              
              // Check for winner
              const winCheck = checkWinCondition(roomName);
              if (winCheck.hasWinner && winCheck.winner) {
                endGame(roomName, winCheck.winner, "last-standing");
              }
            }
          } else {
            // Pay full rent
            player.money -= rentResult.rentAmount;
            rentResult.owner.money += rentResult.rentAmount;
            
            console.log(`💰 ${player.name} paid Ks ${rentResult.rentAmount} rent to ${rentResult.owner.name} from card ${rentResult.hasHotel ? '(with hotel)' : ''} ${rentResult.hasMonopoly ? '(monopoly bonus)' : ''}`);
            
            io.to(roomName).emit("rent-paid", {
              fromUid: player.uid,
              toUid: rentResult.owner.uid,
              propertyIndex: player.position,
              amount: rentResult.rentAmount,
              hasHotel: rentResult.hasHotel,
              hasMonopoly: rentResult.hasMonopoly,
              isPartial: false,
              isFromCard: true,
              baseRent: rentResult.baseRent,
              buildingLevel: rentResult.buildingLevel,
              houseCount: rentResult.houseCount,
            });
          }
        }
      }
    }

    // player.inCardDraw = false; // Moved to before effect application
  } else {
    // logic မရှိသေးသော ကတ်နံပါတ်ဆိုလျှင် log ထုတ်ပြမည်
    console.log(`⚠️ No logic defined for ${deckType} card ID: ${cardId}`);
  }

  // ၅။ အပြောင်းအလဲများပြီးနောက် Room State ကို Update လုပ်ရန်အတွက်
  // ဒီ function ပြီးရင်
  io.to(roomName).emit("update-rooms", rooms);
};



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
    const playerWins = await fetchPlayerWins(user.uid);
    const economyAndCosmetics = await fetchPlayerEconomy(user.uid);

    rooms[roomName] = {
      name: roomName,
      creatorUid: user.uid,
      players: [
        {
          uid: user.uid,
          name: user.name,
          socketId: socket.id,
          identifier: user.identifier,
          money: 1500,
          position: 0,
          inCardDraw: false,
          isActive: false,
          color: user.color || "",
          wins: playerWins,
          equippedItems: {
            dice_skin: economyAndCosmetics.dice_skin,
            board_theme: economyAndCosmetics.board_theme,
            avatar: economyAndCosmetics.avatar,
          },
          inventory: {
            chanceCards: [],
            communityChestCards: [],
            properties: [],
          },
        },
      ],
      maxPlayers,
      status: "waiting",
    };

    socket.join(roomName);
    emitRooms();
    socket.emit("room-created", roomName);
  });

  // Join existing room
  socket.on("join-room", async ({ roomName, user }) => {
    const room = rooms[roomName];
    if (!room) {
      socket.emit("error", "Room does not exist");
      return;
    }

    if (room.status === "finished") {
      socket.emit("error", "ဂိမ်းပြီးဆုံးသွားပြီဖြစ်၍ ဝင်ရောက်၍မရတော့ပါ။");
      return;
    }

    // Check if player already exists in the room (reconnecting or taking over)
    const existingPlayer = room.players.find((p) => p.uid === user.uid);
    if (existingPlayer) {
      // Reconnect the player - update socket ID and status
      existingPlayer.disconnected = false;
      existingPlayer.socketId = socket.id;

      // Refresh their cosmetics returning from the shop
      const economyAndCosmetics = await fetchPlayerEconomy(user.uid);
      existingPlayer.equippedItems = {
        dice_skin: economyAndCosmetics.dice_skin,
        board_theme: economyAndCosmetics.board_theme,
        avatar: economyAndCosmetics.avatar,
      };

      console.log(`🔌 Player ${existingPlayer.name} reconnected/joined back to ${roomName}`);
      
      socket.join(roomName);
      emitRooms();
      socket.emit("room-joined", roomName);
      socket.emit("player-reconnected", {
        uid: existingPlayer.uid,
        name: existingPlayer.name,
        message: "Welcome back! You have rejoined the game.",
      });
      
      // Notify other players
      io.to(roomName).emit("player-reconnected-notification", {
        uid: existingPlayer.uid,
        name: existingPlayer.name,
        message: `${existingPlayer.name} has reconnected to the game`,
      });
      return;
    }

    if (room.players.length >= room.maxPlayers) {
      socket.emit("error", "Room full");
      return;
    }

    // Fetch player's wins and economy/cosmetics from database
    const playerWins = await fetchPlayerWins(user.uid);
    const economyAndCosmetics = await fetchPlayerEconomy(user.uid);

    room.players.push({
      uid: user.uid,
      name: user.name,
      identifier: user.identifier,
      socketId: socket.id,
      money: 1500,
      position: 0,
      inCardDraw: false,
      isActive: false,
      color: user.color || "",
      wins: playerWins,
      equippedItems: {
        dice_skin: economyAndCosmetics.dice_skin,
        board_theme: economyAndCosmetics.board_theme,
        avatar: economyAndCosmetics.avatar,
      },
      inventory: {
        chanceCards: [],
        communityChestCards: [],
        properties: [],
      },
    });

    socket.join(roomName);
    emitRooms();
    socket.emit("room-joined", roomName);
  });

  // Add bot to room (only in waiting status)
  socket.on("add-bot", ({ roomName, botDifficulty }) => {
    const room = rooms[roomName];
    if (!room) return;
    if (room.status !== "waiting") {
      socket.emit("error", "Can only add bots before the game starts");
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

    // Remove bot from processing set if it's currently taking a turn
    const botKey = `${roomName}_${botUid}`;
    if (processingBots.has(botKey)) {
      processingBots.delete(botKey);
    }

    // Pass turn to next player if the bot was active
    const botPlayer = room.players.find((p) => p.uid === botUid);
    if (botPlayer && botPlayer.isActive && room.status === "in-game") {
      passBotTurn(roomName, botUid);
    }

    room.players = room.players.filter((p) => p.uid !== botUid);
    io.to(roomName).emit("update-rooms", rooms);
    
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
  socket.on("leave-room", ({ roomName, uid }) => {
    const room = rooms[roomName];
    if (!room) return;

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
      returnAssetsToBank(roomName, leavingPlayer);
      leavingPlayer.surrendered = true;
      leavingPlayer.disconnected = true;
      leavingPlayer.isActive = false;
      
      // Check if this leaves only 1 active player
      const activePlayers = room.players.filter(p => !p.surrendered && !p.bankrupt);
      if (activePlayers.length === 1) {
        const winner = activePlayers[0];
        console.log(`🏆 Game ending in ${roomName} (player left)`);
        endGame(roomName, winner, "last-standing");
      } else if (leavingPlayer.uid === room.players.find(p => p.isActive)?.uid) {
        // If it was their turn, pass it handled by next-turn logic/interval
      }
    } else {
      // Pre-game or post-game (finished): actually remove them
      // This is crucial for cleanup after game ends
      console.log(`📡 ${leavingPlayer?.name || uid} left room ${roomName} (${room.status}) - removing from player list`);
      room.players = room.players.filter((p) => p.uid !== uid);
      
      // Delete room when empty
      if (room.players.length === 0) {
        delete rooms[roomName];
        console.log(`🗑️ Room "${roomName}" deleted - no players left`);
      }
    }

    socket.leave(roomName);
    emitRooms();
  });

  // ================= Surrender (Stop playing but watch) =================
  socket.on("surrender", ({ roomName, uid }) => {
    const room = rooms[roomName];
    if (!room || room.status !== "in-game") {
      socket.emit("error", "Cannot surrender - game not in progress");
      return;
    }

    const player = room.players.find((p) => p.uid === uid);
    if (!player) {
      socket.emit("error", "Player not found");
      return;
    }

    // Return all assets to bank before surrendering
    returnAssetsToBank(roomName, player);

    // Mark player as surrendered
    player.surrendered = true;
    player.isActive = false;

    console.log(`🏳️ ${player.name} surrendered in ${roomName}`);

    // Broadcast surrender to all players
    io.to(roomName).emit("player-surrendered", {
      uid: player.uid,
      name: player.name,
      message: `${player.name} has surrendered and is now watching`,
    });

    // Check if game should end
    const winCheck = checkWinCondition(roomName);
    if (winCheck.hasWinner && winCheck.winner) {
      console.log(`🏆 Game ending in ${roomName} (surrender)`);
      endGame(roomName, winCheck.winner, "last-standing");
    } else {
      // Pass turn to next active player if current player surrendered
      const currentIndex = room.players.findIndex((p) => p.uid === uid);
      let nextIndex = (currentIndex + 1) % room.players.length;
      
      // Find next non-surrendered/non-bankrupt/non-disconnected player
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
        
        // Emit explicit next-turn event for reliable turn synchronization
        room.lastTurnTimestamp = Date.now();
        io.to(roomName).emit("next-turn", {
          nextPlayerUid: room.players[nextIndex].uid,
          nextPlayerIndex: nextIndex,
          lastTurnTimestamp: room.lastTurnTimestamp,
          turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
          serverTime: Date.now(),
        });
      }
      
      io.to(roomName).emit("update-rooms", rooms);
    }
  });

  // ================= Declare Bankruptcy (Lost but watch) =================
  socket.on("declare-bankruptcy", ({ roomName, uid, ownerUid, debtAmount }) => {
    const room = rooms[roomName];
    if (!room || room.status !== "in-game") {
      socket.emit("error", "Cannot declare bankruptcy - game not in progress");
      return;
    }

    const player = room.players.find((p) => p.uid === uid);
    const owner = room.players.find((p) => p.uid === ownerUid);
    if (!player) {
      socket.emit("error", "Player not found");
      return;
    }

    // Return all assets to bank before bankruptcy
    returnAssetsToBank(roomName, player);

    // Mark player as bankrupt
    const amountPaid = player.money;
    player.money = 0;
    player.bankrupt = true;
    player.isActive = false;
    
    if (owner) {
      owner.money += amountPaid;
    }

    console.log(`💀 ${player.name} declared BANKRUPTCY! Paid Ks ${amountPaid} to ${owner?.name || 'bank'}`);

    // Broadcast bankruptcy to all players
    io.to(roomName).emit("player-bankrupt", {
      uid: player.uid,
      name: player.name,
      debtAmount: debtAmount - amountPaid,
      paidAmount: amountPaid,
      ownerUid: ownerUid,
      ownerName: owner?.name || "Bank",
    });

    // Check if game should end
    const winCheck = checkWinCondition(roomName);
    if (winCheck.hasWinner && winCheck.winner) {
      console.log(`🏆 Game ending in ${roomName} (bankruptcy)`);
      endGame(roomName, winCheck.winner, "last-standing");
    } else {
      // Pass turn to next active player
      const currentIndex = room.players.findIndex((p) => p.uid === uid);
      let nextIndex = (currentIndex + 1) % room.players.length;
      
      // Find next non-surrendered/non-bankrupt/non-disconnected player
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
        
        io.to(roomName).emit("next-turn", {
          nextPlayerUid: room.players[nextIndex].uid,
          nextPlayerIndex: nextIndex,
          lastTurnTimestamp: room.lastTurnTimestamp || Date.now(),
          turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
          serverTime: Date.now(),
        });
      }
      
      io.to(roomName).emit("update-rooms", rooms);
    }
  });

  // ================= Pay Debt After Selling Properties =================
  // This handler is now redundant as there's another one at line 1058
  // I will remove it to avoid confusion and ensure we use the centralized one.

  // Kick player (only room creator, only before game starts)
  socket.on("kick-player", ({ roomName, uid }) => {
    const room = rooms[roomName];
    if (!room) return;
    if (room.status !== "waiting") return;
    
    // Only the creator can kick
    if (room.creatorUid !== socket.data?.uid) {
      // Fallback: check if the kicker is the first player
      const kickerPlayer = room.players.find(p => p.socketId === socket.id);
      if (!kickerPlayer || (room.creatorUid && room.creatorUid !== kickerPlayer.uid)) return;
    }

    const targetPlayer = room.players.find(p => p.uid === uid);
    if (!targetPlayer) return;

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
  socket.on("delete-room", ({ roomName }) => {
    delete rooms[roomName];
    emitRooms();
  });

  // ================= Animation Complete Handler =================
socket.on("animation-complete", ({ roomName, uid }) => {
  if (!animatingPlayers[roomName]) {
    animatingPlayers[roomName] = new Set();
  }
  animatingPlayers[roomName].delete(uid);
  console.log(`✅ Animation complete for player ${uid} in ${roomName}`);
});

// ================= Animation Start Handler =================
socket.on("animation-start", ({ roomName, uid }) => {
  if (!animatingPlayers[roomName]) {
    animatingPlayers[roomName] = new Set();
  }
  animatingPlayers[roomName].add(uid);
  console.log(`🎬 Animation started for player ${uid} in ${roomName}`);
});

// ================= Pay Debt =================
socket.on("pay-debt", ({ roomName, uid, ownerUid, amount, propertyIndex }) => {
  const room = rooms[roomName];
  if (!room || room.status !== "in-game") return;

  const player = room.players.find((p) => p.uid === uid);
  const owner = room.players.find((p) => p.uid === ownerUid);
  if (!player || !owner) return;

  if (player.money >= amount) {
    player.money -= amount;
    owner.money += amount;

    broadcastToRoom(roomName, "debt-paid", {
      fromUid: uid,
      toUid: ownerUid,
      amount,
      propertyIndex,
    });

    // Pass turn
    const currentIndex = room.players.findIndex((p) => p.uid === uid);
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
    room.lastTurnTimestamp = Date.now();
    broadcastToRoom(roomName, "next-turn", {
      nextPlayerUid: room.players[nextIndex].uid,
      nextPlayerIndex: nextIndex,
      lastTurnTimestamp: room.lastTurnTimestamp,
      turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
      serverTime: Date.now(),
    });

    emitRooms();
  }
});

// ================= Declare Bankruptcy =================
socket.on("declare-bankruptcy", ({ roomName, uid, ownerUid, debtAmount }) => {
  const room = rooms[roomName];
  if (!room) return;

  const player = room.players.find((p) => p.uid === uid);
  const owner = room.players.find((p) => p.uid === ownerUid);
  if (!player) return;

  const amountPaid = player.money;
  player.money = 0;
  player.bankrupt = true;
  player.isActive = false;

  if (owner) {
    owner.money += amountPaid;
  }

  returnAssetsToBank(roomName, player);

  broadcastToRoom(roomName, "player-bankrupt", {
    uid,
    name: player.name,
    debtAmount,
    paidAmount: amountPaid,
    ownerUid,
    ownerName: owner?.name,
  });

  const winCheck = checkWinCondition(roomName);
  if (winCheck.hasWinner && winCheck.winner) {
    endGame(roomName, winCheck.winner, "last-standing");
  } else {
    // Pass turn
    const currentIndex = room.players.findIndex((p) => p.uid === uid);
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
    room.lastTurnTimestamp = Date.now();
    broadcastToRoom(roomName, "next-turn", {
      nextPlayerUid: room.players[nextIndex].uid,
      nextPlayerIndex: nextIndex,
      lastTurnTimestamp: room.lastTurnTimestamp,
      turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
      serverTime: Date.now(),
    });

    emitRooms();
  }
});

// ================= Jail Card Decision =================
socket.on("jail-card-decision", ({ roomName, uid, useCard }) => {
  const room = rooms[roomName];
  if (!room) return;

  const player = room.players.find((p) => p.uid === uid);
  if (!player) return;

  if (useCard) {
    // Use get out of jail card
    if (player.inventory.chanceCards.includes(7)) {
      player.inventory.chanceCards = player.inventory.chanceCards.filter(id => id !== 7);
    } else if (player.inventory.communityChestCards.includes(5)) {
      player.inventory.communityChestCards = player.inventory.communityChestCards.filter(id => id !== 5);
    }

    broadcastToRoom(roomName, "jail-card-used", {
      uid,
      message: `${player.name} used a Get Out of Jail Free card!`,
    });
  } else {
    // Go to jail
    player.position = 10;
    broadcastToRoom(roomName, "player-moved", { uid, position: 10, reason: "jail" });
  }
});

  socket.on("start-game", async ({ roomName, gameRules }) => {
    const room = rooms[roomName];
    if (!room || room.players.length < 2) {
      socket.emit("error", "Need at least 2 players to start the game");
      return;
    }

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

    // Deduct coins from all players if entry fee is set
    if (coinsCost > 0) {
      // Check balances first
      for (const p of room.players) {
        if (!p.isBot) {
          const economy = await fetchPlayerEconomy(p.uid);
          if (economy.coins < coinsCost) {
            socket.emit("error", `Player ${p.name} doesn't have enough coins (${coinsCost})!`);
            return;
          }
        }
      }
      // Deduct coins
      const { deductCoins } = await import('./src/services/dbService.js');
      for (const p of room.players) {
        if (!p.isBot) {
          const originalBalance = (await fetchPlayerEconomy(p.uid)).coins;
          await deductCoins(p.uid, coinsCost);
          const newBalance = originalBalance - coinsCost;
          // Emit dialog notification to each player individually
          io.to(p.socketId || roomName).emit("coin-deduction-dialog", {
            playerName: p.name,
            originalBalance,
            deductedAmount: coinsCost,
            newBalance,
            message: `💰 ${p.name} မှ မူလ ${originalBalance} coins မှ ${coinsCost} coins နှုတ်ယူခြင်း\nကျန်ရှိ ${newBalance} coins`,
          });
        }
      }
      broadcastToRoom(roomName, "coins-deducted", { amount: coinsCost });
    }

    const startingMoney = room.gameRules?.startingMoney ?? 1500;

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

    io.to(roomName).emit("update-rooms", rooms);
    console.log(`\ud83c\udfae Game started in ${roomName} with ${room.players.length} players (Starting money: ${startingMoney}, Entry fee: ${coinsCost})`);
    console.log(`\ud83c\udfc6 Player wins loaded:`, room.players.map(p => `${p.name}: ${p.wins}`).join(', '));
  });

  // ================= Player Move (Dice Roll) =================
  socket.on("player-move", ({ roomName, uid }) => {
    const room = rooms[roomName];
    if (!room) return;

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
        
        io.to(roomName).emit("update-rooms", rooms);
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
      player.inCardDraw = true;
      io.to(roomName).emit("before-draw", {
        type: "chance",
        uid: player.uid,
      });

      // Emit move result but keep current player active
      io.to(roomName).emit("move-result", {
        uid,
        from: oldPos,
        to: player.position,
        money: player.money,
        nextPlayerUid: uid, // Still current player's turn
      });

      io.to(roomName).emit("update-rooms", rooms);
      return; // Stop here, do not pass turn
    }

    if (communityPositions.includes(player.position)) {
      player.inCardDraw = true;
      io.to(roomName).emit("before-draw", {
        type: "community",
        uid: player.uid,
      });

      // Emit move result but keep current player active
      io.to(roomName).emit("move-result", {
        uid,
        from: oldPos,
        to: player.position,
        money: player.money,
        nextPlayerUid: uid, // Still current player's turn
      });

      io.to(roomName).emit("update-rooms", rooms);
      return; // Stop here, do not pass turn
    }

    // ================= RENT PAYMENT LOGIC =================
    // Check if landed property is owned and pay rent
    const moveBuildingLevel = propertyBuildings[roomName]?.[player.position] || 0;
    const rentResult = calculateRent(room, player.position, roomName, dice, moveBuildingLevel);
    
    if (rentResult.owner && rentResult.owner.uid !== player.uid && rentResult.rentAmount > 0) {
      // Check if player has enough money
      if (player.money < rentResult.rentAmount) {
        // Player cannot pay full rent - check if they have assets to sell
        const hasProperties = player.inventory.properties.length > 0;
        const totalPropertiesValue = player.inventory.properties.reduce((sum: number, propIdx: number) => {
          const propInfo = propertyRentData[propIdx];
          let origPrice = 0;
          if (propIdx <= 10) origPrice = propIdx * 20;
          else if (propIdx <= 20) origPrice = propIdx * 15;
          else if (propIdx <= 30) origPrice = propIdx * 12;
          else origPrice = propIdx * 10;
          return sum + Math.floor(origPrice / 2); // Sell price is half
        }, 0);
        
        const canPayBySelling = totalPropertiesValue >= (rentResult.rentAmount - player.money);
        
        if (hasProperties && canPayBySelling) {
          // Player has properties to sell - emit force-sell event
          console.log(`🏦 ${player.name} needs to sell properties to pay Ks ${rentResult.rentAmount} rent (has Ks ${player.money})`);
          
          io.to(roomName).emit("force-sell-required", {
            uid: player.uid,
            debtAmount: rentResult.rentAmount - player.money,
            totalRent: rentResult.rentAmount,
            ownerUid: rentResult.owner.uid,
            propertyIndex: player.position,
            hasHotel: rentResult.hasHotel,
            hasMonopoly: rentResult.hasMonopoly,
          });
          
          // DON'T pass turn - player must sell properties first
          io.to(roomName).emit("move-result", {
            uid,
            from: oldPos,
            to: player.position,
            money: player.money,
            nextPlayerUid: uid, // Stay on current player
          });
          
          io.to(roomName).emit("update-rooms", rooms);
          return; // Stop here - wait for player to sell
        } else {
          // Player has no properties or not enough - go bankrupt
          const amountPaid = player.money;
          player.money = 0;
          player.bankrupt = true;
          rentResult.owner.money += amountPaid;
          
          console.log(`💀 ${player.name} is BANKRUPT! Couldn't pay Ks ${rentResult.rentAmount}, paid Ks ${amountPaid}`);
          
          io.to(roomName).emit("player-bankrupt", {
            uid: player.uid,
            name: player.name,
            debtAmount: rentResult.rentAmount - amountPaid,
            paidAmount: amountPaid,
            ownerUid: rentResult.owner.uid,
            ownerName: rentResult.owner.name,
          });
          
          io.to(roomName).emit("rent-paid", {
            fromUid: player.uid,
            toUid: rentResult.owner.uid,
            propertyIndex: player.position,
            amount: amountPaid,
            hasHotel: rentResult.hasHotel,
            hasMonopoly: rentResult.hasMonopoly,
            isPartial: true,
            isBankruptcy: true,
            baseRent: rentResult.baseRent,
            buildingLevel: rentResult.buildingLevel,
            houseCount: rentResult.houseCount,
          });
          
          // Check for winner
          const winCheck = checkWinCondition(roomName);
          if (winCheck.hasWinner && winCheck.winner) {
            endGame(roomName, winCheck.winner, "last-standing");
          }
        }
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
    io.to(roomName).emit("update-rooms", rooms);
  });

  // ၁။ Socket Listeners တွေကို အပြင်မှာ တစ်ခါပဲ ထားပါ
  socket.on("show-card-effect", ({ roomName, uid }) => {
    const room = rooms[roomName];
    if (room.name !== roomName) return;

    const player = room.players.find((p) => p.uid === uid);

    if (!player) return;

    // ကစားသမား ရောက်နေတဲ့ နေရာပေါ် မူတည်ပြီး ဘယ် Deck သုံးမလဲ ဆုံးဖြတ်မယ်
    let cardId;
    let type;
    const chancePositions = [7, 22, 36];
    const communityPositions = [2, 17, 33];
    if (chancePositions.includes(player.position)) {
      cardId = drawCard(chanceDeck);
      // cardId = 7;
      type = "chance";

      console.log(player);
    } else if (communityPositions.includes(player.position)) {
      cardId = drawCard(communityDeck);
      // cardId=5;
      type = "community";

      console.log(player);
    }

    if (cardId !== undefined) {
      io.to(roomName).emit("draw-card", { type, uid, cardId });
    }
  });

  // client ဘက်က chance နဲ့ community card ကိုရရှိကြောင်း စောင့်ကြည့်ပြီးမှ applyCardEffect ကိုလုပ်မယ်
  socket.on("confirm-card-effect", ({ roomName, uid, deckType, cardId }) => {
    console.log(`🎴 confirm-card-effect received: ${deckType} card ${cardId} for uid ${uid}`);
    
    applyCardEffect(roomName, uid, deckType, cardId);

    const room = rooms[roomName];
    if (!room) {
      console.log(`❌ Room ${roomName} not found in confirm-card-effect`);
      return;
    }
    
    const player = room.players.find((p) => p.uid === uid);
    console.log(`👤 Player after applyCardEffect: ${player?.name}, inCardDraw: ${player?.inCardDraw}`);

    // If the effect triggered another draw (e.g. Chance 8 -> Community Chest),
    // do NOT pass the turn yet.
    if (player && player.inCardDraw) {
      console.log(`⏹️ Turn NOT passing - player still in card draw`);
      return;
    }

    //Now that the effect (like moving to yangon) is applied,
    //we can broadcast the new postion and pass the turn to the next player
    const currentIndex = room.players.findIndex((p) => p.uid === uid);
    console.log(`🔄 Passing turn from player at index ${currentIndex} (uid: ${uid})`);
    
    // Find next non-surrendered/non-bankrupt player
    let nextIndex = (currentIndex + 1) % room.players.length;
    let loops = 0;
    while ((room.players[nextIndex]?.surrendered || room.players[nextIndex]?.bankrupt) && loops < room.players.length) {
      nextIndex = (nextIndex + 1) % room.players.length;
      loops++;
    }
    
    console.log(`🎯 Next player index: ${nextIndex}, uid: ${room.players[nextIndex]?.uid}, name: ${room.players[nextIndex]?.name}`);
    
    room.players = room.players.map((p, i) => ({
      ...p,
      isActive: i === nextIndex,
    }));
    
    // Verify the active flags
    const activePlayers = room.players.filter(p => p.isActive);
    console.log(`✅ Active players count: ${activePlayers.length}, active uid: ${activePlayers[0]?.uid}`);
    
    // Emit explicit next-turn event for reliable turn synchronization
    room.lastTurnTimestamp = Date.now(); // Update timer for next player
    io.to(roomName).emit("next-turn", {
      nextPlayerUid: room.players[nextIndex].uid,
      nextPlayerIndex: nextIndex,
      lastTurnTimestamp: room.lastTurnTimestamp,
      turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
      serverTime: Date.now(),
    });
    
    io.to(roomName).emit("update-rooms", rooms);
    console.log(`📤 Emitted next-turn and update-rooms for room ${roomName}`);
  });

  // ================= Buy Property =================
  socket.on("buy-property", ({ roomName, uid, propertyIndex, price }) => {
    const room = rooms[roomName];
    if (!room) return;

    // Initialize pending purchases for this room if not exists
    if (!pendingPurchases[roomName]) {
      pendingPurchases[roomName] = new Set();
    }

    // Check if property is already being purchased (race condition protection)
    if (pendingPurchases[roomName].has(propertyIndex)) {
      socket.emit("error", "Property purchase is already in progress");
      return;
    }

    // Check if property is already owned (double-check on server)
    const isAlreadyOwned = room.players.some((p) =>
      p.inventory.properties.includes(propertyIndex)
    );
    if (isAlreadyOwned) {
      socket.emit("error", "Property already owned");
      return;
    }

    // Server-authoritative price: use propertyRentData instead of client-sent price
    const propertyData = propertyRentData[propertyIndex];
    if (!propertyData) {
      socket.emit("error", "Invalid property");
      return;
    }
    const serverPrice = propertyData.originalPrice;

    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;

    // Check if player has enough money (using server-authoritative price)
    if (player.money < serverPrice) {
      socket.emit("error", "Not enough money");
      return;
    }

    // Add to pending purchases to prevent race conditions
    pendingPurchases[roomName].add(propertyIndex);

    // Deduct money and add property to inventory
    player.money -= serverPrice;
    player.inventory.properties.push(propertyIndex);

    console.log(`✅ Player ${player.name} bought property ${propertyIndex} for $${serverPrice}`);
    console.log(`📦 Player inventory now:`, player.inventory);

    // Remove from pending purchases after successful purchase
    pendingPurchases[roomName].delete(propertyIndex);

    // Broadcast to all players in the room
    io.to(roomName).emit("property-bought", {
      uid,
      propertyIndex,
      price: serverPrice,
    });

    // Update room state - include full room data with inventory
    console.log(`📤 Broadcasting room update for ${roomName}`);
    console.log(`📦 Player ${player.name} inventory:`, JSON.stringify(player.inventory));
    io.to(roomName).emit("update-rooms", rooms);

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

    io.to(roomName).emit("move-result", {
      uid,
      from: player.position,
      to: player.position,
      money: player.money,
      nextPlayerUid: room.players[nextIndex].uid,
    });

    io.to(roomName).emit("update-rooms", rooms);
  });

  // ================= Build Hotel =================
  socket.on("build-hotel", ({ roomName, uid, propertyIndex, cost }) => {
    const room = rooms[roomName];
    if (!room) return;

    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;

    // Check if player owns the property
    if (!player.inventory.properties.includes(propertyIndex)) {
      socket.emit("error", "You don't own this property");
      return;
    }

    // Initialize hotels for room if not exists
    if (!propertyBuildings[roomName]) {
      propertyBuildings[roomName] = {};
    }

    // Check if hotel already exists (level 5)
    if (propertyBuildings[roomName][propertyIndex] === 5) {
      socket.emit("error", "Hotel already built on this property");
      return;
    }

    // Check if player has enough money
    if (player.money < cost) {
      socket.emit("error", "Not enough money to build hotel");
      return;
    }

    // Check if player has monopoly (required to build hotel)
    const propertyInfo = propertyRentData[propertyIndex];
    if (!propertyInfo) {
      socket.emit("error", "Cannot build hotel on this property");
      return;
    }

    const hasMonopoly = hasColorMonopoly(room, uid, propertyInfo.color);
    if (!hasMonopoly) {
      socket.emit("error", "You need monopoly to build hotel");
      return;
    }

    // Build hotel (level 5)
    player.money -= cost;
    propertyBuildings[roomName][propertyIndex] = 5;

    console.log(`🏨 Player ${player.name} built hotel on property ${propertyIndex} for Ks ${cost}`);

    // Broadcast to all players
    io.to(roomName).emit("hotel-built", {
      uid,
      propertyIndex,
      cost,
    });

    io.to(roomName).emit("update-rooms", rooms);
  });

  // ================= Build House =================
  socket.on("build-house", ({ roomName, uid, propertyIndex, cost }) => {
    const room = rooms[roomName];
    if (!room) return;

    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;

    // Check if player owns the property
    if (!player.inventory.properties.includes(propertyIndex)) {
      socket.emit("error", "You don't own this property");
      return;
    }

    // Initialize buildings for room if not exists
    if (!propertyBuildings[roomName]) {
      propertyBuildings[roomName] = {};
    }

    const currentLevel = propertyBuildings[roomName][propertyIndex] || 0;

    // Check if maximum reached (level 5 = hotel is the max)
    if (currentLevel >= 5) {
      socket.emit("error", "Maximum buildings reached - hotel already built (level 5)");
      return;
    }

    // Check if player has enough money
    if (player.money < cost) {
      socket.emit("error", "Not enough money to build house");
      return;
    }

    // Check if player has monopoly (required to build houses)
    const propertyInfo = propertyRentData[propertyIndex];
    if (!propertyInfo) {
      socket.emit("error", "Cannot build house on this property");
      return;
    }

    const hasMonopoly = hasColorMonopoly(room, uid, propertyInfo.color);
    if (!hasMonopoly) {
      socket.emit("error", "You need monopoly to build houses");
      return;
    }

    // Build house (increment level by 1)
    const newLevel = currentLevel + 1;
    player.money -= cost;
    propertyBuildings[roomName][propertyIndex] = newLevel;

    const isHotel = newLevel === 5;
    console.log(`🏠 Player ${player.name} built ${isHotel ? 'hotel' : 'house ' + newLevel} on property ${propertyIndex} for $${cost}`);

    // Broadcast to all players
    io.to(roomName).emit("house-built", {
      uid,
      propertyIndex,
      houseCount: newLevel >= 5 ? 4 : newLevel,
      hasHotel: isHotel,
      cost,
    });

    io.to(roomName).emit("update-rooms", rooms);
  });

  // ================= AUCTION SYSTEM =================
  // Start auction when player declines to buy property
  socket.on("start-auction", ({ roomName, propertyIndex, startingPrice }) => {
    const room = rooms[roomName];
    if (!room) return;

    // Check if auction already active
    if (activeAuctions[roomName]?.active) {
      socket.emit("error", "Auction already in progress");
      return;
    }

    const cell = propertyRentData[propertyIndex];
    const propertyName = cell ? `Property ${propertyIndex}` : `Property ${propertyIndex}`;

    // Initialize auction
    activeAuctions[roomName] = {
      propertyIndex,
      currentBid: startingPrice || 10,
      highestBidder: null,
      bids: [],
      active: true,
      endTime: Date.now() + 30000, // 30 seconds auction
    };

    // Broadcast auction start to all players in room
    io.to(roomName).emit("auction-started", {
      propertyIndex,
      startingPrice: startingPrice || 10,
      propertyName,
      message: `🔨 Auction started for ${propertyName}! Starting bid: $${startingPrice || 10}`,
      endTime: Date.now() + 30000,
    });

    console.log(`🔨 Auction started in ${roomName} for property ${propertyIndex} at $${startingPrice || 10}`);

    // Auto-end auction after 30 seconds
    setTimeout(() => {
      const auction = activeAuctions[roomName];
      if (auction?.active) {
        console.log(`⏰ Auto-ending auction in ${roomName}`);
        endAuctionInternal(roomName, room);
      }
    }, 30000);
  });

  // Place bid in auction
  socket.on("place-bid", ({ roomName, uid, bidAmount }) => {
    const room = rooms[roomName];
    if (!room) return;

    const auction = activeAuctions[roomName];
    if (!auction || !auction.active) {
      socket.emit("error", "No active auction");
      return;
    }

    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;

    // Validate bid
    if (bidAmount <= auction.currentBid) {
      socket.emit("error", `Bid must be higher than current bid ($${auction.currentBid})`);
      return;
    }

    if (player.money < bidAmount) {
      socket.emit("error", "Not enough money for this bid");
      return;
    }

    // Update auction
    auction.currentBid = bidAmount;
    auction.highestBidder = uid;
    auction.bids.push({ uid, name: player.name, amount: bidAmount });

    console.log(`💰 ${player.name} placed bid of $${bidAmount} in ${roomName}`);

    // Broadcast bid to all players
    io.to(roomName).emit("bid-placed", {
      uid,
      bidAmount,
      propertyIndex: auction.propertyIndex,
      message: `${player.name} bid $${bidAmount}`,
    });
  });

  // Internal function to end auction (used by both timeout and socket event)
  const endAuctionInternal = (roomName: string, room: any) => {
    const auction = activeAuctions[roomName];
    if (!auction || !auction.active) return;

    auction.active = false;

    if (auction.highestBidder) {
      const winner = room.players.find((p: any) => p.uid === auction.highestBidder);
      if (winner) {
        winner.money -= auction.currentBid;
        winner.inventory.properties.push(auction.propertyIndex);

        console.log(`🏆 Auction ended in ${roomName}. ${winner.name} won property ${auction.propertyIndex} for $${auction.currentBid}`);

        io.to(roomName).emit("auction-ended", {
          propertyIndex: auction.propertyIndex,
          winnerUid: winner.uid,
          finalPrice: auction.currentBid,
          message: `🏆 ${winner.name} won the auction for $${auction.currentBid}!`,
        });

        io.to(roomName).emit("property-bought", {
          uid: winner.uid,
          propertyIndex: auction.propertyIndex,
          price: auction.currentBid,
        });
      }
    } else {
      io.to(roomName).emit("auction-ended", {
        propertyIndex: auction.propertyIndex,
        winnerUid: null,
        finalPrice: 0,
        message: "🔨 Auction ended with no bids",
      });
    }

    io.to(roomName).emit("update-rooms", rooms);
  };

  // End auction manually or by timeout
  socket.on("end-auction", ({ roomName }) => {
    const room = rooms[roomName];
    if (!room) return;
    endAuctionInternal(roomName, room);
  });

  // ================= Sell Property to Bank =================
  socket.on("sell-property-to-bank", ({ roomName, uid, propertyIndex }) => {
    const room = rooms[roomName];
    if (!room) return;

    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;

    // Check if player owns the property
    const propertyIndexInInventory = player.inventory.properties.indexOf(propertyIndex);
    if (propertyIndexInInventory === -1) {
      socket.emit("error", "You don't own this property");
      return;
    }

    // Check if any buildings exist (must sell houses/hotel first)
    if ((propertyBuildings[roomName]?.[propertyIndex] || 0) > 0) {
      socket.emit("error", "Sell all buildings first before selling property");
      return;
    }

    // Calculate sell price using centralized originalPrice from propertyRentData
    const propertyInfo = propertyRentData[propertyIndex];
    const originalPrice = propertyInfo?.originalPrice || 0;
    const sellPrice = Math.floor(originalPrice / 2);

    // Remove property from inventory
    player.inventory.properties.splice(propertyIndexInInventory, 1);

    // Add money to player
    player.money += sellPrice;

    // Remove hotel data if exists
    if (propertyBuildings[roomName]?.[propertyIndex]) {
      delete propertyBuildings[roomName][propertyIndex];
    }

    console.log(`💰 Player ${player.name} sold property ${propertyIndex} (${propertyInfo ? 'priced at $' + originalPrice : 'unknown price'}) to bank for $${sellPrice}`);

    // Broadcast to all players
    io.to(roomName).emit("property-sold-to-bank", {
      uid,
      propertyIndex,
      sellPrice,
      playerName: player.name,
    });

    io.to(roomName).emit("update-rooms", rooms);
  });

  // ================= Handle Jail Card Decision =================
  socket.on("jail-card-decision", ({ roomName, uid, useCard }) => {
    const room = rooms[roomName];
    if (!room) return;

    const player = room.players.find((p) => p.uid === uid);
    if (!player || !player.pendingJailDecision) return;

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

    io.to(roomName).emit("update-rooms", rooms);
  });

// ================= Set Player Color =================
  socket.on("set-player-color", ({ roomName, uid, color }) => {
    const room = rooms[roomName];
    if (!room) return;

    const player = room.players.find((p) => p.uid === uid);
    if (!player) return;

    // Store color on server
    player.color = color;
    console.log(`🎨 Player ${player.name} color set to ${color}`);

    // Broadcast to ALL players in the room (including sender)
    io.to(roomName).emit("player-color-updated", { uid, color });

    // Also update room state
    io.to(roomName).emit("update-rooms", rooms);
  });

  // ================= Chat Messages =================
  socket.on("send-chat-message", ({ roomName, uid, name, message }) => {
    const room = rooms[roomName];
    if (!room) return;

    // Broadcast message to all players in the room
    const chatMessage = {
      uid,
      name,
      message,
      timestamp: Date.now(),
    };

    console.log(`💬 Chat in ${roomName}: ${name} says "${message}"`);
    
    // Emit to all clients in the room (including sender)
    io.to(roomName).emit("chat-message", chatMessage);
  });

   

  // ================= Trade Between Players =================
  socket.on("send-trade-offer", ({ roomName, fromUid, toUid, offer, request }) => {
    const room = rooms[roomName];
    if (!room) return;

    const fromPlayer = room.players.find((p) => p.uid === fromUid);
    const toPlayer = room.players.find((p) => p.uid === toUid);
    if (!fromPlayer || !toPlayer) return;

    console.log(`🤝 Trade offer from ${fromPlayer.name} to ${toPlayer.name}`);

    // Send trade offer to target player
    io.to(roomName).emit("trade-offer-received", {
      tradeId: Date.now().toString(),
      fromUid,
      fromName: fromPlayer.name,
      toUid,
      toName: toPlayer.name,
      offer,
      request,
    });
  });

  socket.on("accept-trade", ({ roomName, tradeId, fromUid, toUid, offer, request }) => {
    const room = rooms[roomName];
    if (!room) return;

    const fromPlayer = room.players.find((p) => p.uid === fromUid);
    const toPlayer = room.players.find((p) => p.uid === toUid);
    if (!fromPlayer || !toPlayer) return;

    // Validate trade - check ownership and funds
    const fromOwnsProperties = offer.properties.every((prop: number) => 
      fromPlayer.inventory.properties.includes(prop)
    );
    const toOwnsProperties = request.properties.every((prop: number) => 
      toPlayer.inventory.properties.includes(prop)
    );
    const fromHasMoney = fromPlayer.money >= offer.money;
    const toHasMoney = toPlayer.money >= request.money;

    if (!fromOwnsProperties || !toOwnsProperties || !fromHasMoney || !toHasMoney) {
      io.to(roomName).emit("trade-failed", { tradeId, message: "Trade validation failed" });
      return;
    }

    // Execute trade - transfer properties
    // From -> To
    offer.properties.forEach((prop: number) => {
      const idx = fromPlayer.inventory.properties.indexOf(prop);
      if (idx > -1) fromPlayer.inventory.properties.splice(idx, 1);
      toPlayer.inventory.properties.push(prop);
    });

    // To -> From
    request.properties.forEach((prop: number) => {
      const idx = toPlayer.inventory.properties.indexOf(prop);
      if (idx > -1) toPlayer.inventory.properties.splice(idx, 1);
      fromPlayer.inventory.properties.push(prop);
    });

    // Transfer money
    fromPlayer.money -= offer.money;
    fromPlayer.money += request.money;
    toPlayer.money -= request.money;
    toPlayer.money += offer.money;
    console.log(`✅ Trade completed: ${fromPlayer.name} ↔ ${toPlayer.name}`);

    io.to(roomName).emit("trade-completed", {
      tradeId,
      fromUid,
      fromName: fromPlayer.name,
      toUid,
      toName: toPlayer.name,
      offer,
      request,
    });

    io.to(roomName).emit("update-rooms", rooms);
  });

  socket.on("decline-trade", ({ roomName, tradeId }) => {
    io.to(roomName).emit("trade-declined", { tradeId });
  });

  // ================= Update Player Cosmetics =================
  socket.on("update-cosmetics", async ({ roomName, uid, equippedItems }) => {
    const room = rooms[roomName];
    if (!room) return;

    const player = room.players.find((p) => p.uid === uid);
    if (player) {
      if (equippedItems) {
        // 1. Update immediately with data from client for instant sync
        player.equippedItems = equippedItems;
        console.log(`✨ Player ${player.name} updated their cosmetics INSTANTLY mid-game!`);
      } else {
        // 2. Fallback to background fetch if client didn't provide data
        const economyAndCosmetics = await fetchPlayerEconomy(uid); 
        player.equippedItems = {
          dice_skin: economyAndCosmetics.dice_skin,
          board_theme: economyAndCosmetics.board_theme,
          avatar: economyAndCosmetics.avatar,
        };
        console.log(`✨ Player ${player.name} updated their cosmetics via background fetch mid-game!`);
      }
      
      io.to(roomName).emit("update-rooms", rooms);
    }
  });

  registerTradeHandlers(socket);

  // ================= VOICE FEATURES =================

// Voice channel join
socket.on("voice-join", ({ roomName, uid, name }: { roomName: string; uid: string; name: string }) => {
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
socket.on("voice-signal", ({
  roomName,
  targetUid,
  signal
}: {
  roomName: string;
  targetUid: string;
  signal: { type: "offer" | "answer" | "ice-candidate"; data: any; fromUid: string };
}) => {
  const room = rooms[roomName];
  if (!room) return;
  
  const targetPlayer = room.players.find((p) => p.uid === targetUid);
  if (!targetPlayer) return;
  
  io.to(targetPlayer.socketId).emit("voice-signal", {
    fromUid: signal.fromUid,
    type: signal.type,
    data: signal.data
  });
});

// Voice leave
socket.on("voice-leave", ({ roomName, uid, name }: { roomName: string; uid: string; name: string }) => {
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
socket.on("voice-mute", ({ roomName, uid, muted }: { roomName: string; uid: string; muted: boolean }) => {
  socket.to(`voice-${roomName}`).emit("voice-mute", { uid, muted });
});

// Voice message handling
socket.on("voice-message-start", ({ roomName, messageId, uid, name, duration }: any) => {
  voiceMessageChunks[messageId] = { chunks: [], timestamp: Date.now() };
  socket.to(roomName).emit("voice-message-recording", { uid, name });
});

socket.on("voice-message-chunk", ({ messageId, chunk, isLast }: any) => {
  if (!voiceMessageChunks[messageId]) return;
  voiceMessageChunks[messageId].chunks.push(Buffer.from(chunk));
  
  if (isLast) {
    const fullBuffer = Buffer.concat(voiceMessageChunks[messageId].chunks);
    delete voiceMessageChunks[messageId];
    
    // Find room
    const roomName = Object.keys(rooms).find((r) =>
      rooms[r].players.some((p) => p.socketId === socket.id)
    );
    
    if (roomName) {
      io.to(roomName).emit("voice-message", {
        messageId,
        senderUid: rooms[roomName].players.find((p) => p.socketId === socket.id)?.uid,
        audioData: fullBuffer.toString("base64"),
        timestamp: Date.now()
      });
    }
  }
});

  // ================= ADMIN GAME MASTER CONSOLE =================
  const ADMIN_KEY = process.env.ADMIN_KEY || "myanmarpoly-admin-2026";

  socket.on("admin-set-money", ({ adminKey, roomName, uid, money }) => {
    if (adminKey !== ADMIN_KEY) { socket.emit("admin-error", "Invalid admin key"); return; }
    const room = rooms[roomName];
    if (!room) { socket.emit("admin-error", `Room "${roomName}" not found`); return; }
    const player = room.players.find(p => p.uid === uid);
    if (!player) { socket.emit("admin-error", `Player "${uid}" not found`); return; }
    const oldMoney = player.money;
    player.money = money;
    console.log(`🔧 [ADMIN] Set ${player.name}'s money: Ks ${oldMoney} → Ks ${money}`);
    io.to(roomName).emit("update-rooms", rooms);
    socket.emit("admin-success", `Set ${player.name}'s money to Ks ${money}`);
  });

  socket.on("admin-set-position", ({ adminKey, roomName, uid, position }) => {
    if (adminKey !== ADMIN_KEY) { socket.emit("admin-error", "Invalid admin key"); return; }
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
    io.to(roomName).emit("update-rooms", rooms);
    socket.emit("admin-success", `Moved ${player.name} to position ${position}`);
  });

  socket.on("admin-give-properties", ({ adminKey, roomName, uid, properties }) => {
    if (adminKey !== ADMIN_KEY) { socket.emit("admin-error", "Invalid admin key"); return; }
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
    io.to(roomName).emit("update-rooms", rooms);
    socket.emit("admin-success", `Gave ${player.name} ${newProps.length} properties`);
  });

  socket.on("admin-set-buildings", ({ adminKey, roomName, propertyIndex, level }) => {
    if (adminKey !== ADMIN_KEY) { socket.emit("admin-error", "Invalid admin key"); return; }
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
    io.to(roomName).emit("update-rooms", rooms);
    socket.emit("admin-success", `Set property ${propertyIndex} to ${levelText}`);
  });

  socket.on("admin-get-state", ({ adminKey, roomName }) => {
    if (adminKey !== ADMIN_KEY) { socket.emit("admin-error", "Invalid admin key"); return; }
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
  socket.on("friend-register", ({ userId, friendIds }) => {
    if (!userId) return;
    const safeFriendIds = Array.isArray(friendIds) ? friendIds : [];
    onlineUsers.set(userId, { socketId: socket.id, friendIds: safeFriendIds });
    console.log(`👤 User ${userId} registered online (socket: ${socket.id}, friends: ${safeFriendIds.length})`);

    // Notify this user's friends that they came online
    for (const fid of safeFriendIds) {
      const friendData = onlineUsers.get(fid);
      if (friendData) {
        io.to(friendData.socketId).emit("friend-status-changed", { userId, online: true });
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
  socket.on("friend-update-list", ({ userId, friendIds }) => {
    if (!userId) return;
    const existing = onlineUsers.get(userId);
    if (existing) {
      existing.friendIds = Array.isArray(friendIds) ? friendIds : [];
    }
  });

  // Get online status of specific user IDs (kept as fallback)
  socket.on("friend-get-online", ({ userIds }, callback) => {
    if (!Array.isArray(userIds)) return;
    const statuses: Record<string, boolean> = {};
    for (const uid of userIds) {
      statuses[uid] = onlineUsers.has(uid);
    }
    if (typeof callback === 'function') callback(statuses);
  });

  // Relay a chat message to a friend in real-time + push unread delta
  socket.on("friend-send-message", ({ toUserId, message, fromUserId }) => {
    if (!toUserId || !message) return;
    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      io.to(targetData.socketId).emit("friend-new-message", message);
      // Push unread count increment (so client doesn't need to fetch)
      io.to(targetData.socketId).emit("friend-unread-update", { fromUserId, delta: 1 });
    }
  });

  // Notify friend of a new friend request
  socket.on("friend-send-request", ({ toUserId, fromUsername }) => {
    if (!toUserId) return;
    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      io.to(targetData.socketId).emit("friend-request-received", { fromUsername });
    }
  });

  // Notify friend that request was accepted
  socket.on("friend-accept-notify", ({ toUserId, fromUsername }) => {
    if (!toUserId) return;
    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      io.to(targetData.socketId).emit("friend-request-accepted", { fromUsername });
    }
  });

  // Notify friend of a gift received
  socket.on("friend-send-gift-notify", ({ toUserId, fromUsername, giftType, giftAmount }) => {
    if (!toUserId) return;
    const targetData = onlineUsers.get(toUserId);
    if (targetData) {
      io.to(targetData.socketId).emit("friend-gift-received", { fromUsername, giftType, giftAmount });
    }
  });

  // Admin push notification to online user(s)
  socket.on("admin-push-notification", ({ targetUserId, notification }) => {
    if (!notification) return;
    if (targetUserId) {
      // Send to specific user
      const targetData = onlineUsers.get(targetUserId);
      if (targetData) {
        io.to(targetData.socketId).emit("new-notification", notification);
      }
    } else {
      // Broadcast to all online users
      for (const [, userData] of onlineUsers.entries()) {
        io.to(userData.socketId).emit("new-notification", notification);
      }
    }
  });

  // Handle disconnect
  socket.on("disconnect", () => {
    // Remove from online users + notify friends they went offline
    for (const [userId, userData] of onlineUsers.entries()) {
      if (userData.socketId === socket.id) {
        // Notify this user's friends
        for (const fid of userData.friendIds) {
          const friendData = onlineUsers.get(fid);
          if (friendData) {
            io.to(friendData.socketId).emit("friend-status-changed", { userId, online: false });
          }
        }
        onlineUsers.delete(userId);
        console.log(`👤 User ${userId} went offline`);
        break;
      }
    }
    
    console.log("❌ Client disconnected", socket.id);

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
            delete rooms[roomName];
            console.log(`🗑️ Room "${roomName}" deleted - no players left`);
          }
        } else {
          // 2. In-game: Mark player as disconnected instead of removing them
          disconnectedPlayer.disconnected = true;
          disconnectedPlayer.disconnectedAt = Date.now(); // Set timestamp for grace period
          disconnectedPlayer.socketId = ""; // Clear socketId
          
          // If it was their turn, pass to next player
          if (disconnectedPlayer.isActive && rooms[roomName].status === "in-game") {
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
  if (!room) return;
  
  // Wait for bot's own animation to complete
  const maxWaitTime = 10000; // Max 10 seconds wait
  const startTime = Date.now();
  
  while (animatingPlayers[roomName]?.has(botUid) && (Date.now() - startTime) < maxWaitTime) {
    await new Promise(res => setTimeout(res, 200));
    // Refresh room reference in case it changed
    room = rooms[roomName];
    if (!room) return;
  }
  
  // Clear animating flag (in case timeout reached or client never sent complete)
  animatingPlayers[roomName]?.delete(botUid);
  
  // Give a small buffer after animation completes
  await new Promise(res => setTimeout(res, 500));
  
  // Get fresh room reference again
  room = rooms[roomName];
  if (!room) return;
  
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
  
  // Set a cooldown for the next player to prevent immediate re-triggering
  turnCooldowns[roomName] = Date.now() + 3000; // 3 second cooldown
  
  io.to(roomName).emit("next-turn", {
    nextPlayerUid: room.players[nextIndex].uid,
    nextPlayerIndex: nextIndex,
    lastTurnTimestamp: room.lastTurnTimestamp,
    turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
    serverTime: Date.now(),
  });
  
  io.to(roomName).emit("update-rooms", rooms);
  
  // Debug: Verify rooms data after emit
  const verifyBot = rooms[roomName]?.players.find(p => p.uid === botUid);
  console.log(`🔄 passBotTurn: Bot ${verifyBot?.name} position in rooms after emit: ${verifyBot?.position}`);
};

const playBotTurn = async (roomName: string, botUid: string) => {
  // Check cooldown at the very start
  const cooldownEnd = turnCooldowns[roomName] || 0;
  if (Date.now() < cooldownEnd) {
    console.log(`⏳ playBotTurn: Bot ${botUid} blocked by cooldown, waiting...`);
    return;
  }
  
  let room = rooms[roomName];
  if (!room || room.status !== "in-game") return;
  
  let player = room.players.find(p => p.uid === botUid);
  if (!player || player.surrendered || player.bankrupt || !player.isActive) return;

  // Let bot think
  await new Promise(res => setTimeout(res, 1500));
  
  // Verify room/player states again after awaiting
  if (!rooms[roomName] || rooms[roomName].status !== "in-game") return;
  const recheckedPlayer = rooms[roomName].players.find(p => p.uid === botUid);
  if (!recheckedPlayer || !recheckedPlayer.isActive) return;

  // Let bot think
  await new Promise(res => setTimeout(res, 1500));
  
  if (!rooms[roomName] || rooms[roomName].status !== "in-game") return;
  
  // CRITICAL: Re-fetch player reference to ensure it's not stale
  // (passBotTurn may have recreated player objects via .map())
  const freshPlayer = rooms[roomName].players.find(p => p.uid === botUid);
  if (!freshPlayer) return;
  player = freshPlayer;
  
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
    isDrawingCard = true;
    player.inCardDraw = true;
    // Keep bot in processing state during card draw
    const botKey = `${roomName}_${botUid}`;
    processingBots.add(botKey);
    // Set cooldown now to prevent interval from triggering again before turn passes
    turnCooldowns[roomName] = Date.now() + 5000;
    io.to(roomName).emit("before-draw", { type: "chance", uid: botUid });
    setTimeout(() => {
       if (!rooms[roomName]) return;
       const cardId = drawCard(chanceDeck);
       io.to(roomName).emit("draw-card", { type: "chance", uid: botUid, cardId });
       setTimeout(() => {
          if (!rooms[roomName]) return;
          // Notify client that animation is starting BEFORE applying effect
          io.to(roomName).emit("animation-start", { roomName, uid: botUid });
          applyCardEffect(roomName, botUid, "chance", cardId);
          const updatedPlayer = rooms[roomName].players.find(p => p.uid === botUid);
          if (updatedPlayer && !updatedPlayer.inCardDraw) {
            passBotTurn(roomName, botUid);
            // Remove from processingBots after turn is passed
            processingBots.delete(botKey);
          }
       }, 2000);
    }, 1500);
  } else if (communityPositions.includes(player.position)) {
    isDrawingCard = true;
    player.inCardDraw = true;
    // Keep bot in processing state during card draw
    const botKey = `${roomName}_${botUid}`;
    processingBots.add(botKey);
    // Set cooldown now to prevent interval from triggering again before turn passes
    turnCooldowns[roomName] = Date.now() + 6000;
    io.to(roomName).emit("before-draw", { type: "community", uid: botUid });
    setTimeout(() => {
       if (!rooms[roomName]) return;
       const cardId = drawCard(communityDeck);
       io.to(roomName).emit("draw-card", { type: "community", uid: botUid, cardId });
       setTimeout(() => {
          if (!rooms[roomName]) return;
          // Notify client that animation is starting BEFORE applying effect
          io.to(roomName).emit("animation-start", { roomName, uid: botUid });
          applyCardEffect(roomName, botUid, "community", cardId);
          const updatedPlayer = rooms[roomName].players.find(p => p.uid === botUid);
          if (updatedPlayer && !updatedPlayer.inCardDraw) {
            passBotTurn(roomName, botUid);
            // Remove from processingBots after turn is passed
            processingBots.delete(botKey);
          }
       }, 2000);
    }, 1500);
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

setInterval(() => {
  for (const roomName in rooms) {
    const room = rooms[roomName];
    if (room.status === "in-game") {
      const activePlayer = room.players.find(p => p.isActive);
      
      // 1. Handle Grace Period for ALL Disconnected Players (regardless of whose turn it is)
      const GRACE_PERIOD_MS = 60000; // 60 seconds
      room.players.forEach(p => {
        if (p.disconnected && p.disconnectedAt && !p.surrendered && !p.bankrupt) {
          const timeSinceDisconnect = Date.now() - p.disconnectedAt;
          if (timeSinceDisconnect > GRACE_PERIOD_MS) {
            console.log(`⏰ Grace period expired for ${p.name} in ${roomName}. Auto-surrendering.`);
            p.surrendered = true;
            p.bankrupt = true;
            p.money = 0;
            if (p.isActive) p.isActive = false;
            
            returnAssetsToBank(roomName, p);
            
            io.to(roomName).emit("player-surrendered", {
                uid: p.uid,
                name: p.name,
                message: `${p.name} was auto-surrendered after failing to reconnect within 60 seconds.`,
            });
            
            const winCheck = checkWinCondition(roomName);
            if (winCheck.hasWinner && winCheck.winner) {
                endGame(roomName, winCheck.winner, "last-standing");
            }
          }
        }
      });

      // 2. Turn Timeout/Auto-pass Logic
      if (activePlayer && !activePlayer.isBot && !activePlayer.bankrupt && !activePlayer.surrendered) {
        const turnDuration = Date.now() - (room.lastTurnTimestamp || Date.now());
        
        // If player is disconnected, wait a shorter time (10s) before passing turn
        const timeoutLimit = activePlayer.disconnected ? 10000 : 30000; 

        if (turnDuration > timeoutLimit) {
            console.log(`⏱️ Turn timeout for ${activePlayer.name} ${activePlayer.disconnected ? '(disconnected)' : ''} in ${roomName}`);
            
            // Increment missed turns only if NOT disconnected (disconnected handled by grace period)
            if (!activePlayer.disconnected) {
              activePlayer.missedTurns = (activePlayer.missedTurns || 0) + 1;
              
              if (activePlayer.missedTurns >= 2) {
                console.log(`💀 Player ${activePlayer.name} missed 2 turns. Auto-eliminating.`);
                activePlayer.bankrupt = true;
                activePlayer.surrendered = true;
                activePlayer.money = 0;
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
            
            // Pass turn to next player
            const currentIndex = room.players.findIndex(p => p.uid === activePlayer.uid);
            let nextIndex = (currentIndex + 1) % room.players.length;
            let loops = 0;
            while ((room.players[nextIndex]?.surrendered || room.players[nextIndex]?.bankrupt || room.players[nextIndex]?.disconnected) && loops < room.players.length) {
                nextIndex = (nextIndex + 1) % room.players.length;
                loops++;
            }
            
            room.players = room.players.map((p, i) => ({
                ...p,
                isActive: i === nextIndex
            }));
            
            room.lastTurnTimestamp = Date.now();
            io.to(roomName).emit("next-turn", {
                nextPlayerUid: room.players[nextIndex].uid,
                nextPlayerIndex: nextIndex,
                lastTurnTimestamp: room.lastTurnTimestamp,
                turnDuration: room.players[nextIndex].disconnected ? 10 : 30,
                serverTime: Date.now(),
            });
            io.to(roomName).emit("update-rooms", rooms);
        }
      }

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
            processingBots.delete(botKey);
          });
        }
      }
    }
  }
}, 1000);

server.listen(PORT, () => {
  console.log(`✅ Socket.IO server running on port ${PORT}`);
  console.log(`📊 Health check: http://localhost:${PORT}/health`);
  console.log(`🌍 Environment: ${NODE_ENV}`);
  console.log(`🌐 CORS origins: ${JSON.stringify(corsOrigins)}`);
});
