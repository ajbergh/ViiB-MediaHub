/** Displays duplicate catalog groups and manages ignored matches. */

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { api, DuplicateGroup } from '../services/api';
import { useStore } from '../store';
import { Page, PageHeader } from '../components/ui/Page';
import { Button } from '../components/ui/Button';

export const Duplicates: React.FC = () => {
  const refreshLibrary = useStore(state => state.refreshLibrary);
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [ignored, setIgnored] = useState<DuplicateGroup['songs']>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busySongId, setBusySongId] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      const [duplicateGroups, ignoredSongs] = await Promise.all([
        api.getDuplicateGroups(),
        api.getIgnoredSongs(),
      ]);
      setGroups(duplicateGroups);
      setIgnored(ignoredSongs);
      setLastChecked(Date.now());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load duplicate information');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const setIgnoredState = async (songId: string, value: boolean) => {
    setBusySongId(songId);
    setActionError(null);
    try {
      await api.setDuplicateIgnored(songId, value);
      await Promise.all([load(), refreshLibrary()]);
    } catch (updateError) {
      setActionError(updateError instanceof Error ? updateError.message : 'Unable to update duplicate visibility');
    } finally {
      setBusySongId(null);
    }
  };

  return (
    <Page>
      <PageHeader
        heading="Duplicate Manager"
        actions={<Button variant="secondary" leftIcon={<RefreshCw size={16} />} onClick={() => void load()}>Refresh</Button>}
      />
      <p className="mb-2 text-sm text-text-secondary">
        Hide redundant library copies without deleting source files or losing their persisted metadata.
      </p>
      <p className="mb-6 text-xs text-text-subtle">
        Copies are grouped by their stable content fingerprint, not just matching titles or filenames.
        {lastChecked ? ` Last checked ${new Date(lastChecked).toLocaleTimeString()}.` : ''}
      </p>
      {actionError && (
        <div role="alert" className="mb-4 rounded-lg border border-error/30 bg-error/10 p-3 text-sm text-error">{actionError}</div>
      )}

      {error ? (
        <div className="rounded-xl border border-error/30 bg-error/10 p-4 text-sm text-error">{error}</div>
      ) : loading ? (
        <div role="status" className="rounded-xl border border-surface-border bg-surface-2 p-6 text-text-secondary">Scanning duplicate fingerprints…</div>
      ) : groups.length === 0 ? (
        <div className="rounded-xl border border-surface-border bg-surface-2 p-8">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-brand/10">
            <Copy className="text-brand" size={28} />
          </div>
          <h2 className="text-center font-semibold text-text-main">No active duplicates found</h2>
          <p className="mx-auto mt-2 max-w-xl text-center text-sm text-text-secondary">
            Every loaded track currently has a unique fingerprint. If you add duplicate files later, refresh this page or rescan your library, then choose which copy to hide or restore.
          </p>
          <div className="mx-auto mt-6 grid max-w-2xl gap-3 sm:grid-cols-3 text-left">
            <div className="rounded-lg border border-surface-border bg-surface-1 p-3">
              <p className="text-xs font-semibold text-text-main">1 · Fingerprint</p>
              <p className="mt-1 text-xs text-text-secondary">File contents are hashed for comparison.</p>
            </div>
            <div className="rounded-lg border border-surface-border bg-surface-1 p-3">
              <p className="text-xs font-semibold text-text-main">2 · Review copies</p>
              <p className="mt-1 text-xs text-text-secondary">A suggested copy is kept for each group.</p>
            </div>
            <div className="rounded-lg border border-surface-border bg-surface-1 p-3">
              <p className="text-xs font-semibold text-text-main">3 · Hide or restore</p>
              <p className="mt-1 text-xs text-text-secondary">Hidden copies remain reversible and never delete files.</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map(group => (
            <section key={group.fileHash} className="rounded-xl border border-surface-border bg-surface-2 p-5">
              <h2 className="mb-4 font-semibold text-text-main">{group.songs.length} identical copies</h2>
              <div className="space-y-3">
                {group.songs.map((song, index) => (
                  <div key={song.id} className="flex flex-wrap items-center gap-3 sm:gap-4 rounded-lg bg-surface-1 p-3">
                    <div className="min-w-[180px] flex-1">
                      <div className="truncate font-medium text-text-main">{song.title}</div>
                      <div className="truncate text-sm text-text-secondary">{song.artist} · {song.album}</div>
                      <div className="truncate text-xs text-text-subtle" title={song.filePath}>{song.filePath}</div>
                    </div>
                    {index === 0 ? (
                      <span className="shrink-0 rounded-full bg-brand/15 px-3 py-1 text-xs font-semibold text-brand">Suggested keep</span>
                    ) : (
                      <Button variant="secondary" size="sm" disabled={busySongId === song.id} leftIcon={<EyeOff size={15} />} onClick={() => void setIgnoredState(song.id, true)}>
                        {busySongId === song.id ? 'Hiding…' : 'Hide copy'}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {!loading && !error && ignored.length === 0 && groups.length === 0 && (
        <p className="mt-4 text-xs text-text-subtle">No hidden duplicate copies. Any hidden copies you create will appear here with a Restore action.</p>
      )}
      {ignored.length > 0 && (
        <section className="mt-8 rounded-xl border border-surface-border bg-surface-2 p-5">
          <h2 className="mb-4 font-semibold text-text-main">Hidden duplicate copies</h2>
          <div className="space-y-3">
            {ignored.map(song => (
              <div key={song.id} className="flex flex-wrap items-center gap-3 sm:gap-4 rounded-lg bg-surface-1 p-3">
                <div className="min-w-[180px] flex-1">
                  <div className="truncate font-medium text-text-main">{song.title}</div>
                  <div className="truncate text-sm text-text-secondary">{song.artist} · {song.album}</div>
                </div>
                <Button variant="secondary" size="sm" disabled={busySongId === song.id} leftIcon={<Eye size={15} />} onClick={() => void setIgnoredState(song.id, false)}>
                  {busySongId === song.id ? 'Restoring…' : 'Restore'}
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}
    </Page>
  );
};
