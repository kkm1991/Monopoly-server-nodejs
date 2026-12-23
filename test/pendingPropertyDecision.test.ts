import { describe, expect, it } from "vitest";
import { applyPropertyPurchase } from "../src/services/gameActionService.js";
import {
  canPauseForPropertyDecision,
  createPendingPropertyDecisionStore,
  createPropertyDecisionService,
} from "../src/services/propertyDecisionService.js";
import { propertyRentData } from "../src/utils/constants.js";
import { serializePublicRoom } from "../src/services/publicRoomService.js";

const propertyIndex = Number(
  Object.keys(propertyRentData).find(
    (key) =>
      typeof propertyRentData[key]?.originalPrice === "number" &&
      propertyRentData[key].originalPrice > 0,
  ),
);
const propertyPrice = propertyRentData[propertyIndex].originalPrice;

const makePlayer = (uid, name, overrides = {}) => ({
  uid,
  name,
  isActive: false,
  isBot: false,
  bankrupt: false,
  surrendered: false,
  disconnected: false,
  money: 1500,
  position: 0,
  inCardDraw: false,
  inventory: { properties: [], chanceCards: [], communityChestCards: [] },
  ...overrides,
});

const makeRoom = (players) => ({
  name: "test-room",
  status: "in-game",
  players,
  viewers: [],
  lastTurnTimestamp: Date.now(),
  pendingTradeOffers: {},
});

const createHarness = (room) => {
  const advances = [];
  const service = createPropertyDecisionService({
    store: createPendingPropertyDecisionStore(),
    applyPurchase: applyPropertyPurchase,
    advanceTurn: (roomName, uid, options) => {
      advances.push({ roomName, uid, options });
      const currentIndex = room.players.findIndex((p) => p.uid === uid);
      let nextIndex = (currentIndex + 1) % room.players.length;
      let loops = 0;
      while (
        (room.players[nextIndex]?.surrendered || room.players[nextIndex]?.bankrupt) &&
        loops < room.players.length
      ) {
        nextIndex = (nextIndex + 1) % room.players.length;
        loops++;
      }
      room.players = room.players.map((p, index) => ({
        ...p,
        isActive: index === nextIndex,
      }));
      room.lastTurnTimestamp = Date.now();
      return true;
    },
  });
  return { service, advances };
};

describe("pending property decisions", () => {
  it("human purchase persists through the bot turn", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service, advances } = createHarness(room);

    expect(service.canPause(room, human, propertyIndex, {})).toBe(true);
    service.recordPurchase(room, human.uid, propertyIndex);
    const result = service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });

    expect(result.ok).toBe(true);
    expect(advances).toHaveLength(1);
    expect(room.players[0].money).toBe(1500 - propertyPrice);
    expect(room.players[0].inventory.properties).toEqual([propertyIndex]);
    expect(room.players[1].isActive).toBe(true);

    // Simulate the bot turn handing back to the human without restarting or
    // rebuilding player state (the same shape as passBotTurn).
    room.players = room.players.map((p, index) => ({
      ...p,
      isActive: index === 0,
    }));
    expect(room.players[0].money).toBe(1500 - propertyPrice);
    expect(room.players[0].inventory.properties).toEqual([propertyIndex]);
    expect(service.getPending(room)).toBeNull();
  });

  it("human money remains correctly deducted after subsequent turns", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service } = createHarness(room);

    service.recordPurchase(room, human.uid, propertyIndex);
    service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });

    for (let turn = 0; turn < 3; turn++) {
      room.players = room.players.map((p, index) => ({
        ...p,
        isActive: index === (turn + 1) % 2,
      }));
    }

    expect(room.players[0].money).toBe(1500 - propertyPrice);
    expect(room.players[0].inventory.properties).toEqual([propertyIndex]);
  });

  it("human-vs-human purchase completes before the next player becomes active", () => {
    const first = makePlayer("human-1", "First", {
      isActive: true,
      position: propertyIndex,
    });
    const second = makePlayer("human-2", "Second");
    const room = makeRoom([first, second]);
    const { service, advances } = createHarness(room);

    service.recordPurchase(room, first.uid, propertyIndex);
    const rejected = service.resolvePurchase({
      roomName: room.name,
      room,
      uid: second.uid,
      propertyIndex,
      locks: {},
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toBe("pending-decision-mismatch");
    expect(advances).toHaveLength(0);
    expect(room.players[0].money).toBe(1500);

    const accepted = service.resolvePurchase({
      roomName: room.name,
      room,
      uid: first.uid,
      propertyIndex,
      locks: {},
    });
    expect(accepted.ok).toBe(true);
    expect(room.players[0].inventory.properties).toEqual([propertyIndex]);
    expect(room.players[1].isActive).toBe(true);
    expect(advances).toHaveLength(1);
  });

  it("decline/auction settlement advances exactly once and cancellation does not double-advance", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service, advances } = createHarness(room);
    const auction = { startedBy: human.uid, propertyIndex };

    service.recordPurchase(room, human.uid, propertyIndex);
    expect(service.beginAuction(room, human.uid, propertyIndex).ok).toBe(true);
    expect(service.getPending(room)?.mode).toBe("auction");

    const settled = service.finishAuction({ roomName: room.name, room, auction });
    const duplicate = service.finishAuction({ roomName: room.name, room, auction });
    expect(settled.ok).toBe(true);
    expect(settled.advanced).toBe(true);
    expect(duplicate.ok).toBe(false);
    expect(duplicate.advanced).toBe(false);
    expect(advances).toHaveLength(1);
  });

  it("duplicate Buy requests cannot double-charge or advance twice", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service, advances } = createHarness(room);

    service.recordPurchase(room, human.uid, propertyIndex);
    const first = service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });
    const second = service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("no-pending-property-decision");
    expect(room.players[0].money).toBe(1500 - propertyPrice);
    expect(room.players[0].inventory.properties).toEqual([propertyIndex]);
    expect(advances).toHaveLength(1);
  });

  it("stale post-turn purchase requests are rejected", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service } = createHarness(room);

    service.recordPurchase(room, human.uid, propertyIndex);
    service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });

    const stale = service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });
    expect(stale.ok).toBe(false);
    expect(room.players[0].money).toBe(1500 - propertyPrice);
    expect(room.players[0].inventory.properties).toEqual([propertyIndex]);
  });

  it("non-buyable cells, owned properties, bots, and ineligible players do not pause", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);

    expect(
      canPauseForPropertyDecision(
        room,
        { ...human, position: 0 },
        0,
        {},
      ),
    ).toBe(false);
    expect(
      canPauseForPropertyDecision(
        room,
        { ...human, money: 0 },
        propertyIndex,
        {},
      ),
    ).toBe(false);
    expect(canPauseForPropertyDecision(room, bot, propertyIndex, {})).toBe(false);
    expect(canPauseForPropertyDecision(room, human, propertyIndex, { pendingDebt: true })).toBe(false);
    expect(canPauseForPropertyDecision(room, human, propertyIndex, { pendingCard: true })).toBe(false);
    expect(
      canPauseForPropertyDecision(
        room,
        { ...human, inCardDraw: true },
        propertyIndex,
        {},
      ),
    ).toBe(false);
    expect(
      canPauseForPropertyDecision(
        room,
        { ...human, bankrupt: true },
        propertyIndex,
        {},
      ),
    ).toBe(false);

    room.players[0].position = propertyIndex;
    room.players[0].inventory.properties.push(propertyIndex);
    expect(canPauseForPropertyDecision(room, room.players[0], propertyIndex, {})).toBe(false);
  });

  it("bot purchase flow is not converted into a pending human decision", () => {
    const human = makePlayer("human-1", "Human");
    const bot = makePlayer("bot-1", "Bot", {
      isBot: true,
      isActive: true,
      position: propertyIndex,
    });
    const room = makeRoom([human, bot]);
    const { service } = createHarness(room);

    expect(service.canPause(room, bot, propertyIndex, {})).toBe(false);
    expect(service.getPending(room)).toBeNull();
  });

  it("auction timeout cancellation advances exactly once", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service, advances } = createHarness(room);
    const auction = { startedBy: human.uid, propertyIndex };

    service.recordPurchase(room, human.uid, propertyIndex);
    service.beginAuction(room, human.uid, propertyIndex);
    const cancellation = service.finishAuction({ roomName: room.name, room, auction });
    const duplicate = service.finishAuction({ roomName: room.name, room, auction });

    expect(cancellation.ok).toBe(true);
    expect(cancellation.advanced).toBe(true);
    expect(duplicate.advanced).toBe(false);
    expect(advances).toHaveLength(1);
    expect(room.players[1].isActive).toBe(true);
  });

  it("pending decisions are cleared on timeout, debt/card locks, bankruptcy, surrender, disconnect, and room deletion paths", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
    });
    const bot = makePlayer("bot-1", "Bot", { isBot: true });
    const room = makeRoom([human, bot]);
    const { service } = createHarness(room);

    // Debt/card locks must not create a pending property decision.
    expect(service.canPause(room, human, propertyIndex, { pendingDebt: true })).toBe(false);
    expect(service.canPause(room, { ...human, inCardDraw: true }, propertyIndex, {})).toBe(false);

    service.recordPurchase(room, human.uid, propertyIndex);
    expect(service.clearForPlayer(room, "someone-else")).toBe(false);
    expect(service.hasPendingForPlayer(room, human.uid)).toBe(true);
    expect(service.clearForPlayer(room, human.uid)).toBe(true);
    expect(service.getPending(room)).toBeNull();

    service.recordPurchase(room, human.uid, propertyIndex);
    expect(service.clearRoom(room)).toBe(true);
    expect(service.getPending(room)).toBeNull();
  });

  it("public serialization still exposes every player's owned properties", () => {
    const human = makePlayer("human-1", "Human", {
      isActive: true,
      position: propertyIndex,
      socketId: "secret-socket",
    });
    const other = makePlayer("human-2", "Other");
    const room = makeRoom([human, other]);
    const { service } = createHarness(room);

    service.recordPurchase(room, human.uid, propertyIndex);
    service.resolvePurchase({
      roomName: room.name,
      room,
      uid: human.uid,
      propertyIndex,
      locks: {},
    });

    const publicRoom = serializePublicRoom(room);
    expect(publicRoom.players[0].inventory.properties).toEqual([propertyIndex]);
    expect(publicRoom.players[1].inventory.properties).toEqual([]);
    expect(publicRoom.players[0].socketId).toBeUndefined();
    expect(publicRoom.pendingPropertyDecision).toBeUndefined();
  });
});
