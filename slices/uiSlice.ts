/**
 * ViiB MediaHub - UI State Slice
 * 
 * Zustand slice managing UI state and user interactions.
 * 
 * State:
 * - isQueueOpen: Queue panel visibility
 * - isNowPlayingOpen: Full-screen now playing view
 * - showSmartMixes: Smart mix section visibility on home
 * - homeLayoutVariant: Selected Home screen redesign layout
 * - hasCompletedSetup: First-launch wizard completion flag
 * - isPartyMode: Fullscreen immersive mode with minimal UI
 * - isSkinnyMode: Compact window player with optional native pinning
 * - logs: Application log entries for debugging
 * - toasts: User-visible toast notifications (success, error, info, warning)
 * - contextMenu: Right-click menu state and position
 * - confirmDialog: Modal confirmation dialog state
 * 
 * Toast System:
 * - showToast({ type, message, duration?, action? }): Display notification
 * - dismissToast(id): Manually dismiss a toast
 * - Auto-dismisses after duration (default 4s), max 5 toasts displayed
 * 
 * Party Mode:
 * - Immersive fullscreen with minimal UI (just album art, visualizers, track info)
 * - Toggles native fullscreen in Wails or browser Fullscreen API
 * 
 * @module uiSlice
 */

import { StateCreator } from 'zustand';
import { AppState, UISlice } from './types';
import { enterFullscreen, exitFullscreen } from '../services/fullscreenService';
import { DEFAULT_SIDEBAR_PREFERENCES, normalizeSidebarPreferences } from '../lib/sidebarNav';

export const createUISlice: StateCreator<AppState, [], [], UISlice> = (set, get) => ({
  isQueueOpen: false,
  isNowPlayingOpen: false,
  showSmartMixes: true,
  homeLayoutVariant: 'shelves',
  sidebarPreferences: DEFAULT_SIDEBAR_PREFERENCES,
  hasCompletedSetup: false,
  isPartyMode: false,
  isSkinnyMode: false,
  isSkinnyAlwaysOnTop: false,
  windowCloseAction: 'hide',
  logs: [],
  toasts: [],
  contextMenu: {
    isOpen: false,
    x: 0,
    y: 0,
    type: null,
    data: null,
  },
  confirmDialog: null,
  songInfoModalSong: null,
  
  // Local search persistence
  localSearchQuery: '',
  localSearchTab: 'all',

  setQueueOpen: (isOpen) => set({ isQueueOpen: isOpen }),
  setNowPlayingOpen: (isOpen) => {
    const { isPartyMode, setPartyMode } = get();
    if (!isOpen && isPartyMode) setPartyMode(false);
    set(state => isOpen && !state.isNowPlayingOpen
      ? { isNowPlayingOpen: true, milkdropSettings: { ...state.milkdropSettings, currentPreset: null } }
      : { isNowPlayingOpen: isOpen });
  },
  setShowSmartMixes: (show) => set({ showSmartMixes: show }),
  setHomeLayoutVariant: (variant) => set({ homeLayoutVariant: variant }),
  setSidebarPreferences: (preferences) => set({ sidebarPreferences: normalizeSidebarPreferences(preferences) }),
  resetSidebarPreferences: () => set({ sidebarPreferences: DEFAULT_SIDEBAR_PREFERENCES }),
  setHasCompletedSetup: (completed) => set({ hasCompletedSetup: completed }),
  
  setPartyMode: (enabled) => {
    if (enabled) {
      enterFullscreen();
    } else {
      exitFullscreen();
    }
    set({ isPartyMode: enabled, partySceneLocked: false });
  },
  
  togglePartyMode: () => {
    const { isPartyMode, setPartyMode } = get();
    setPartyMode(!isPartyMode);
  },

  setSkinnyMode: (enabled) => set((state) => ({
    isSkinnyMode: enabled,
    // Pinning is meaningful only for the compact player. Leaving skinny mode
    // always releases the native always-on-top flag.
    isSkinnyAlwaysOnTop: enabled ? state.isSkinnyAlwaysOnTop : false,
  })),

  setSkinnyAlwaysOnTop: (enabled) => set((state) => ({
    isSkinnyAlwaysOnTop: state.isSkinnyMode ? enabled : false,
  })),

  setWindowCloseAction: (action) => set({ windowCloseAction: action }),
  
  // Local search persistence
  setLocalSearchQuery: (query) => set({ localSearchQuery: query }),
  setLocalSearchTab: (tab) => set({ localSearchTab: tab }),

  openContextMenu: (e, type, data) => {
    e.preventDefault();
    e.stopPropagation();
    set({ contextMenu: { isOpen: true, x: e.clientX, y: e.clientY, type, data } });
  },

  closeContextMenu: () => set((state) => ({ 
    contextMenu: { ...state.contextMenu, isOpen: false } 
  })),

  showConfirmDialog: (config) => set({ confirmDialog: config }),
  closeConfirmDialog: () => set({ confirmDialog: null }),

  openSongInfoModal: (song) => set({ songInfoModalSong: song }),
  closeSongInfoModal: () => set({ songInfoModalSong: null }),

  showToast: (toast) => set((state) => ({
    toasts: [...state.toasts, { ...toast, id: crypto.randomUUID() }].slice(-5) // Max 5 toasts
  })),
  
  dismissToast: (id) => set((state) => ({
    toasts: state.toasts.filter(t => t.id !== id)
  })),

  addLog: (level, message, details) => set((state) => ({
      logs: [{
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          level,
          message,
          details: details ? JSON.parse(JSON.stringify(details)) : undefined
      }, ...state.logs].slice(0, 100)
  })),
  clearLogs: () => set({ logs: [] }),
});
