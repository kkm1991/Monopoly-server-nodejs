import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const serverSource = readFileSync(new URL('../../../server.ts', import.meta.url), 'utf8');
const gameLogicSource = readFileSync(new URL('../gameLogic.ts', import.meta.url), 'utf8');

describe('Task 3 backend Phase D removal', () => {
  it('removes the obsolete cosmetic event module and Phase D tests', () => {
    expect(existsSync(new URL('../cosmeticEventEffects.ts', import.meta.url))).toBe(false);
    expect(
      existsSync(new URL('./cosmeticEventEffects.test.ts', import.meta.url)),
    ).toBe(false);
    expect(existsSync(new URL('./eventPipeline.test.ts', import.meta.url))).toBe(false);
  });

  it('removes all Phase D imports, helpers, emitters, and trigger calls', () => {
    expect(serverSource).not.toContain('cosmeticEventEffects');
    expect(serverSource).not.toContain('cosmetic-effect-triggered');
    expect(serverSource).not.toContain('emitCosmeticEventEffect');
    expect(serverSource).not.toContain('emitPropertySetCompletedEffects');
    expect(serverSource).not.toContain('buildCosmeticEventEffectPayload');
    expect(serverSource).not.toContain('getNewlyCompletedColorGroups');
    expect(serverSource).not.toContain('property-set-completed');
    expect(serverSource).not.toContain('rent-collected');
    expect(serverSource).not.toContain('beforePurchaseProperties');
    expect(serverSource).not.toContain('beforeAuctionProperties');
    expect(serverSource).not.toContain('fromBeforeTradeProperties');
    expect(serverSource).not.toContain('toBeforeTradeProperties');
    expect(serverSource).not.toContain('beforeBotPurchaseProperties');
  });

  it('keeps core dice events while removing cosmetic dice triggers', () => {
    expect(serverSource).not.toContain('emitCosmeticEventEffect');
    expect(serverSource.split('emit("dice-rolled"').length - 1).toBe(2);
    expect(serverSource).toContain('const dice = Math.floor(Math.random() * 6) + 1;');
  });

  it('keeps property purchase, auction, trade, and rent gameplay logic intact', () => {
    expect(serverSource).toContain('player.money -= serverPrice;');
    expect(serverSource).toContain('player.inventory.properties.push(propertyIndex);');
    expect(serverSource).toContain('winner.money -= auction.currentBid;');
    expect(serverSource).toContain('winner.inventory.properties.push(auction.propertyIndex);');
    expect(serverSource).toContain('fromPlayer.money -= offer.money;');
    expect(serverSource).toContain('toPlayer.money -= request.money;');
    expect(serverSource).toContain('toPlayer.inventory.properties.push(prop);');
    expect(serverSource).toContain('fromPlayer.inventory.properties.push(prop);');
    expect(serverSource).toContain('player.money -= rentResult.rentAmount;');
    expect(serverSource).toContain('rentResult.owner.money += rentResult.rentAmount;');
    expect(serverSource).toContain('player.money -= price;');
    expect(serverSource).toContain('player.inventory.properties.push(player.position);');
    expect(serverSource).toContain('io.to(roomName).emit("property-bought"');
    expect(serverSource).toContain('io.to(roomName).emit("rent-paid"');
    expect(serverSource).toContain('io.to(roomName).emit("trade-completed"');
    expect(serverSource).toContain('io.to(roomName).emit("auction-ended"');
    expect(serverSource).toContain('io.to(roomName).emit("move-result"');
  });

  it('keeps winner determination and game-ended winner effect flow intact', () => {
    expect(serverSource).toContain('endGame(roomName, winCheck.winner, "last-standing");');
    expect(gameLogicSource).toContain('export const resolveWinnerEffect');
    expect(gameLogicSource).toContain('effect: resolveWinnerEffect(winner)');
    expect(gameLogicSource).toContain('export const endGame');
  });
});
