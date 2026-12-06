/**
 * ViiB MediaHub - Sidebar Navigation Settings
 *
 * Lets users hide individual sidebar items, reorder items within a group, and
 * reorder the groups themselves. Changes apply immediately and persist through
 * the Zustand `sidebarPreferences` slice.
 *
 * @module SidebarNavigationSettings
 */

import React from 'react';
import { Eye, EyeOff, ArrowUp, ArrowDown, RotateCcw } from 'lucide-react';
import { useStore } from '../store';
import { Button } from './ui/Button';
import {
  SIDEBAR_NAV_GROUPS,
  DEFAULT_SIDEBAR_PREFERENCES,
  normalizeSidebarPreferences,
} from '../lib/sidebarNav';

export const SidebarNavigationSettings: React.FC = () => {
  const sidebarPreferences = useStore(state => state.sidebarPreferences);
  const setSidebarPreferences = useStore(state => state.setSidebarPreferences);
  const resetSidebarPreferences = useStore(state => state.resetSidebarPreferences);

  const prefs = normalizeSidebarPreferences(sidebarPreferences);
  const hidden = new Set(prefs.hiddenItems);

  const update = (next: typeof prefs) => setSidebarPreferences(next);

  const toggleItem = (itemId: string) => {
    const nextHidden = new Set(hidden);
    if (nextHidden.has(itemId)) nextHidden.delete(itemId);
    else nextHidden.add(itemId);
    update({ ...prefs, hiddenItems: [...nextHidden] });
  };

  const moveItem = (groupId: string, index: number, direction: -1 | 1) => {
    const order = [...(prefs.itemOrder[groupId] ?? [])];
    const target = index + direction;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    update({ ...prefs, itemOrder: { ...prefs.itemOrder, [groupId]: order } });
  };

  const moveGroup = (index: number, direction: -1 | 1) => {
    const order = [...prefs.groupOrder];
    const target = index + direction;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    update({ ...prefs, groupOrder: order });
  };

  const isDefault =
    prefs.hiddenItems.length === 0 &&
    prefs.groupOrder.every((id, i) => id === DEFAULT_SIDEBAR_PREFERENCES.groupOrder[i]) &&
    SIDEBAR_NAV_GROUPS.every(group =>
      (prefs.itemOrder[group.id] ?? []).every((id, i) => id === DEFAULT_SIDEBAR_PREFERENCES.itemOrder[group.id][i]),
    );

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
        <div className="flex items-start justify-between gap-4 mb-1">
          <div>
            <h2 className="text-lg font-bold text-text-main">Sidebar Navigation</h2>
            <p className="text-sm text-text-secondary mt-1">
              Hide menu items you don&apos;t use, reorder items within a section, or reorder the
              sections themselves. Changes apply immediately.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => resetSidebarPreferences()}
            disabled={isDefault}
            className="shrink-0"
          >
            <RotateCcw size={14} className="mr-1.5" aria-hidden="true" />
            Reset to default
          </Button>
        </div>
      </section>

      {prefs.groupOrder.map((groupId, groupIndex) => {
        const group = SIDEBAR_NAV_GROUPS.find(g => g.id === groupId);
        if (!group) return null;
        const itemOrder = prefs.itemOrder[groupId] ?? group.items.map(item => item.id);
        return (
          <section key={groupId} className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h3 className="text-sm font-bold uppercase tracking-wider text-text-subtle">
                {group.label}
              </h3>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => moveGroup(groupIndex, -1)}
                  disabled={groupIndex === 0}
                  aria-label={`Move ${group.label} section up`}
                  className="p-1 rounded-md text-text-secondary hover:text-text-main hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ArrowUp size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => moveGroup(groupIndex, 1)}
                  disabled={groupIndex === prefs.groupOrder.length - 1}
                  aria-label={`Move ${group.label} section down`}
                  className="p-1 rounded-md text-text-secondary hover:text-text-main hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ArrowDown size={15} aria-hidden="true" />
                </button>
              </div>
            </div>

            <ul className="space-y-1.5">
              {itemOrder.map((itemId, itemIndex) => {
                const item = group.items.find(i => i.id === itemId);
                if (!item) return null;
                const Icon = item.icon;
                const isHidden = hidden.has(itemId);
                return (
                  <li
                    key={itemId}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${
                      isHidden
                        ? 'border-surface-border bg-surface-1/50 opacity-60'
                        : 'border-surface-border bg-surface-1'
                    }`}
                  >
                    <Icon size={18} className="text-text-secondary shrink-0" aria-hidden="true" />
                    <span className="flex-1 text-sm text-text-main truncate">{item.label}</span>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => moveItem(groupId, itemIndex, -1)}
                        disabled={itemIndex === 0}
                        aria-label={`Move ${item.label} up`}
                        className="p-1 rounded-md text-text-secondary hover:text-text-main hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ArrowUp size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(groupId, itemIndex, 1)}
                        disabled={itemIndex === itemOrder.length - 1}
                        aria-label={`Move ${item.label} down`}
                        className="p-1 rounded-md text-text-secondary hover:text-text-main hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ArrowDown size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleItem(itemId)}
                        aria-pressed={!isHidden}
                        aria-label={isHidden ? `Show ${item.label}` : `Hide ${item.label}`}
                        className="p-1 rounded-md text-text-secondary hover:text-text-main hover:bg-surface-hover"
                      >
                        {isHidden ? (
                          <EyeOff size={15} aria-hidden="true" />
                        ) : (
                          <Eye size={15} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
};