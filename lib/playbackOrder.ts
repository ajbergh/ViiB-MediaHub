/**
 * Pure queue playback-order helpers for shuffle and repeat modes.
 * Queue order remains canonical; shuffle only changes the order indices are played.
 */

export type RepeatMode = 'off' | 'all' | 'one';

export function createShuffleOrder(length: number, currentIndex: number): number[] {
    if (length <= 0) return [];
    const currentValid = currentIndex >= 0 && currentIndex < length;
    const others = Array.from({ length }, (_, index) => index).filter(index => index !== currentIndex);
    for (let i = others.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [others[i], others[j]] = [others[j], others[i]];
    }
    return currentValid ? [currentIndex, ...others] : others;
}

export function getPlaybackOrder(length: number, shuffleOrder: number[] | null): number[] {
    if (length <= 0) return [];
    if (shuffleOrder && shuffleOrder.length === length) return shuffleOrder;
    return Array.from({ length }, (_, index) => index);
}

export function nextQueueIndex(options: {
    length: number;
    currentIndex: number;
    shuffleOrder: number[] | null;
    repeatMode: RepeatMode;
    automatic?: boolean;
}): number | null {
    const { length, currentIndex, shuffleOrder, repeatMode, automatic = false } = options;
    if (length <= 0 || currentIndex >= length) return null;
    const order = getPlaybackOrder(length, shuffleOrder);
    // No current selection (for example after retiring Spotify playback) starts the queue.
    if (currentIndex < 0) return order[0];
    if (automatic && repeatMode === 'one') return currentIndex;

    const position = order.indexOf(currentIndex);
    if (position >= 0 && position < order.length - 1) return order[position + 1];
    // Manual "next" in repeat-one still advances; both repeat modes wrap.
    return repeatMode !== 'off' ? order[0] : null;
}

export function previousQueueIndex(options: {
    length: number;
    currentIndex: number;
    shuffleOrder: number[] | null;
}): number | null {
    const { length, currentIndex, shuffleOrder } = options;
    if (length <= 0 || currentIndex >= length) return null;
    const order = getPlaybackOrder(length, shuffleOrder);
    if (currentIndex < 0) return order[order.length - 1];
    const position = order.indexOf(currentIndex);
    if (position > 0) return order[position - 1];
    return order[order.length - 1];
}

export function removeFromShuffleOrder(order: number[], removedIndex: number): number[] {
    return order
        .filter(index => index !== removedIndex)
        .map(index => (index > removedIndex ? index - 1 : index));
}

export function reorderShuffleOrder(order: number[], fromIndex: number, toIndex: number): number[] {
    const mapIndex = (index: number) => {
        if (index === fromIndex) return toIndex;
        if (fromIndex < toIndex && index > fromIndex && index <= toIndex) return index - 1;
        if (fromIndex > toIndex && index >= toIndex && index < fromIndex) return index + 1;
        return index;
    };
    return order.map(mapIndex);
}

export function appendToShuffleOrder(order: number[], oldLength: number, count: number): number[] {
    return [...order, ...Array.from({ length: count }, (_, i) => oldLength + i)];
}

export function insertIntoShuffleOrder(
    order: number[],
    currentIndex: number,
    insertIndex: number,
    count: number,
): number[] {
    const shifted = order.map(index => (index >= insertIndex ? index + count : index));
    const inserted = Array.from({ length: count }, (_, i) => insertIndex + i);
    const currentPosition = shifted.indexOf(currentIndex);
    if (currentPosition < 0) {
        return currentIndex < 0 ? [...inserted, ...shifted] : [...shifted, ...inserted];
    }
    return [
        ...shifted.slice(0, currentPosition + 1),
        ...inserted,
        ...shifted.slice(currentPosition + 1),
    ];
}
