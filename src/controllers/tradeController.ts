import { Socket } from "socket.io";
import { rooms } from "../services/gameState.js";
import { getIO } from "../services/socketService.js";
import { authorizePlayerAction } from "../security/socketIdentity.js";

/**
 * M2a: every handler here acts on behalf of a specific player, and the identity
 * used to be taken straight from the payload. These handlers share the same
 * ownership helper as the rest of the game so a socket can only trade its own
 * cards and only respond to offers addressed to it.
 */
export const registerTradeHandlers = (socket: Socket) => {
  const io = getIO();

  // Send card sale offer to target player
  socket.on("sell-jail-card", ({ roomName, fromUid: claimedFromUid, toUid, cardType, price }) => {
    const room = rooms[roomName];
    if (!room) {
      console.log(`❌ sell-jail-card: Room ${roomName} not found`);
      return;
    }

    // The seller must be the authenticated user, not whoever the payload names.
    const auth = authorizePlayerAction(socket.data.uid, room.players, claimedFromUid);
    if (!auth.ok) {
      if (auth.reason === "forbidden") socket.emit("error", "You can only sell your own cards");
      return;
    }
    const fromUid = auth.uid;

    if (cardType !== "chance" && cardType !== "community") {
      socket.emit("error", "Invalid card type");
      return;
    }

    const salePrice = Number(price);
    if (!Number.isFinite(salePrice) || salePrice < 1 || salePrice > 100000) {
      socket.emit("error", "Invalid price");
      return;
    }

    const fromPlayer = room.players.find((p) => p.uid === fromUid);
    const toPlayer = room.players.find((p) => p.uid === toUid);

    if (!fromPlayer || !toPlayer) {
      socket.emit("error", "Player not found");
      return;
    }

    if (toPlayer.uid === fromUid) {
      socket.emit("error", "You cannot sell a card to yourself");
      return;
    }

    const offerId = `offer_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    if (!room.pendingCardOffers) {
      room.pendingCardOffers = {};
    }
    room.pendingCardOffers[offerId] = {
      offerId,
      fromUid,
      toUid,
      cardType,
      price: salePrice,
    };

    console.log(`🎴 ${fromPlayer.name} offered ${cardType} jail card to ${toPlayer.name} for $${salePrice}`);
    console.log(`📋 Current offers in room:`, Object.keys(room.pendingCardOffers));

    // Send offer to target player
    io.to(roomName).emit("jail-card-offer", {
      offerId,
      fromUid,
      fromName: fromPlayer.name,
      toUid,
      cardType,
      price: salePrice,
    });

    // Notify seller
    socket.emit("jail-card-offer-sent", {
      offerId,
      toName: toPlayer.name,
      cardType,
      price: salePrice,
    });
  });

  // Accept jail card offer
  socket.on("accept-jail-card-offer", ({ roomName, offerId }) => {
    console.log(`🎴 accept-jail-card-offer received: roomName=${roomName}, offerId=${offerId}`);
    
    const room = rooms[roomName];
    if (!room) return;
    
    const roomOffers = room.pendingCardOffers || {};
    const offer = roomOffers[offerId];

    if (!offer) {
      socket.emit("error", "Offer not found or expired");
      return;
    }

    // M2a: only the addressee may accept the offer.
    if (offer.toUid !== socket.data.uid) {
      socket.emit("error", "This offer was not made to you");
      return;
    }

    const fromPlayer = room.players.find((p) => p.uid === offer.fromUid);
    const toPlayer = room.players.find((p) => p.uid === offer.toUid);

    if (!fromPlayer || !toPlayer) {
      socket.emit("error", "Player not found");
      return;
    }

    // Check money
    if (toPlayer.money < offer.price) {
      socket.emit("error", "Not enough money to accept offer");
      delete room.pendingCardOffers![offerId];
      io.to(roomName).emit("jail-card-offer-declined", { offerId, reason: "Not enough money" });
      return;
    }

    // Process transaction
    let cardId: number | null = null;
    if (offer.cardType === "chance") {
      const idx = fromPlayer.inventory.chanceCards.indexOf(7);
      if (idx > -1) {
        cardId = fromPlayer.inventory.chanceCards.splice(idx, 1)[0];
        toPlayer.inventory.chanceCards.push(cardId);
      }
    } else {
      const idx = fromPlayer.inventory.communityChestCards.indexOf(5);
      if (idx > -1) {
        cardId = fromPlayer.inventory.communityChestCards.splice(idx, 1)[0];
        toPlayer.inventory.communityChestCards.push(cardId);
      }
    }

    if (cardId === null || cardId === undefined) {
      socket.emit("error", "Seller no longer has the card");
      delete room.pendingCardOffers![offerId];
      io.to(roomName).emit("jail-card-offer-declined", { offerId, reason: "Card no longer available" });
      return;
    }

    // Transfer money
    fromPlayer.money += offer.price;
    toPlayer.money -= offer.price;

    console.log(`✅ ${toPlayer.name} accepted ${offer.cardType} jail card from ${fromPlayer.name} for $${offer.price}`);

    // Notify all players
    io.to(roomName).emit("jail-card-sold", {
      offerId,
      fromUid: offer.fromUid,
      toUid: offer.toUid,
      cardType: offer.cardType,
      cardId, 
      price: offer.price,
      fromName: fromPlayer.name,
      toName: toPlayer.name,
    });

    delete room.pendingCardOffers![offerId];
    io.to(roomName).emit("update-rooms", rooms);
  });

  // Decline jail card offer
  socket.on("decline-jail-card-offer", ({ roomName, offerId }) => {
    const room = rooms[roomName];
    if (!room) return;
    
    const roomOffers = room.pendingCardOffers || {};
    const offer = roomOffers[offerId];

    if (!offer) return;

    // M2a: only a party to the offer may decline it. Anyone else could
    // previously cancel somebody else's sale from the lobby.
    const uid = socket.data.uid;
    if (offer.toUid !== uid && offer.fromUid !== uid) {
      socket.emit("error", "You are not a party to this offer");
      return;
    }

    const fromPlayer = room.players.find(p => p.uid === offer.fromUid);

    io.to(roomName).emit("jail-card-offer-declined", {
      offerId,
      reason: "Declined by player",
      fromUid: offer.fromUid,
      fromName: fromPlayer?.name,
      cardType: offer.cardType,
      price: offer.price,
    });

    delete room.pendingCardOffers![offerId];
  });
};
