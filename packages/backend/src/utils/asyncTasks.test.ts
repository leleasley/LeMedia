import { describe, expect, it } from 'vitest';
import { KeyedSerialQueue, waitAtMost } from './asyncTasks.js';

const defer = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
};

describe('KeyedSerialQueue', () => {
  it('runs tasks strictly one at a time in order', async () => {
    const queue = new KeyedSerialQueue();
    const events: string[] = [];
    const gates = [defer(), defer(), defer()];
    ['a', 'b', 'c'].forEach((key, i) => {
      queue.enqueue(key, async () => {
        events.push(`start:${key}`);
        await gates[i].promise;
        events.push(`end:${key}`);
      });
    });
    expect(events).toEqual(['start:a']);
    gates[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(['start:a', 'end:a', 'start:b']);
    gates[1].resolve();
    gates[2].resolve();
    await queue.whenIdle();
    expect(events).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
  });

  it('dedupes a key while it is queued or running, then allows it again afterwards', async () => {
    const queue = new KeyedSerialQueue();
    let runs = 0;
    const gate = defer();
    expect(queue.enqueue('movie:1:en', async () => { runs += 1; await gate.promise; })).toBe(true);
    expect(queue.enqueue('movie:1:en', async () => { runs += 1; })).toBe(false);
    gate.resolve();
    await queue.whenIdle();
    expect(runs).toBe(1);
    expect(queue.enqueue('movie:1:en', async () => { runs += 1; })).toBe(true);
    await queue.whenIdle();
    expect(runs).toBe(2);
  });

  it('keeps draining after a task throws', async () => {
    const queue = new KeyedSerialQueue();
    const seen: string[] = [];
    queue.enqueue('bad', async () => { throw new Error('boom'); });
    queue.enqueue('good', async () => { seen.push('good'); });
    await queue.whenIdle();
    expect(seen).toEqual(['good']);
  });

  it('refuses work beyond maxPending queued tasks', async () => {
    const queue = new KeyedSerialQueue(2);
    const gate = defer();
    expect(queue.enqueue('a', async () => { await gate.promise; })).toBe(true);
    expect(queue.enqueue('b', async () => {})).toBe(true);
    expect(queue.enqueue('c', async () => {})).toBe(true);
    expect(queue.enqueue('d', async () => {})).toBe(false);
    gate.resolve();
    await queue.whenIdle();
  });
});

describe('waitAtMost', () => {
  it('returns the value when the promise resolves in time', async () => {
    await expect(waitAtMost(Promise.resolve(42), 50)).resolves.toBe(42);
  });

  it('returns null once the deadline passes', async () => {
    const pending = new Promise<number>(() => {});
    await expect(waitAtMost(pending, 10)).resolves.toBeNull();
  });

  it('returns null immediately for an already-expired budget and swallows late rejection', async () => {
    let rejected: Promise<number>;
    rejected = Promise.reject(new Error('late'));
    await expect(waitAtMost(rejected, 0)).resolves.toBeNull();
  });

  it('returns null when the promise rejects', async () => {
    await expect(waitAtMost(Promise.reject(new Error('boom')), 50)).resolves.toBeNull();
  });
});
