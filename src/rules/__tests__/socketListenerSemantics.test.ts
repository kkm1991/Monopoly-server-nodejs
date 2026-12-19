import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';

// H-04 root cause. socket.io registers listeners on the plain Node EventEmitter
// (`StrictEventEmitter.on` -> `super.on`) and dispatches inbound events through it
// (`dispatch()` -> `super.emitUntyped`), neither of which de-duplicates. Registering
// `declare-bankruptcy` twice therefore ran both bodies on every emit: money moved
// twice and `player-bankrupt` fired twice.
const socketIoSource = readFileSync(resolve('node_modules/socket.io/dist/socket.js'), 'utf8');
const typedEventsSource = readFileSync(resolve('node_modules/socket.io/dist/typed-events.js'), 'utf8');

describe('socket.io keeps duplicate listeners (H-04 root cause)', () => {
  it('dispatches inbound events through the base EventEmitter', () => {
    expect(socketIoSource.includes('super.emitUntyped.apply(this, event)')).toBe(true);
  });

  it('registers listeners by delegating to the base EventEmitter', () => {
    expect(typedEventsSource.includes('return super.on(ev, listener)')).toBe(true);
  });

  it('shows that the base EventEmitter appends instead of replacing', () => {
    const emitter = new EventEmitter();
    const calls: string[] = [];

    emitter.on('declare-bankruptcy', () => calls.push('first'));
    emitter.on('declare-bankruptcy', () => calls.push('second'));
    emitter.emit('declare-bankruptcy');

    expect(calls).toEqual(['first', 'second']);
  });
});