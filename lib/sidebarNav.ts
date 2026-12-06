/**
 * ViiB MediaHub - Sidebar Navigation Configuration
 *
 * Single source of truth for the sidebar's groups, items, icons, and routes so
 * that the rendered `Sidebar`, the customization Settings tab, and persisted
 * `SidebarPreferences` all agree on ids and ordering.
 *
 * @module sidebarNav
 */

import {
  Music, Disc, Mic2, Tags, ListMusic, Headphones,
  Heart, Sparkles, Download, BarChart3, Copy, Settings,
} from 'lucide-react';
import { SpotifyIcon } from '../components/icons/SpotifyIcon';
import type { SidebarPreferences } from '../types';

export interface SidebarNavItem {
  id: string;
  to: string;
  label: string;
  icon: any;
  /** Items with a live badge (e.g. download count) render it in the sidebar. */
  badgeKey?: 'downloadCount';
}

export interface SidebarNavGroup {
  id: string;
  /** Heading shown when the sidebar is expanded. */
  label: string;
  items: SidebarNavItem[];
}

/** Canonical group and item definitions in their default order. */
export const SIDEBAR_NAV_GROUPS: SidebarNavGroup[] = [
  {
    id: 'browse',
    label: 'Your Library',
    items: [
      { id: 'songs', to: '/songs', label: 'Songs', icon: Music },
      { id: 'albums', to: '/albums', label: 'Albums', icon: Disc },
      { id: 'artists', to: '/artists', label: 'Artists', icon: Mic2 },
      { id: 'genres', to: '/genres', label: 'Genres', icon: Tags },
      { id: 'playlists', to: '/playlists', label: 'Playlists', icon: ListMusic },
      { id: 'podcasts', to: '/podcasts', label: 'Podcasts', icon: Headphones },
    ],
  },
  {
    id: 'collections',
    label: 'Collections',
    items: [
      { id: 'liked', to: '/liked', label: 'Liked Songs', icon: Heart },
      { id: 'liked-albums', to: '/liked-albums', label: 'Liked Albums', icon: Disc },
      { id: 'smart-playlists', to: '/smart-playlists', label: 'AI Smart Mix', icon: Sparkles },
    ],
  },
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      { id: 'spotify', to: '/spotify', label: 'Spotify', icon: SpotifyIcon },
      { id: 'downloads', to: '/downloads', label: 'Downloads', icon: Download, badgeKey: 'downloadCount' },
      { id: 'stats', to: '/stats', label: 'Stats', icon: BarChart3 },
      { id: 'duplicates', to: '/duplicates', label: 'Duplicates', icon: Copy },
      { id: 'settings', to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

export const DEFAULT_SIDEBAR_PREFERENCES: SidebarPreferences = {
  hiddenItems: [],
  groupOrder: SIDEBAR_NAV_GROUPS.map(group => group.id),
  itemOrder: Object.fromEntries(SIDEBAR_NAV_GROUPS.map(group => [group.id, group.items.map(item => item.id)])),
};

const groupIds = new Set(SIDEBAR_NAV_GROUPS.map(group => group.id));
const itemIds = new Set(SIDEBAR_NAV_GROUPS.flatMap(group => group.items.map(item => item.id)));

export function isKnownSidebarGroupId(id: string): boolean {
  return groupIds.has(id);
}

export function isKnownSidebarItemId(id: string): boolean {
  return itemIds.has(id);
}

/**
 * Merges stored preferences with canonical defaults, dropping unknown ids and
 * appending any items/groups missing from a partial order so nothing is lost.
 */
export function normalizeSidebarPreferences(
  preferences: Partial<SidebarPreferences> | null | undefined,
): SidebarPreferences {
  const hiddenItems = Array.isArray(preferences?.hiddenItems)
    ? preferences!.hiddenItems.filter(id => isKnownSidebarItemId(id))
    : [];

  const groupOrder = orderKnownIds(preferences?.groupOrder, SIDEBAR_NAV_GROUPS.map(group => group.id));

  const itemOrder: Record<string, string[]> = {};
  for (const group of SIDEBAR_NAV_GROUPS) {
    const canonical = group.items.map(item => item.id);
    itemOrder[group.id] = orderKnownIds(preferences?.itemOrder?.[group.id], canonical);
  }

  return { hiddenItems, groupOrder, itemOrder };
}

function orderKnownIds(candidate: unknown, canonical: string[]): string[] {
  const valid = Array.isArray(candidate)
    ? candidate.filter((id): id is string => typeof id === 'string' && canonical.includes(id))
    : [];
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const id of valid) {
    if (seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  for (const id of canonical) {
    if (!seen.has(id)) ordered.push(id);
  }
  return ordered;
}