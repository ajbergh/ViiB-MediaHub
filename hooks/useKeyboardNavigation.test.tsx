// @vitest-environment jsdom

/** Tests global shortcut guards so typing and browser chords stay untouched. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardNavigation } from './useKeyboardNavigation';
import { useStore } from '../store';

const render = async () => {
  const { createRoot } = await import('react-dom/client');
  const React = await import('react');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const Harness = () => { useKeyboardNavigation(); return null; };
  await React.act(async () => root.render(React.createElement(Harness)));
  return () => React.act(async () => root.unmount());
};

const press = async (init: KeyboardEventInit, target: EventTarget = window) => {
  const event = new KeyboardEvent('keydown', { key: '', bubbles: true, cancelable: true, ...init });
  await (await import('react')).act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};

let cleanup!: () => Promise<void>;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  useStore.setState({ currentSong: { id: 'a', title: 'A', artist: 'Artist', album: 'Album', duration: 120, url: '/audio/a', addedAt: 1 }, isPlaying: false, volume: 0.5, isQueueOpen: false, isEqOpen: false, isNowPlayingOpen: false });
});

afterEach(async () => {
  await cleanup?.();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('useKeyboardNavigation', () => {
  it('toggles playback with Space and skips tracks with Shift+Arrow', async () => {
    cleanup = await render();
    const togglePlay = vi.fn(); useStore.setState({ togglePlay });
    const nextSong = vi.fn(); useStore.setState({ nextSong });
    await press({ key: ' ' });
    expect(togglePlay).toHaveBeenCalledOnce();
    await press({ key: 'ArrowRight', shiftKey: true });
    expect(nextSong).toHaveBeenCalledOnce();
  });

  it('leaves browser chords such as Ctrl+R and Alt+Arrow untouched', async () => {
    cleanup = await render();
    const setVolume = vi.fn(); useStore.setState({ setVolume });
    const preventions: boolean[] = [];
    for (const init of [{ key: 'r', ctrlKey: true }, { key: 'ArrowUp', ctrlKey: true }, { key: 'ArrowLeft', altKey: true }]) {
      preventions.push((await press(init)).defaultPrevented);
    }
    expect(preventions).toEqual([false, false, false]);
    expect(setVolume).not.toHaveBeenCalled();
  });

  it('still allows Ctrl+I to open song info', async () => {
    cleanup = await render();
    const openSongInfoModal = vi.fn(); useStore.setState({ openSongInfoModal });
    await press({ key: 'i', ctrlKey: true });
    expect(openSongInfoModal).toHaveBeenCalledOnce();
  });

  it('does not hijack typing in inputs, but Escape blurs them', async () => {
    cleanup = await render();
    const togglePlay = vi.fn(); useStore.setState({ togglePlay });
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    const space = await press({ key: ' ' }, input);
    expect(space.defaultPrevented).toBe(false);
    expect(togglePlay).not.toHaveBeenCalled();
    await press({ key: 'Escape' }, input);
    expect(document.activeElement).not.toBe(input);
  });

  it('keeps arrow keys inside a focused listbox while Shift+Arrow still skips', async () => {
    cleanup = await render();
    const setVolume = vi.fn(); useStore.setState({ setVolume });
    const nextSong = vi.fn(); useStore.setState({ nextSong });
    const row = document.createElement('div');
    row.setAttribute('role', 'listbox');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    row.append(option);
    document.body.append(row);
    option.focus();
    await press({ key: 'ArrowUp' }, option);
    expect(setVolume).not.toHaveBeenCalled();
    await press({ key: 'ArrowRight', shiftKey: true }, option);
    expect(nextSong).toHaveBeenCalledOnce();
  });
});