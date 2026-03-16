# 🎲 Myanmar Monopoly - Socket Server Documentation (မြန်မာဘာသာ)

> **Version:** 1.0.0  
> **Runtime:** Node.js (>= 18.0.0)  
> **Framework:** Express + Socket.IO  
> **Language:** TypeScript (ES Module)  
> **Deployment:** Google Cloud e2-micro / Render.com

---

## 📑 မာတိကာ

1. [Project အကြောင်း](#1-project-အကြောင်း)
2. [Technology Stack](#2-technology-stack)
3. [ဖိုင်တွဲဖွဲ့စည်းပုံ (Folder Structure)](#3-ဖိုင်တွဲဖွဲ့စည်းပုံ)
4. [Environment Variables](#4-environment-variables)
5. [Installation & Setup](#5-installation--setup)
6. [Server Architecture](#6-server-architecture)
7. [Types (Data Models)](#7-types-data-models)
8. [Services Layer](#8-services-layer)
9. [Socket Events (Client ↔ Server)](#9-socket-events)
10. [HTTP API Endpoints](#10-http-api-endpoints)
11. [Game Logic](#11-game-logic)
12. [Server Capacity & Monitoring](#12-server-capacity--monitoring)
13. [Deployment](#13-deployment)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. Project အကြောင်း

ဤ server သည် Myanmar Monopoly online multiplayer game ၏ real-time backend ဖြစ်သည်။ Socket.IO ကိုအသုံးပြု၍ players များအကြား real-time communication ကိုလုပ်ဆောင်ပေးသည်။

**အဓိက တာဝန်များ:**
- Room management (ဖန်တီးခြင်း၊ ပါဝင်ခြင်း၊ ထွက်ခြင်း)
- Game state management (လှည့်ကြ၊ အန်စာတုံး၊ ရွှေ့ခြင်း)
- Real-time player communication
- Game rules enforcement
- Player statistics tracking
- Coin/economy system management
- Voice chat relay
- Friends system (online status tracking)
- Bot AI players
- Server capacity monitoring

---

## 2. Technology Stack

| Technology | အသုံးပြုပုံ |
|---|---|
| **Node.js** | Server runtime |
| **TypeScript** | Type-safe development |
| **Express** | HTTP API endpoints |
| **Socket.IO** | Real-time WebSocket communication |
| **PostgreSQL (Neon)** | Database (via `pg` pool + Client API proxy) |
| **cors** | Cross-Origin Resource Sharing |
| **dotenv** | Environment variable management |

### Dependencies (package.json)

```json
{
  "dependencies": {
    "cors": "^2.8.5",
    "dotenv": "^16.6.1",
    "express": "^4.18.3",
    "pg": "^8.19.0",
    "socket.io": "^4.7.5"
  }
}
```

---

## 3. ဖိုင်တွဲဖွဲ့စည်းပုံ

```
monopoly-server/
├── server.ts                    # Main server file (Socket events + HTTP endpoints)
├── package.json                 # Dependencies & scripts
├── tsconfig.json                # TypeScript configuration
├── render.yaml                  # Render.com deployment config
├── .env.example                 # Environment variables template
├── src/
│   ├── types/
│   │   └── index.ts             # Player, Room, CardOffer types
│   ├── services/
│   │   ├── dbService.ts         # Database operations (stats, coins, economy)
│   │   ├── gameLogic.ts         # Game logic (rent, win condition, endGame)
│   │   ├── gameState.ts         # In-memory state (rooms, timers, auctions)
│   │   ├── socketService.ts     # Socket.IO instance management
│   │   └── assetService.ts      # Player asset management
│   ├── controllers/
│   │   └── tradeController.ts   # Player-to-player trading logic
│   ├── handlers/
│   │   ├── propertyHandlers.ts  # Property buy/sell/build handlers
│   │   └── roomHandlers.ts      # Room lifecycle handlers
│   ├── utils/
│   │   └── constants.ts         # Property data, rent tables, color groups
│   └── state/
│       └── gameState.ts         # Shared game state exports
└── dist/                        # Compiled JavaScript output
```

---

## 4. Environment Variables

`.env.example` ကိုကူးယူ၍ `.env.local` ဖန်တီးပါ။

| Variable | ရှင်းလင်းချက် | Default |
|---|---|---|
| `NODE_ENV` | Environment mode | `development` |
| `PORT` | Server port | `4000` |
| `DATABASE_URL` | Neon PostgreSQL connection string | (required) |
| `CLIENT_API_URL` | Client Next.js app URL | `http://localhost:3000` |
| `SERVER_API_KEY` | Server-to-client API authentication key | (required) |
| `MAX_CONNECTIONS` | WebSocket max connections limit | `500` |
| `CORS_ORIGINS` | Allowed CORS origins (comma-separated) | — |

**Environment Loading Priority:**
1. `{cwd}/.env`
2. `{cwd}/.env.local`
3. `{cwd}/../monopoloy-project/.env.local`
4. `{__dirname}/../../.env`

---

## 5. Installation & Setup

```bash
# 1. Dependencies install လုပ်ပါ
npm install

# 2. Environment variables setup
cp .env.example .env.local
# .env.local ထဲတွင် DATABASE_URL, CLIENT_API_URL, SERVER_API_KEY ထည့်ပါ

# 3. Build (TypeScript → JavaScript)
npm run build

# 4. Server စတင်ပါ
npm start

# Development mode (build + start)
npm run dev
```

**Scripts:**
| Script | အသုံးပြုပုံ |
|---|---|
| `npm run build` | TypeScript compile → `dist/` folder |
| `npm start` | Production server start (`dist/server.js`) |
| `npm run dev` | Build + start (development) |
| `npm run postinstall` | Auto-build after `npm install` |

---

## 6. Server Architecture

### 6.1 Server တည်ဆောက်ပုံ

```
┌──────────────────────────────────────────────┐
│              HTTP Server (createServer)       │
│  ┌────────────────┐  ┌────────────────────┐  │
│  │  Express App   │  │  Raw HTTP Handlers │  │
│  │  /api/rankings │  │  /health           │  │
│  │  /api/player/* │  │  /api/server/stats │  │
│  └────────────────┘  └────────────────────┘  │
├──────────────────────────────────────────────┤
│              Socket.IO Server                │
│  ┌──────────────────────────────────────┐    │
│  │  connection → Event Handlers         │    │
│  │  ├── Room Events (create/join/leave) │    │
│  │  ├── Game Events (roll/buy/trade)    │    │
│  │  ├── Friends Events                  │    │
│  │  ├── Voice Events                    │    │
│  │  └── Capacity Events                 │    │
│  └──────────────────────────────────────┘    │
├──────────────────────────────────────────────┤
│           In-Memory State                    │
│  rooms{} gameTimers{} propertyBuildings{}    │
│  activeAuctions{} onlineUsers Map            │
└──────────────────────────────────────────────┘
```

### 6.2 CORS Configuration

Production တွင် allowed origins များသာ ခွင့်ပြုသည်:
- `https://myanmarpoly.online`
- `https://www.myanmarpoly.online`
- `https://khaingkyawmin.com`
- `https://www.khaingkyawmin.com`
- `https://socket.khaingkyawmin.com`
- Vercel preview URLs

Development mode တွင် origin အားလုံးကို ခွင့်ပြုသည်။

### 6.3 Socket.IO Configuration

```typescript
{
  transports: ["websocket", "polling"],
  pingTimeout: 30000,      // 30 sec - closed browser detection
  pingInterval: 10000,     // 10 sec - keep-alive
  connectTimeout: 30000,   // 30 sec - connection timeout
  maxHttpBufferSize: 1e6,  // 1MB max buffer
  allowUpgrades: true,     // polling → websocket upgrade
  perMessageDeflate: false // Compression disabled
}
```

---

## 7. Types (Data Models)

### 7.1 Player Type

```typescript
type Player = {
  uid: string;                    // User ID (database UUID)
  name: string;                   // Display name
  identifier: string;             // Unique identifier
  socketId: string;               // Current socket connection ID
  money: number;                  // In-game cash balance
  position: number;               // Board position (0-39)
  inCardDraw: boolean;            // Currently drawing a card?
  isActive: boolean;              // Is it this player's turn?
  color?: string;                 // Player color token
  isBot?: boolean;                // Is this an AI bot?
  botDifficulty?: "easy" | "medium" | "hard";
  pendingJailDecision?: boolean;  // Waiting for jail decision
  surrendered?: boolean;          // Player surrendered (watching)
  bankrupt?: boolean;             // Player is bankrupt
  disconnected?: boolean;         // Temporarily disconnected
  disconnectedAt?: number;        // Disconnect timestamp
  wins?: number;                  // Total career wins
  equippedItems?: {               // Cosmetic items
    dice_skin: string;
    board_theme: string;
    avatar: string;
    effect?: string;
  };
  inventory: {                    // In-game inventory
    chanceCards: number[];
    communityChestCards: number[];
    properties: number[];         // Property indices owned
  };
  missedTurns?: number;           // Consecutive missed turns count
};
```

### 7.2 Room Type

```typescript
type Room = {
  name: string;                   // Room name
  creatorUid?: string;            // Room creator's UID
  gameRules?: {
    timer: number | 'unlimited';  // Game time limit (minutes)
    startingMoney: number;        // Starting cash (default: 1500)
    coinsCost: number;            // Entry fee in coins
    winPrizeMultiplier: number;   // Prize multiplier
    ranked?: boolean;             // Ranking record update ဟုတ်/မဟုတ်
  };
  players: Player[];              // Players in room
  maxPlayers: number;             // Max player count (2-6)
  status: "waiting" | "in-game" | "finished";
  gameStartTime?: number;         // Game start timestamp
  winner?: string;                // Winner UID
  pendingCardOffers?: Record<string, CardOffer>;
  statsUpdated?: boolean;         // Prevent duplicate stats
  minDurationMet?: boolean;       // 1-min minimum met?
  originalPlayerCount?: number;   // Initial player count
  lastTurnTimestamp?: number;     // Last turn activity time
};
```

### 7.3 CardOffer Type

```typescript
type CardOffer = {
  offerId: string;
  fromUid: string;
  toUid: string;
  cardType: 'chance' | 'community';
  price: number;
};
```

---

## 8. Services Layer

### 8.1 dbService.ts — Database Operations

Client Next.js app ၏ API ကို proxy call လုပ်၍ database operations လုပ်ဆောင်သည်။ Direct DB access အတွက် `pg` Pool ကိုလည်းအသုံးပြုသည်။

| Function | ရှင်းလင်းချက် |
|---|---|
| `updatePlayerStats(winner, players, gameId)` | Game ပြီးလျှင် player stats update (wins, total_games) |
| `fetchPlayerWins(uid)` | Player ၏ total wins ကိုရယူခြင်း |
| `fetchPlayerEconomy(uid)` | Player ၏ coins, gems, cosmetics ကိုရယူခြင်း |
| `getPlayerCoins(uid)` | Player ၏ coin balance ကိုရယူခြင်း |
| `deductCoins(uid, amount)` | Player မှ coins နှုတ်ယူခြင်း (DB direct) |
| `rewardPlayers(winnerUid, players, coinsCost, originalPlayerCount)` | Winner အား coins ဆုချခြင်း |

**Coin Reward Formula:**
```
winnerReward = originalPlayerCount × coinsCost
```
ဥပမာ: player 4 ယောက်၊ entry fee 50 coins → winner ရ 200 coins

### 8.2 gameLogic.ts — Game Logic

| Function | ရှင်းလင်းချက် |
|---|---|
| `findPropertyOwner(room, propertyIndex)` | Property ပိုင်ရှင်ကို ရှာခြင်း |
| `hasColorMonopoly(room, playerUid, color)` | Color group တစ်ခုလုံး ပိုင်ဆိုင်ခြင်း စစ်ဆေးခြင်း |
| `calculateRent(room, propertyIndex, roomName, diceRoll, buildingLevel)` | ငှားရမ်းခ တွက်ချက်ခြင်း |
| `checkWinCondition(roomName)` | Winner ရှိ/မရှိ စစ်ဆေးခြင်း (active player 1 ယောက်တည်းကျန်) |
| `endGame(roomName, winner, reason)` | Game ပြီးဆုံးခြင်း logic |
| `startGameTimer(roomName)` | Game timer များ စတင်ခြင်း |

**Rent Calculation Logic:**
1. Base rent → property data table မှရယူ
2. Monopoly (color group အပြည့်ပိုင်) → 2x rent (houses/hotels မရှိလျှင်)
3. Houses/Hotels → rent table မှ level အလိုက် rent
4. Railroad → 25 × 2^(ownedCount - 1)
5. Utility → (4 or 10) × diceRoll

**endGame Flow:**
```
endGame() called
  ├── Guard: already finished? → skip
  ├── Set status = "finished", winner, statsUpdated = true
  ├── Clear all timers
  ├── Broadcast "game-ended" to all players
  ├── Check minDurationMet (>= 1 minute)?
  │   ├── YES + Ranked → updatePlayerStats() + rewardPlayers()
  │   ├── YES + Unranked → rewardPlayers() only (skip ranking)
  │   └── NO → broadcast "game-ended-early" (no rewards)
  └── Schedule room cleanup (60 seconds)
```

### 8.3 gameState.ts — In-Memory State

```typescript
rooms: Record<string, Room>              // Active rooms
gameTimers: Record<string, NodeJS.Timeout> // Game timers
propertyBuildings: Record<string, Record<number, number>> // Building levels
activeAuctions: Record<string, AuctionData> // Active auctions
pendingPurchases: Record<string, Set<number>> // Pending property purchases
animatingPlayers: Record<string, Set<string>> // Players currently animating
turnCooldowns: Record<string, number>     // Turn cooldown timestamps
processingBots: Set<string>               // Bots currently processing
```

### 8.4 socketService.ts — Socket.IO Management

```typescript
initSocketService(io)    // Socket.IO instance သိမ်းဆည်းခြင်း
getIO()                  // Socket.IO instance ရယူခြင်း
broadcastToRoom(roomName, event, payload) // Room အတွင်း broadcast
emitToSocket(socketId, event, payload)    // Socket တစ်ခုသို့ emit
```

### 8.5 assetService.ts — Asset Management

Player surrender/bankrupt ဖြစ်လျှင် properties, cards အားလုံးကို bank သို့ ပြန်အပ်ခြင်း။

---

## 9. Socket Events

### 9.1 Room Events

| Event (Client → Server) | ရှင်းလင်းချက် | Data |
|---|---|---|
| `get-rooms` | Room list request | — |
| `create-room` | Room အသစ်ဖန်တီး | `{ roomName, maxPlayers, user }` |
| `join-room` | Room ထဲသို့ဝင်ခြင်း | `{ roomName, user }` |
| `leave-room` | Room မှ ထွက်ခြင်း | `{ roomName }` |
| `delete-room` | Room ဖျက်ခြင်း (creator only) | `{ roomName }` |
| `kick-player` | Player ကို ထုတ်ခြင်း | `{ roomName, targetUid }` |

| Event (Server → Client) | ရှင်းလင်းချက် |
|---|---|
| `update-rooms` | Room list update (all clients) |
| `room-created` | Room ဖန်တီးပြီး (creator only) |
| `room-joined` | Room ဝင်ပြီး (joiner only) |
| `player-joined` | Player အသစ်ဝင်လာ (room members) |
| `player-left` | Player ထွက်သွား (room members) |

### 9.2 Game Events

| Event (Client → Server) | ရှင်းလင်းချက် |
|---|---|
| `start-game` | Game စတင်ခြင်း (creator only) + `{ roomName, gameRules }` |
| `roll-dice` | အန်စာတုံးလှိမ့်ခြင်း |
| `end-turn` | Turn ပြီးဆုံးခြင်း |
| `buy-property` | Property ဝယ်ခြင်း |
| `build-house` | House/Hotel ဆောက်ခြင်း |
| `sell-house` | House/Hotel ရောင်းခြင်း |
| `mortgage-property` | Property mortgage လုပ်ခြင်း |
| `unmortgage-property` | Mortgage ပြန်ရွေးခြင်း |
| `surrender` | Surrender (give up) |
| `add-bot` | Bot player ထည့်ခြင်း |

| Event (Server → Client) | ရှင်းလင်းချက် |
|---|---|
| `game-started` | Game စတင်ပြီ |
| `dice-rolled` | အန်စာတုံးရလဒ် |
| `player-moved` | Player ရွှေ့ပြီး |
| `property-bought` | Property ဝယ်ပြီး |
| `rent-paid` | ငှားရမ်းခ ပေးပြီး |
| `house-built` | House ဆောက်ပြီး |
| `game-ended` | Game ပြီးဆုံးခြင်း (winner info, ranked status) |
| `game-ended-early` | Game စောစီးစွာ ပြီးဆုံးခြင်း |
| `coins-awarded` | Coins ဆုချပြီး |
| `turn-changed` | Turn ပြောင်းခြင်း |
| `go-to-jail` | ထောင်သို့သွား |
| `collect-money` | GO ဖြတ်၍ ငွေရ |
| `assets-returned-to-bank` | Player assets ပြန်အပ် |
| `kick-to-lobby` | Game ပြီး lobby သို့ ပြန် |

### 9.3 Card Events

| Event | ရှင်းလင်းချက် |
|---|---|
| `draw-chance` | Chance card ဖွင့် |
| `draw-community` | Community Chest card ဖွင့် |
| `card-offer` | Card ရောင်းရန် ကမ်းလှမ်း |
| `card-offer-response` | Card offer ကို accept/reject |

### 9.4 Trade Events

| Event | ရှင်းလင်းချက် |
|---|---|
| `trade-request` | Trade ကမ်းလှမ်းခြင်း |
| `trade-response` | Trade accept/reject |
| `trade-counter` | Counter offer |

### 9.5 Auction Events

| Event | ရှင်းလင်းချက် |
|---|---|
| `start-auction` | Auction စတင်ခြင်း |
| `place-bid` | Bid တင်ခြင်း |
| `auction-update` | Auction status update |
| `auction-ended` | Auction ပြီးဆုံးခြင်း |

### 9.6 Friends Events

| Event | ရှင်းလင်းချက် |
|---|---|
| `friend-register` | Online status register + friend IDs |
| `friend-request-received` | Friend request လက်ခံ |
| `friend-request-accepted` | Friend request accept ပြီး |
| `friend-online` / `friend-offline` | Friend ၏ online status |
| `friend-gift-received` | Gift (coins/gems) လက်ခံ |
| `invite-to-room` | Room invite ပို့ခြင်း |
| `room-invite-received` | Room invite လက်ခံ |

### 9.7 Voice Events

| Event | ရှင်းလင်းချက် |
|---|---|
| `voice-join` | Voice channel ဝင်ခြင်း |
| `voice-leave` | Voice channel ထွက်ခြင်း |
| `voice-message-chunk` | Voice message data chunk |
| `voice-message-complete` | Voice message ပြီးဆုံး |

### 9.8 Capacity Events

| Event (Server → Client) | ရှင်းလင်းချက် |
|---|---|
| `server-capacity-warning` | Server 80%+ ပြည့်နေ (warning) |
| `server-capacity-blocked` | Server 95%+ — Room creation blocked |

---

## 10. HTTP API Endpoints

| Method | Path | ရှင်းလင်းချက် | Auth |
|---|---|---|---|
| GET | `/health` | Health check (uptime, status) | None |
| GET | `/` | Server info | None |
| GET | `/api/rankings` | Rankings data (proxy to client) | None |
| GET | `/api/player/:uid` | Player stats (proxy to client) | None |
| GET | `/api/server/stats` | Server monitoring dashboard data | API Key |

### `/api/server/stats` Response Format

```json
{
  "machine": {
    "type": "e2-micro",
    "vCPUs": 2,
    "memoryGB": 1,
    "cpuPlatform": "Intel Broadwell",
    "architecture": "x86/64"
  },
  "capacity": {
    "maxConnections": 500,
    "currentConnections": 42,
    "capacityRatio": 0.08,
    "warningThreshold": 0.8,
    "blockThreshold": 0.95,
    "status": "healthy",
    "roomCreationAllowed": true
  },
  "server": { "uptime": 3600, "startTime": "...", "environment": "production", "nodeVersion": "v20.x", "pid": 1234 },
  "memory": { "rss": 85, "heapTotal": 60, "heapUsed": 45, "external": 2, "maxRSS": 1024 },
  "rooms": { "total": 3, "activeGames": 2, "waitingRooms": 1, "totalPlayersInRooms": 8, "list": [...] },
  "onlineUsers": 15,
  "timestamp": "2026-03-16T..."
}
```

---

## 11. Game Logic

### 11.1 Game Flow

```
1. Room ဖန်တီး (create-room)
2. Players ဝင်ရောက် (join-room)
3. Creator က Game စတင် (start-game)
   ├── Game rules validate & sanitize
   ├── Coins deduct (entry fee) from all players
   ├── Player colors assign
   ├── Game status → "in-game"
   └── Timers start (1-min minimum + custom timer)
4. Turn-based gameplay
   ├── Roll dice → Move → Land action
   ├── Buy/Build/Trade/Auction
   └── End turn → Next player
5. Win condition check
   ├── Last standing (all others surrendered/bankrupt)
   └── Time limit (richest player wins)
6. Game end
   ├── Stats update (if ranked + min duration met)
   ├── Coins reward to winner
   └── Room cleanup (60s delay)
```

### 11.2 Game Rules (Sanitization)

Server-side validation:

| Rule | Range | Default |
|---|---|---|
| `coinsCost` | 0 - 1,000 (integer) | 0 |
| `startingMoney` | 500 - 5,000 (integer) | 1,500 |
| `timeLimit` | 1 - 120 minutes (integer) | 30 |
| `ranked` | boolean | `true` |
| `auctionEnabled` | boolean | pass-through |
| `doubleRentOnMonopoly` | boolean | pass-through |

### 11.3 Ranked vs Unranked

- **Ranked = true (default):** Game ပြီးလျှင် `updatePlayerStats()` ခေါ်၍ wins/total_games database တွင် update
- **Ranked = false:** Stats update ကိုကျော်၍ coins reward သာပေးသည်
- Ranking update သည် `minDurationMet` (1 minute) ကိုလည်း စစ်ဆေးသည်

### 11.4 Bot AI

Bot players ကို 1-second interval loop ဖြင့် control လုပ်သည်။
- **Easy:** Random decisions
- **Medium:** Smart property buying
- **Hard:** Strategic play (monopoly targeting, building optimization)

Bot turn processing:
```
setInterval(() => {
  for each room in rooms:
    if room.status === "in-game":
      activePlayer = find active player
      if activePlayer.isBot:
        playBotTurn(roomName, botUid)
}, 1000)
```

---

## 12. Server Capacity & Monitoring

### 12.1 Machine Specs

| Spec | Value |
|---|---|
| Machine Type | e2-micro |
| vCPUs | 2 |
| Memory | 1 GB |
| CPU Platform | Intel Broadwell |
| Architecture | x86/64 |

### 12.2 Capacity Thresholds

| Threshold | Value | Action |
|---|---|---|
| Max Connections | 500 (configurable via `MAX_CONNECTIONS`) | — |
| Warning | 80% (400 connections) | Broadcast warning to all clients |
| Block | 95% (475 connections) | Room creation blocked |

### 12.3 Capacity Check Flow

```
New socket connection
  └── capacityRatio = currentConnections / MAX_CONNECTIONS
      ├── >= 80% → broadcast "server-capacity-warning" to ALL
      └── >= 95% → "server-capacity-blocked" on create-room

create-room event
  └── Check capacity
      ├── >= 95% → reject + emit "server-capacity-blocked"
      └── < 95% → proceed normally
```

---

## 13. Deployment

### 13.1 Render.com (render.yaml)

```yaml
services:
  - type: web
    name: monopoly-socket-server
    runtime: node
    plan: free
    buildCommand: npm install
    startCommand: npm start
    healthCheckPath: /health
```

### 13.2 Google Cloud (e2-micro)

Production environment ကို Google Cloud e2-micro instance တွင် deploy ထားသည်။

### 13.3 Build & Deploy Steps

```bash
# 1. TypeScript compile
npm run build

# 2. Output: dist/server.js
npm start
```

---

## 14. Troubleshooting

### Database Connection Failed
- `DATABASE_URL` environment variable ကိုစစ်ဆေးပါ
- Neon dashboard တွင် connection string ကိုယူ၍ `?sslmode=require` ပါရမည်

### Client API Proxy Errors
- `CLIENT_API_URL` ကိုစစ်ဆေးပါ (production: `https://myanmarpoly.online`)
- `SERVER_API_KEY` ကို client `.env.local` ၏ key နှင့် တူရမည်

### Socket Connection Issues
- CORS origins list ကိုစစ်ဆေးပါ
- `pingTimeout` / `pingInterval` settings ကိုစစ်ဆေးပါ
- Client socket URL (`NEXT_PUBLIC_SOCKET_URL`) ကိုစစ်ဆေးပါ

### Memory Issues (e2-micro)
- `/api/server/stats` endpoint ဖြင့် memory usage ကိုစစ်ဆေးပါ
- `MAX_CONNECTIONS` ကို လျော့ချပါ
- Room cleanup logic သည် 60s delay ဖြင့် rooms ကိုရှင်းပေးသည်

### Room Creation Blocked
- Server capacity 95% ပြည့်နေလျှင် room creation blocked ဖြစ်မည်
- `/api/server/stats` ဖြင့် current connections ကိုစစ်ဆေးပါ

---

> **နောက်ဆုံး update:** 2026-03-16  
> **Author:** Myanmar Monopoly Development Team
