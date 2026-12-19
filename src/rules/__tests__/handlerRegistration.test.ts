import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const serverSource = readFileSync(resolve(here, '../../../server.ts'), 'utf8');

const countRegistrations = (event: string) => {
  const pattern = new RegExp('socket\\s*\\n?\\s*\\.on\\(\\s*["\']' + event + '["\']', 'g');
  return (serverSource.match(pattern) ?? []).length;
};

/** Source slice for one handler, from its registration to the next `socket.on(`. */
const handlerBody = (event: string): string => {
  const start = serverSource.search(new RegExp('socket\\s*\\n?\\s*\\.on\\\(\\s*["\']' + event + '["\']'));
  if (start < 0) return '';
  const rest = serverSource.slice(start + 1);
  const nextOffset = rest.search(/socket\s*\.on\(/);
  return nextOffset < 0 ? rest : rest.slice(0, nextOffset);
};

describe('socket registration uniqueness (H-04)', () => {
  // socket.io keeps every listener for an event, so a duplicate registration means
  // the body runs twice per emit. These tests fail if one is ever re-introduced.
  it('registers declare-bankruptcy exactly once', () => {
    expect(countRegistrations('declare-bankruptcy')).toBe(1);
  });

  it('registers jail-card-decision exactly once', () => {
    expect(countRegistrations('jail-card-decision')).toBe(1);
  });

  it('keeps the bankruptcy handler that settles the debt through the shared helper', () => {
    const body = handlerBody('declare-bankruptcy');
    expect(body.includes('settleBankruptcy(player.money, debtAmount)')).toBe(true);
    expect(body.includes('returnAssetsToBank(roomName, player)')).toBe(true);
    // The removed duplicate logged and emitted with this wording; it must not return.
    expect(body.includes('declared BANKRUPTCY')).toBe(false);
  });

  it('keeps the jail handler that belongs to the jail prompt flow', () => {
    const body = handlerBody('jail-card-decision');
    expect(body.includes('!player.pendingJailDecision')).toBe(true);
    expect(body.includes('pendingJailDecision = false')).toBe(true);
    // The removed duplicate emitted this English toast; the survivor uses Burmese text.
    expect(body.includes('used a Get Out of Jail Free card!')).toBe(false);
  });
});

describe('assets return happens once per elimination (H-04)', () => {
  it('declares bankruptcy exactly one assets-return call', () => {
    const body = handlerBody('declare-bankruptcy');
    const calls = body.match(/returnAssetsToBank\(roomName, player\)/g) ?? [];
    expect(calls).toHaveLength(1);
  });

  it('emits player-bankrupt exactly once per declaration', () => {
    const body = handlerBody('declare-bankruptcy');
    const emits = body.match(/"player-bankrupt"/g) ?? [];
    expect(emits).toHaveLength(1);
  });
});