import { resolveCardEffect } from '../rules/cardRules.js';
import { calculateRent, checkWinConditionForRoom } from '../rules/rentRules.js';
import { autoResolveBotCardRentDebt, buildForceSellRequiredPayload, countSellableProperties, } from './debtLedger.js';
/**
 * Apply a card effect and all of its existing side effects (events, movement,
 * rent payment, bankruptcy, winner check, update-rooms).
 *
 * The only behavioural additions are:
 *  - a human force-sell/debt workflow creates a server-authoritative debt record
 *    and returns `pendingDebt: true`, so the coordinator holds the card turn
 *    until pay-debt/declare-bankruptcy resolves it;
 *  - a bot force-sell flow automatically sells unbuilt properties at the
 *    existing 50% bank price and pays rent (or goes bankrupt), so bots never
 *    wait on a human force-sell dialog.
 */
export function applyCardEffectWithContext(ctx, roomName, uid, deckType, cardId) {
    const room = ctx.getRoom(roomName);
    if (!room)
        return { applied: false };
    // Preserve the original early return: a missing player never reaches the
    // update-rooms emit. resolveCardEffect repeats this lookup so that the pure
    // module stays self-contained.
    const existingPlayer = room.players.find((p) => p.uid === uid);
    if (!existingPlayer)
        return { applied: false };
    const emit = (event, payload) => ctx.emitToRoom(roomName, event, payload);
    const resolved = resolveCardEffect(room, uid, deckType, cardId);
    let nestedDeck;
    if (resolved) {
        const player = resolved.player;
        const oldPos = resolved.oldPosition;
        console.log(`✅ Applied ${deckType} card ID ${cardId} for player ${player.name}`);
        console.log(player);
        // Emit the pure resolver's recorded events (collect-money, tax-paid, etc.).
        // A before-draw event (Chance 8 -> Community Chest) is handled by the card
        // draw coordinator so it gets a real pending draw/deadline instead of a bare
        // stale inCardDraw flag.
        for (const recorded of resolved.events) {
            if (recorded.event === 'before-draw') {
                const payload = recorded.payload;
                if (payload?.type === 'chance' || payload?.type === 'community') {
                    nestedDeck = payload.type;
                }
                continue;
            }
            emit(recorded.event, recorded.payload);
        }
        // If position changed, emit move-result so client animates it
        if (player.position !== oldPos) {
            const currentIndex = room.players.findIndex((p) => p.uid === uid);
            const nextIndex = (currentIndex + 1) % room.players.length;
            // Check for backward movement (Card 8: Go Back 3 Spaces)
            let isBackward = false;
            if (deckType === 'chance' && cardId === 8) {
                isBackward = true;
            }
            let nextUid = room.players[nextIndex].uid;
            // If player triggered another draw (e.g. Chance -> Community), turn stays with them
            if (player.inCardDraw) {
                nextUid = player.uid;
            }
            emit('move-result', {
                uid,
                from: oldPos,
                to: player.position,
                money: player.money,
                nextPlayerUid: nextUid,
                isBackward,
            });
            // ================= RENT PAYMENT FOR CARD MOVEMENTS =================
            // Check if landed on owned property and pay rent (for cards that move to properties)
            // Skip rent check for: GO (0), Jail (10), Chance/Community positions
            const skipRentPositions = [0, 10, 2, 7, 17, 22, 33, 36];
            if (!skipRentPositions.includes(player.position)) {
                const buildings = ctx.getPropertyBuildings(roomName) || {};
                const cardBuildingLevel = buildings[player.position] || 0;
                const rentResult = calculateRent(room, player.position, roomName, 0, cardBuildingLevel);
                if (rentResult.owner && rentResult.owner.uid !== player.uid && rentResult.rentAmount > 0) {
                    if (player.money < rentResult.rentAmount) {
                        const hasProperties = player.inventory.properties.length > 0;
                        const totalPropertiesValue = player.inventory.properties.reduce((sum, propIdx) => {
                            let origPrice = 0;
                            if (propIdx <= 10)
                                origPrice = propIdx * 20;
                            else if (propIdx <= 20)
                                origPrice = propIdx * 15;
                            else if (propIdx <= 30)
                                origPrice = propIdx * 12;
                            else
                                origPrice = propIdx * 10;
                            return sum + Math.floor(origPrice / 2); // Sell price is half
                        }, 0);
                        const canPayBySelling = totalPropertiesValue >= (rentResult.rentAmount - player.money);
                        if (player.isBot) {
                            if (hasProperties && canPayBySelling) {
                                // Bots cannot interact with the force-sell dialog. Sell
                                // unbuilt properties automatically at the same 50% bank price
                                // and settle the rent (or bankruptcy) server-side immediately.
                                const botResult = autoResolveBotCardRentDebt({
                                    player,
                                    owner: rentResult.owner,
                                    totalRent: rentResult.rentAmount,
                                    propertyBuildings: buildings,
                                });
                                for (const sold of botResult.soldProperties) {
                                    emit('property-sold-to-bank', {
                                        uid: player.uid,
                                        propertyIndex: sold.propertyIndex,
                                        sellPrice: sold.sellPrice,
                                        playerName: player.name,
                                    });
                                }
                                if (botResult.outcome === 'paid') {
                                    console.log(`💸 Bot ${player.name} auto-sold ${botResult.soldProperties.length} properties and paid Ks ${rentResult.rentAmount} rent to ${rentResult.owner.name}`);
                                    emit('rent-paid', {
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
                                else {
                                    console.log(`💀 Bot ${player.name} is BANKRUPT from card! Couldn't pay Ks ${rentResult.rentAmount}, paid Ks ${botResult.paidAmount}`);
                                    emit('player-bankrupt', {
                                        uid: player.uid,
                                        name: player.name,
                                        debtAmount: botResult.remainingDebt,
                                        paidAmount: botResult.paidAmount,
                                        ownerUid: rentResult.owner.uid,
                                        ownerName: rentResult.owner.name,
                                    });
                                    emit('rent-paid', {
                                        fromUid: player.uid,
                                        toUid: rentResult.owner.uid,
                                        propertyIndex: player.position,
                                        amount: botResult.paidAmount,
                                        hasHotel: rentResult.hasHotel,
                                        hasMonopoly: rentResult.hasMonopoly,
                                        isPartial: true,
                                        isBankruptcy: true,
                                        baseRent: rentResult.baseRent,
                                        buildingLevel: rentResult.buildingLevel,
                                        houseCount: rentResult.houseCount,
                                    });
                                    const winCheck = checkWinConditionForRoom(room);
                                    if (winCheck.hasWinner && winCheck.winner) {
                                        ctx.endGame(roomName, winCheck.winner, 'last-standing');
                                    }
                                }
                                ctx.emitUpdateRooms(roomName);
                                return { applied: true, nestedDeck };
                            }
                            // Bot cannot sell enough (or has only built properties): existing
                            // immediate bot bankruptcy settlement.
                            const amountPaid = player.money;
                            player.money = 0;
                            player.bankrupt = true;
                            rentResult.owner.money += amountPaid;
                            console.log(`💀 ${player.name} is BANKRUPT from card! Couldn't pay Ks ${rentResult.rentAmount}, paid Ks ${amountPaid}`);
                            emit('player-bankrupt', {
                                uid: player.uid,
                                name: player.name,
                                debtAmount: rentResult.rentAmount - amountPaid,
                                paidAmount: amountPaid,
                                ownerUid: rentResult.owner.uid,
                                ownerName: rentResult.owner.name,
                            });
                            emit('rent-paid', {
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
                            const winCheck = checkWinConditionForRoom(room);
                            if (winCheck.hasWinner && winCheck.winner) {
                                ctx.endGame(roomName, winCheck.winner, 'last-standing');
                            }
                            ctx.emitUpdateRooms(roomName);
                            return { applied: true, nestedDeck };
                        }
                        // Human player always gets a server-authoritative pending debt state:
                        // 60s when they have at least one currently sellable property, 10s
                        // when they have none. Selling later never extends the fixed deadline.
                        const sellablePropertyCount = countSellableProperties(player, buildings);
                        console.log(`🏦 ${player.name} needs to pay Ks ${rentResult.rentAmount} rent from card (has Ks ${player.money}, sellable properties: ${sellablePropertyCount})`);
                        const debt = ctx.debtLedger.openDebt({
                            roomName,
                            uid: player.uid,
                            ownerUid: rentResult.owner.uid,
                            totalRent: rentResult.rentAmount,
                            propertyIndex: player.position,
                            source: 'card',
                            hasHotel: rentResult.hasHotel,
                            hasMonopoly: rentResult.hasMonopoly,
                            sellablePropertyCount,
                        });
                        const forceSellPayload = buildForceSellRequiredPayload(debt, player.money);
                        if (ctx.emitToPlayerSocket) {
                            ctx.emitToPlayerSocket(roomName, player.uid, 'force-sell-required', forceSellPayload);
                        }
                        else {
                            emit('force-sell-required', forceSellPayload);
                        }
                        ctx.emitUpdateRooms(roomName);
                        return { applied: true, nestedDeck, pendingDebt: true };
                    }
                    else {
                        // Pay full rent
                        player.money -= rentResult.rentAmount;
                        rentResult.owner.money += rentResult.rentAmount;
                        console.log(`💰 ${player.name} paid Ks ${rentResult.rentAmount} rent to ${rentResult.owner.name} from card ${rentResult.hasHotel ? '(with hotel)' : ''} ${rentResult.hasMonopoly ? '(monopoly bonus)' : ''}`);
                        emit('rent-paid', {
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
    }
    else {
        console.log(`⚠️ No logic defined for ${deckType} card ID: ${cardId}`);
    }
    ctx.emitUpdateRooms(roomName);
    return { applied: !!resolved, nestedDeck };
}
