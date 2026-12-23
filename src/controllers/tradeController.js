import { rooms } from "../services/gameState.js";
import { getIO, emitToConnectedSocket } from "../services/socketService.js";
import { authorizePlayerAction } from "../security/socketIdentity.js";
import { isActivePlayerUid } from "../security/roomRoles.js";
import { buildPublicRoomsSnapshot } from "../services/publicRoomService.js";
const JAIL_CARD_IDS = { chance: 7, community: 5 };
const MAX_CARD_PRICE = 100000;
export const MAX_PENDING_CARD_OFFERS_PER_ROOM = 20;
const isCardType = (value) => value === "chance" || value === "community";
const normalizeCardPrice = (price) => {
    let parsed;
    if (typeof price === "number") {
        parsed = price;
    }
    else if (typeof price === "string" && price.trim().length > 0) {
        parsed = Number(price);
    }
    else {
        return null;
    }
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_CARD_PRICE) {
        return null;
    }
    return parsed;
};
const getPlayerCards = (player, cardType) => {
    const cards = cardType === "chance"
        ? player?.inventory?.chanceCards
        : player?.inventory?.communityChestCards;
    return Array.isArray(cards) ? cards : undefined;
};
const cardInventoryKey = (cardType) => cardType === "chance" ? "chanceCards" : "communityChestCards";
const isWritableProperty = (obj, key) => {
    if (!obj || typeof obj !== "object")
        return false;
    if (Object.isFrozen(obj) || Object.isSealed(obj) || !Object.isExtensible(obj))
        return false;
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);
    if (descriptor && descriptor.writable === false && typeof descriptor.set !== "function") {
        return false;
    }
    return true;
};
const isMutableParticipantCards = (player, cardType) => {
    if (!player || !player.inventory || typeof player.inventory !== "object")
        return false;
    const cards = getPlayerCards(player, cardType);
    if (!Array.isArray(cards))
        return false;
    if (Object.isSealed(cards) || Object.isFrozen(cards) || !Object.isExtensible(cards)) {
        return false;
    }
    return (isWritableProperty(player, "money") &&
        isWritableProperty(player.inventory, cardInventoryKey(cardType)));
};
const findJailCardIndex = (player, cardType) => {
    const cards = getPlayerCards(player, cardType);
    if (!cards)
        return -1;
    return cards.indexOf(JAIL_CARD_IDS[cardType]);
};
const hasJailCard = (player, cardType) => findJailCardIndex(player, cardType) > -1;
const isValidStoredCardOffer = (offer, offerId) => {
    if (!offer || typeof offer !== "object")
        return false;
    if (offer.offerId !== offerId)
        return false;
    if (typeof offer.fromUid !== "string" || offer.fromUid.length === 0)
        return false;
    if (typeof offer.toUid !== "string" || offer.toUid.length === 0)
        return false;
    if (offer.fromUid === offer.toUid)
        return false;
    if (!isCardType(offer.cardType))
        return false;
    if (!Number.isSafeInteger(offer.price) || offer.price < 1 || offer.price > MAX_CARD_PRICE) {
        return false;
    }
    return true;
};
const getStoredCardOffer = (room, offerId) => {
    if (typeof offerId !== "string" || offerId.length === 0)
        return null;
    const offers = room.pendingCardOffers;
    if (!offers || !Object.prototype.hasOwnProperty.call(offers, offerId))
        return null;
    const offer = offers[offerId];
    if (!isValidStoredCardOffer(offer, offerId))
        return null;
    return { offerId, offer };
};
const deleteCardOffer = (room, offerId) => {
    if (room.pendingCardOffers) {
        delete room.pendingCardOffers[offerId];
    }
};
/**
 * M2a: every handler here acts on behalf of a specific player, and the identity
 * used to be taken straight from the payload. These handlers share the same
 * ownership helper as the rest of the game so a socket can only trade its own
 * cards and only respond to offers addressed to it.
 */
export const registerTradeHandlers = (socket) => {
    const io = getIO();
    const emitPrivateCardOffer = (roomName, uid, event, payload, fallbackSocket) => {
        const room = rooms[roomName];
        const participant = room?.players.find((p) => p.uid === uid) ||
            room?.viewers?.find((v) => v.uid === uid);
        let delivered = false;
        if (participant &&
            typeof participant.socketId === "string" &&
            participant.socketId.length > 0 &&
            participant.socketId !== "bot") {
            delivered = emitToConnectedSocket(io, participant.socketId, event, payload);
        }
        if (!delivered && fallbackSocket) {
            fallbackSocket.emit(event, payload);
        }
    };
    // Send card sale offer to target player
    socket.on("sell-jail-card", ({ roomName, fromUid: claimedFromUid, toUid, cardType, price }) => {
        const room = rooms[roomName];
        if (!room) {
            console.log(`❌ sell-jail-card: Room ${roomName} not found`);
            return;
        }
        if (room.status !== "in-game") {
            socket.emit("error", "Card trading is only available during a game");
            return;
        }
        // The seller must be the authenticated user, not whoever the payload names.
        const auth = authorizePlayerAction(socket.data.uid, room.players, claimedFromUid, room);
        if (!auth.ok) {
            if (auth.reason === "forbidden" || auth.reason === "viewer" || auth.reason === "bankrupt-viewer")
                socket.emit("error", "You can only sell your own cards");
            return;
        }
        const fromUid = auth.uid;
        if (!isCardType(cardType)) {
            socket.emit("error", "Invalid card type");
            return;
        }
        const salePrice = normalizeCardPrice(price);
        if (salePrice === null) {
            socket.emit("error", "Invalid price");
            return;
        }
        const fromPlayer = room.players.find((p) => p.uid === fromUid);
        const toPlayer = room.players.find((p) => p.uid === toUid);
        if (!fromPlayer || !toPlayer) {
            socket.emit("error", "Player not found");
            return;
        }
        if (!isActivePlayerUid(room, fromPlayer.uid)) {
            socket.emit("error", "You can only sell cards as an active player");
            return;
        }
        if (!isActivePlayerUid(room, toPlayer.uid)) {
            socket.emit("error", "That participant is no longer an active player");
            return;
        }
        if (toPlayer.uid === fromUid) {
            socket.emit("error", "You cannot sell a card to yourself");
            return;
        }
        if (!hasJailCard(fromPlayer, cardType)) {
            socket.emit("error", "You don't have that jail card");
            return;
        }
        if (!room.pendingCardOffers) {
            room.pendingCardOffers = {};
        }
        if (Object.keys(room.pendingCardOffers).length >= MAX_PENDING_CARD_OFFERS_PER_ROOM) {
            socket.emit("error", "Too many pending card offers in this room");
            return;
        }
        const offerId = `offer_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        room.pendingCardOffers[offerId] = {
            offerId,
            fromUid,
            toUid,
            cardType,
            price: salePrice,
        };
        console.log(`🎴 ${fromPlayer.name} offered ${cardType} jail card to ${toPlayer.name} for $${salePrice}`);
        console.log(`📋 Current offers in room:`, Object.keys(room.pendingCardOffers));
        // Send offer only to the intended recipient.
        emitPrivateCardOffer(roomName, toPlayer.uid, "jail-card-offer", {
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
        if (!room)
            return;
        if (room.status !== "in-game") {
            socket.emit("error", "Card trading is only available during a game");
            return;
        }
        const stored = getStoredCardOffer(room, offerId);
        if (!stored) {
            socket.emit("error", "Offer not found or expired");
            return;
        }
        const { offerId: verifiedOfferId, offer } = stored;
        // M2a: only the addressee may accept the offer.
        if (offer.toUid !== socket.data.uid) {
            socket.emit("error", "This offer was not made to you");
            return;
        }
        const acceptAuth = authorizePlayerAction(socket.data.uid, room.players, undefined, room);
        if (!acceptAuth.ok) {
            socket.emit("error", "You cannot accept trades right now");
            return;
        }
        const fromPlayer = room.players.find((p) => p.uid === offer.fromUid);
        const toPlayer = room.players.find((p) => p.uid === offer.toUid);
        if (!fromPlayer || !toPlayer) {
            socket.emit("error", "Player not found");
            return;
        }
        if (!isActivePlayerUid(room, fromPlayer.uid) || !isActivePlayerUid(room, toPlayer.uid)) {
            socket.emit("error", "Both trade parties must be active players");
            return;
        }
        const sellerCards = getPlayerCards(fromPlayer, offer.cardType);
        const recipientCards = getPlayerCards(toPlayer, offer.cardType);
        if (!sellerCards ||
            !recipientCards ||
            !isMutableParticipantCards(fromPlayer, offer.cardType) ||
            !isMutableParticipantCards(toPlayer, offer.cardType)) {
            socket.emit("error", "Invalid card inventory");
            return;
        }
        const sellerCardIndex = findJailCardIndex(fromPlayer, offer.cardType);
        if (sellerCardIndex < 0) {
            socket.emit("error", "Seller no longer has the card");
            return;
        }
        // Validate every prerequisite before consuming the offer or mutating
        // either participant.
        if (!Number.isFinite(fromPlayer.money) ||
            !Number.isFinite(toPlayer.money) ||
            !Number.isSafeInteger(fromPlayer.money) ||
            !Number.isSafeInteger(toPlayer.money)) {
            socket.emit("error", "Invalid balance");
            return;
        }
        if (toPlayer.money < offer.price) {
            socket.emit("error", "Not enough money to accept offer");
            return;
        }
        const nextFromMoney = fromPlayer.money + offer.price;
        const nextToMoney = toPlayer.money - offer.price;
        if (!Number.isSafeInteger(nextFromMoney) || !Number.isSafeInteger(nextToMoney)) {
            socket.emit("error", "Invalid balance");
            return;
        }
        const cardId = sellerCards[sellerCardIndex];
        const sellerInventory = fromPlayer.inventory;
        const recipientInventory = toPlayer.inventory;
        const sellerKey = cardInventoryKey(offer.cardType);
        const originalFromMoney = fromPlayer.money;
        const originalToMoney = toPlayer.money;
        const nextSellerCards = sellerCards.filter((_card, index) => index !== sellerCardIndex);
        const nextRecipientCards = [...recipientCards, cardId];
        // All steps are validated to be writable before mutation. Keep rollback
        // guards in case a hostile/frozen runtime object still throws mid-transfer.
        try {
            sellerInventory[sellerKey] = nextSellerCards;
            recipientInventory[sellerKey] = nextRecipientCards;
            fromPlayer.money = nextFromMoney;
            toPlayer.money = nextToMoney;
        }
        catch {
            try {
                sellerInventory[sellerKey] = sellerCards;
                recipientInventory[sellerKey] = recipientCards;
                fromPlayer.money = originalFromMoney;
                toPlayer.money = originalToMoney;
            }
            catch {
                // Best-effort rollback; pre-validation prevents this path for normal state.
            }
            socket.emit("error", "Card transfer failed");
            return;
        }
        // Consume the offer only after the atomic state transfer succeeded.
        deleteCardOffer(room, verifiedOfferId);
        console.log(`✅ ${toPlayer.name} accepted ${offer.cardType} jail card from ${fromPlayer.name} for $${offer.price}`);
        // Notify only the two parties with full private terms.
        const soldPayload = {
            offerId: verifiedOfferId,
            fromUid: offer.fromUid,
            toUid: offer.toUid,
            cardType: offer.cardType,
            cardId,
            price: offer.price,
            fromName: fromPlayer.name,
            toName: toPlayer.name,
        };
        emitPrivateCardOffer(roomName, offer.toUid, "jail-card-sold", soldPayload, socket);
        emitPrivateCardOffer(roomName, offer.fromUid, "jail-card-sold", soldPayload);
        io.to(roomName).emit("update-rooms", {
            rooms: buildPublicRoomsSnapshot(rooms),
            serverTime: Date.now(),
        });
    });
    // Decline jail card offer
    socket.on("decline-jail-card-offer", ({ roomName, offerId }) => {
        const room = rooms[roomName];
        if (!room)
            return;
        if (room.status !== "in-game") {
            socket.emit("error", "Card trading is only available during a game");
            return;
        }
        const roomOffers = room.pendingCardOffers || {};
        const rawOffer = typeof offerId === "string" ? roomOffers[offerId] : undefined;
        if (!rawOffer)
            return;
        const stored = getStoredCardOffer(room, offerId);
        if (!stored) {
            socket.emit("error", "Offer not found or expired");
            return;
        }
        const { offer } = stored;
        // M2a: only a party to the offer may decline it. Anyone else could
        // previously cancel somebody else's sale from the lobby.
        const uid = socket.data.uid;
        const declineAuth = authorizePlayerAction(uid, room.players, undefined, room);
        if (!declineAuth.ok) {
            socket.emit("error", "You cannot decline this offer right now");
            return;
        }
        if (offer.toUid !== uid && offer.fromUid !== uid) {
            socket.emit("error", "You are not a party to this offer");
            return;
        }
        const fromPlayer = room.players.find((p) => p.uid === offer.fromUid);
        const toPlayer = room.players.find((p) => p.uid === offer.toUid);
        if (!fromPlayer || !toPlayer) {
            socket.emit("error", "Player not found");
            return;
        }
        if (!isActivePlayerUid(room, fromPlayer.uid) || !isActivePlayerUid(room, toPlayer.uid)) {
            socket.emit("error", "Both trade parties must be active players");
            return;
        }
        const declinedPayload = {
            offerId,
            reason: "Declined by player",
            fromUid: offer.fromUid,
            fromName: fromPlayer.name,
            cardType: offer.cardType,
            price: offer.price,
        };
        emitPrivateCardOffer(roomName, offer.fromUid, "jail-card-offer-declined", declinedPayload);
        emitPrivateCardOffer(roomName, offer.toUid, "jail-card-offer-declined", {
            offerId,
            reason: "Declined by player",
        });
        deleteCardOffer(room, typeof offerId === "string" ? offerId : "");
    });
};
