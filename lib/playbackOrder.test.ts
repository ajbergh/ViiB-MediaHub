import { describe, expect, it, vi } from 'vitest';
import {
  appendToShuffleOrder,
  createShuffleOrder,
  insertIntoShuffleOrder,
  nextQueueIndex,
  previousQueueIndex,
  removeFromShuffleOrder,
  reorderShuffleOrder,
} from './playbackOrder';

describe('playbackOrder', () => {
  it('creates a permutation that starts with the current track', () => {
    const order = createShuffleOrder(5, 2);
    expect(order[0]).toBe(2);
    expect([...order].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('handles empty queues and out-of-range current indices', () => {
    expect(createShuffleOrder(0, -1)).toEqual([]);
    expect(nextQueueIndex({ length: 0, currentIndex: -1, shuffleOrder: null, repeatMode: 'all' })).toBeNull();
    expect(previousQueueIndex({ length: 0, currentIndex: -1, shuffleOrder: null })).toBeNull();
    expect(nextQueueIndex({ length: 3, currentIndex: -1, shuffleOrder: [2, 0, 1], repeatMode: 'off' })).toBe(2);
    expect(previousQueueIndex({ length: 3, currentIndex: -1, shuffleOrder: [2, 0, 1] })).toBe(1);
  });

  it('follows shuffle order and repeat modes', () => {
    const order = [0, 3, 1, 2];
    expect(nextQueueIndex({ length: 4, currentIndex: 0, shuffleOrder: order, repeatMode: 'off', automatic: true })).toBe(3);
    expect(nextQueueIndex({ length: 4, currentIndex: 2, shuffleOrder: order, repeatMode: 'off', automatic: true })).toBeNull();
    expect(nextQueueIndex({ length: 4, currentIndex: 2, shuffleOrder: order, repeatMode: 'all', automatic: true })).toBe(0);
    expect(nextQueueIndex({ length: 4, currentIndex: 1, shuffleOrder: order, repeatMode: 'one', automatic: true })).toBe(1);
    // Manual next advances even in repeat-one mode, wrapping at the end.
    expect(nextQueueIndex({ length: 4, currentIndex: 1, shuffleOrder: order, repeatMode: 'one', automatic: false })).toBe(2);
    expect(nextQueueIndex({ length: 4, currentIndex: 2, shuffleOrder: order, repeatMode: 'one', automatic: false })).toBe(0);
  });

  it('walks backwards through shuffle order and wraps', () => {
    const order = [0, 3, 1, 2];
    expect(previousQueueIndex({ length: 4, currentIndex: 1, shuffleOrder: order })).toBe(3);
    expect(previousQueueIndex({ length: 4, currentIndex: 0, shuffleOrder: order })).toBe(2);
  });

  it('remaps shuffle indices across queue edits', () => {
    expect(removeFromShuffleOrder([0, 3, 1, 2], 1)).toEqual([0, 2, 1]);
    expect(reorderShuffleOrder([0, 2, 1, 3], 0, 3)).toEqual([3, 1, 0, 2]);
    expect(appendToShuffleOrder([0, 2, 1], 3, 2)).toEqual([0, 2, 1, 3, 4]);
    // Inserting two tracks after the current queue index keeps them next in play order.
    expect(insertIntoShuffleOrder([0, 2, 1], 0, 1, 2)).toEqual([0, 1, 2, 4, 3]);
  });

  it('uses random ordering for the remaining tracks', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(createShuffleOrder(4, 1)).toEqual([1, 2, 3, 0]);
    random.mockRestore();
  });
});
