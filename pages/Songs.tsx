/**
 * ViiB MediaHub - Songs Page
 * 
 * Displays the complete song library with virtualized scrolling for performance.
 * 
 * Features:
 * - Virtualized list using react-virtuoso for large libraries
 * - Multiple sort options (title, artist, album, duration, plays)
 * - Search/filter functionality
 * - Header with play all button
 * - Context menu support for each song
 * - Empty state for new users
 * - Loading skeleton during initial load
 * 
 * @module Songs
 */

import React, { useState, useEffect, useMemo, useRef, useCallback, useDeferredValue } from 'react';
import { useStore, useAlbumCovers } from '../store';
import { Play, Clock, MoreHorizontal, Search, ChevronDown, ArrowUpDown, FolderPlus, Info, Columns3 } from 'lucide-react';
import { formatTime, generateGradient } from '../utils';
import { ContextMenuType, Song } from '../types';
import { Virtuoso, Components } from 'react-virtuoso';
import { EmptyLibrary } from '../components/EmptyState';
import { SkeletonTrackList } from '../components/Skeleton';
import { useNavigate } from 'react-router';
import { LikeButton } from '../components/LikeButton';
import { TextInput } from '../components/ui/TextInput';
import { Button } from '../components/ui/Button';
import { Menu, MenuItem } from '../components/ui/Menu';
import { ListHeader, PageHeader } from '../components/ui/Page';
import { SongColumnMenu } from '../components/SongColumnMenu';
import { SONG_COLUMNS, SongColumnId, SONG_COLUMNS_STORAGE_KEY, loadSongColumns, songColumnValue } from '../lib/songColumns';
import { getCamelotColor } from '../lib/camelotColors';
import { useAnalysisFeatures } from '../hooks/useAnalysisFeatures';
import { coverThumbnailUrl } from '../lib/artwork';
import { sortByTextKey } from '../lib/libraryIndex';

const songGridClass = 'grid grid-cols-[36px_minmax(0,1fr)_52px_36px] md:grid-cols-[var(--song-columns)] md:min-w-[var(--song-min-width)] gap-2 md:gap-4';

const CENTERED_SONG_COLUMNS: ReadonlySet<SongColumnId> = new Set([
  'plays',
  'duration',
  'bpm',
  'key',
  'camelot',
  'year',
  'mood',
  'energy',
  'trackNumber',
  'discNumber',
  'added',
  'lastPlayed',
  'source',
]);

type SongSortOption = 'recent' | 'title-asc' | 'title-desc' | 'artist-asc' | 'artist-desc' | 'album-asc' | 'album-desc' | 'duration-asc' | 'duration-desc' | 'plays-desc';

const sortLabels: Record<SongSortOption, string> = {
  'recent': 'Recently Added',
  'title-asc': 'Title (A-Z)',
  'title-desc': 'Title (Z-A)',
  'artist-asc': 'Artist (A-Z)',
  'artist-desc': 'Artist (Z-A)',
  'album-asc': 'Album (A-Z)',
  'album-desc': 'Album (Z-A)',
  'duration-asc': 'Duration (Short)',
  'duration-desc': 'Duration (Long)',
  'plays-desc': 'Most Played',
};

// Context interface for the Virtuoso list
interface SongsContext {
    filter: string;
    setFilter: (val: string) => void;
    sortBy: SongSortOption;
    setSortBy: (val: SongSortOption) => void;
    columns: SongColumnId[];
    setColumns: (columns: SongColumnId[]) => void;
    showSortMenu: boolean;
    setShowSortMenu: (val: boolean) => void;
}

// Define Header outside to maintain stability
const SongsHeader: React.FC<{ context?: SongsContext }> = ({ context }) => {
    // Safety check for context
    const { filter, setFilter, sortBy, setSortBy, showSortMenu, setShowSortMenu, columns, setColumns } = context || {
        columns: loadSongColumns(),
        setColumns: () => {},
        filter: '', 
        setFilter: () => {}, 
        sortBy: 'recent' as SongSortOption, 
        setSortBy: () => {},
        showSortMenu: false,
        setShowSortMenu: () => {}
    };

    const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
    const returnFocus = useRef<HTMLElement | null>(null);
    const closeColumns = useCallback(() => { setMenuPosition(null); returnFocus.current?.focus({ preventScroll: true }); }, []);
    const openColumns = (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault(); event.stopPropagation();
      returnFocus.current = event.currentTarget;
      setShowSortMenu(false);
      const rect = event.currentTarget.getBoundingClientRect();
      setMenuPosition(event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom + 4 });
    };
    return (
      <ListHeader>
            <PageHeader heading="Songs" actions={
                <div className="flex flex-wrap items-center gap-3 min-w-0 w-full md:w-auto">
                    <Button variant="secondary" size="sm" aria-label="Choose track columns" title="Choose columns (or right-click the header)" aria-haspopup="menu" aria-expanded={menuPosition !== null} onClick={openColumns} className="rounded-full min-h-[32px]" leftIcon={<Columns3 size={15} />}>Columns</Button>
                    {/* Sort Dropdown */}
                    <div className="relative">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowSortMenu(!showSortMenu)}
                className="rounded-full whitespace-nowrap min-h-[32px]"
                leftIcon={<ArrowUpDown size={15} className="text-text-secondary" aria-hidden="true" />}
                rightIcon={<ChevronDown size={15} className={`text-text-secondary transition-transform ${showSortMenu ? 'rotate-180' : ''}`} aria-hidden="true" />}
                aria-haspopup="menu"
                aria-expanded={showSortMenu}
                aria-label="Sort songs"
              >
                <span className="hidden sm:inline">{sortLabels[sortBy]}</span>
              </Button>
                        
                        {showSortMenu && (
                            <>
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  aria-label="Close sort menu"
                                  className="fixed inset-0 z-40"
                                  onClick={() => setShowSortMenu(false)}
                                />
                            <Menu
                              className="absolute right-0 top-full mt-2 z-50 min-w-[180px]"
                              onRequestClose={() => setShowSortMenu(false)}
                            >
                              {(Object.keys(sortLabels) as SongSortOption[]).map((option) => (
                                <MenuItem
                                  key={option}
                                  onClick={() => { setSortBy(option); setShowSortMenu(false); }}
                                  active={sortBy === option}
                                >
                                  {sortLabels[option]}
                                </MenuItem>
                              ))}
                            </Menu>
                            </>
                        )}
                    </div>

                    {/* Search Input */}
                    <div className="w-full md:w-72">
                      <TextInput
                        leftIcon={<Search size={16} className="text-text-secondary" aria-hidden="true" />}
                        type="text"
                        placeholder="Search in songs"
                        aria-label="Search songs"
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        className="h-9 rounded-full"
                      />
                    </div>
                </div>
            } />

            {/* Header and rows share the same column order and widths. */}
            <div tabIndex={0} aria-label="Track column header" onContextMenu={openColumns}
              onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); returnFocus.current = event.currentTarget; const rect = event.currentTarget.getBoundingClientRect(); setMenuPosition({ x: rect.left, y: rect.bottom }); } }}
              className={`${songGridClass} bg-surface-1 sticky top-0 z-10 border-b border-surface-border px-4 py-2 text-text-subtle text-xs uppercase tracking-wider font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand`}>
                <div className="text-center">#</div>
                <div>Title</div>
                {SONG_COLUMNS.filter(column => columns.includes(column.id)).map(column => {
                  const isCentered = CENTERED_SONG_COLUMNS.has(column.id);
                  return (
                    <div
                      key={column.id}
                      data-column={column.id}
                      className={`hidden md:flex items-center truncate ${isCentered ? 'justify-center text-center' : ''}`}
                    >
                      {column.id === 'duration' ? (
                        <>
                          <Clock size={14} aria-hidden="true" />
                          <span className="sr-only">{column.label}</span>
                        </>
                      ) : (
                        column.label
                      )}
                    </div>
                  );
                })}
                <div className="md:hidden flex items-center justify-end"><Clock size={14} aria-label="Duration" /></div>
                <div className="hidden md:block" />
                <div />
            </div>
            {menuPosition && <SongColumnMenu position={menuPosition} columns={columns} onChange={setColumns} onClose={closeColumns} />}
          </ListHeader>
    );
};

const Footer = () => <div className="h-32 bg-transparent" />;

export const Songs: React.FC = () => {
  const navigate = useNavigate();
  const preview = useStore(state => state.libraryPreviewSongs);
  const songs = useStore((state) => state.libraryPreviewSongs ?? state.songs);
  const playSong = useStore((state) => state.playSong);
  const currentSongId = useStore((state) => state.currentSong?.id);
  const isPlaying = useStore((state) => state.isPlaying);
  const openContextMenu = useStore((state) => state.openContextMenu);
  const openSongInfoModal = useStore((state) => state.openSongInfoModal);
  const isLibraryInitializing = useStore(state => state.isLibraryInitializing);
  const isScanning = useStore(state => state.isScanning);
  const albumCovers = useAlbumCovers();
  const [filter, setFilter] = useState('');
  const deferredFilter = useDeferredValue(filter);
  const [sortBy, setSortBy] = useState<SongSortOption>('recent');
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [columns, setColumns] = useState<SongColumnId[]>(loadSongColumns);
  const [scrollParent, setScrollParent] = useState<HTMLElement | null>(null);

  useEffect(() => {
    // Find the main scroll container from Layout
    setScrollParent(document.querySelector('main'));
  }, []);

  useEffect(() => {
    try { localStorage.setItem(SONG_COLUMNS_STORAGE_KEY, JSON.stringify(columns)); } catch { /* Keep the active layout when storage is unavailable. */ }
  }, [columns]);
  const needsAnalysis = columns.some(id => ['bpm', 'key', 'camelot', 'energy'].includes(id));
  const [visibleRange, setVisibleRange] = useState<{ startIndex: number; endIndex: number } | null>(null);
  const visibleColumns = SONG_COLUMNS.filter(column => columns.includes(column.id));
  const gridStyle = {
    '--song-columns': ['36px', 'minmax(220px, 4fr)', ...visibleColumns.map(column => column.width), '64px', '40px'].join(' '),
    // Only the grids need a minimum width; the toolbar follows the viewport.
    '--song-min-width': `${36 + 220 + 64 + 40 + visibleColumns.reduce((sum, column) => sum + column.minWidth, 0) + (visibleColumns.length + 3) * 16 + 32}px`,
  } as React.CSSProperties;

  const sortedSongs = useMemo(() => {
    switch (sortBy) {
      case 'recent':
        return [...songs].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
      case 'title-asc':
        return sortByTextKey(songs, s => s.title, 'asc');
      case 'title-desc':
        return sortByTextKey(songs, s => s.title, 'desc');
      case 'artist-asc':
        return sortByTextKey(songs, s => s.artist, 'asc');
      case 'artist-desc':
        return sortByTextKey(songs, s => s.artist, 'desc');
      case 'album-asc':
        return sortByTextKey(songs, s => s.album, 'asc');
      case 'album-desc':
        return sortByTextKey(songs, s => s.album, 'desc');
      case 'duration-asc':
        return [...songs].sort((a, b) => a.duration - b.duration);
      case 'duration-desc':
        return [...songs].sort((a, b) => b.duration - a.duration);
      case 'plays-desc':
        return [...songs].sort((a, b) => (b.playCount || 0) - (a.playCount || 0));
      default:
        return [...songs];
    }
  }, [songs, sortBy]);

  const searchTextBySong = useMemo(() => new WeakMap<Song, string>(), [songs]);
  const sortedAndFilteredSongs = useMemo(() => {
    const normalizedFilter = deferredFilter.trim().toLowerCase();
    if (!normalizedFilter) return sortedSongs;
    return sortedSongs.filter(song => {
      let text = searchTextBySong.get(song);
      if (text === undefined) {
        text = `${song.title}\u0000${song.artist}\u0000${song.album}`.toLowerCase();
        searchTextBySong.set(song, text);
      }
      return text.includes(normalizedFilter);
    });
  }, [sortedSongs, deferredFilter, searchTextBySong]);

  const visibleSongIds = useMemo(() => {
    if (!needsAnalysis || isLibraryInitializing || sortedAndFilteredSongs.length === 0) return [];
    const rawStart = visibleRange ? Math.max(0, visibleRange.startIndex - 30) : 0;
    const rawEnd = visibleRange ? visibleRange.endIndex + 31 : 100;
    const start = rawStart < sortedAndFilteredSongs.length ? rawStart : 0;
    const end = rawStart < sortedAndFilteredSongs.length ? rawEnd : 100;
    return sortedAndFilteredSongs.slice(start, end).map(song => song.id);
  }, [needsAnalysis, isLibraryInitializing, sortedAndFilteredSongs, visibleRange]);

  const { rows: analysis } = useAnalysisFeatures({
    enabled: needsAnalysis && !isLibraryInitializing,
    scalarsOnly: true,
    songIds: visibleSongIds,
  });

  // Memoize components to prevent re-renders of the list structure
  const components: Components<any, any> = useMemo(() => ({
    Header: SongsHeader,
    Footer: Footer
  }), []);

  return (
    <div className="h-full min-w-0 animate-fade-in" style={gridStyle}>
        {preview && <p role="status" className="px-4 py-2 text-sm text-text-secondary">Loading the rest of your library… Loaded tracks are playable now.</p>}
        <Virtuoso
            useWindowScroll={false}
            customScrollParent={scrollParent ?? undefined}
            data={sortedAndFilteredSongs}
            rangeChanged={setVisibleRange}
            context={{ filter, setFilter, sortBy, setSortBy, showSortMenu, setShowSortMenu, columns, setColumns }}
            components={components}
            itemContent={(index, song) => {
               const isCurrent = currentSongId === song.id;
               const displayCover = coverThumbnailUrl(song.coverUrl || albumCovers[song.album], 96);
               // While the preview page is loading, play without a context queue
               // so the queue is never frozen to the first snapshot page.
               const playbackContext = preview ? undefined : sortedAndFilteredSongs;
               const playbackIndex = preview ? undefined : index;
               
               return (
                <div className="bg-surface-1 px-4 sm:px-6 lg:px-7">
                    <div 
                        className={`${songGridClass} rounded-md px-4 py-2 items-center group transition-colors hover:bg-surface-hover cursor-pointer ${isCurrent ? 'bg-surface-hover' : 'bg-transparent'}`}
                        data-song-id={song.id}
                        onClick={() => playSong(song, playbackContext, undefined, playbackIndex)}
                        onContextMenu={(e) => openContextMenu(e, ContextMenuType.SONG, song)}
                    >
                        <div className="text-center text-text-subtle tabular-nums text-sm relative h-full flex items-center justify-center">
                        <span className="group-hover:hidden">{isCurrent && isPlaying ? <div className="w-2.5 h-2.5 bg-brand rounded-full animate-pulse"></div> : <span className={isCurrent ? 'text-brand font-semibold' : ''}>{index + 1}</span>}</span>
                            <Play size={15} className="hidden group-hover:block text-text-main fill-current absolute" />
                        </div>
                        <div className="flex items-center gap-3 overflow-hidden">
                            <div className="w-10 h-10 flex-shrink-0 rounded bg-surface-3 overflow-hidden relative">
                                    {displayCover ? (
                                    <img src={displayCover} alt={song.album} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                                    ) : (
                                    <div className="w-full h-full" style={{ background: generateGradient(song.album) }}></div>
                                    )}
                            </div>
                            <div className="flex flex-col truncate">
                              <div className="flex items-center gap-1.5 truncate">
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); playSong(song, playbackContext, undefined, playbackIndex); }}
                                  aria-label={`Play ${song.title}`}
                                  className={`min-w-0 truncate rounded text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${isCurrent ? 'text-brand' : 'text-text-main'}`}
                                >
                                  {song.title}
                                </button>
                                {!columns.includes('bpm') && song.bpm && (
                                  <span className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-surface-3 text-text-secondary flex-shrink-0">
                                    {song.bpm} BPM
                                  </span>
                                )}
                                {!columns.includes('year') && song.originalYear && (
                                  <span className="hidden xl:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-surface-3 text-text-secondary flex-shrink-0">
                                    {song.originalYear}
                                  </span>
                                )}
                              </div>
                              <span className="md:hidden text-xs text-text-subtle truncate mt-0.5">{song.artist}</span>
                            </div>
                        </div>
                        {visibleColumns.map(column => {
                          const value = songColumnValue(column.id, song, analysis.get(song.id));
                          const isCentered = CENTERED_SONG_COLUMNS.has(column.id);
                          if (column.id === 'camelot') {
                            const camelotColor = getCamelotColor(value);
                            return (
                              <div key={column.id} data-column={column.id} title={value} className="hidden md:flex items-center justify-center text-center text-text-secondary text-sm truncate tabular-nums">
                                {camelotColor ? (
                                  <span
                                    className="inline-flex min-w-[2.1rem] items-center justify-center rounded px-1.5 py-0.5 font-mono text-xs font-semibold leading-none"
                                    style={{
                                      backgroundColor: camelotColor.background,
                                      border: `1px solid ${camelotColor.border}`,
                                      color: camelotColor.foreground,
                                    }}
                                  >
                                    {value.trim().toUpperCase()}
                                  </span>
                                ) : (
                                  value
                                )}
                              </div>
                            );
                          }
                          return (
                            <div
                              key={column.id}
                              data-column={column.id}
                              title={value}
                              className={`hidden md:block text-text-secondary text-sm truncate tabular-nums ${isCentered ? 'text-center' : ''}`}
                            >
                              {value}
                            </div>
                          );
                        })}
                        <div className="md:hidden text-text-secondary text-xs tabular-nums text-right">{formatTime(song.duration)}</div>
                        
                        <div className="hidden md:flex items-center justify-center gap-1">
                            <Button
                              variant="ghost"
                              className="rounded-full p-1.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 text-text-secondary hover:text-text-main"
                              onClick={(e) => {
                                e.stopPropagation();
                                openSongInfoModal(song);
                              }}
                              aria-label="Track Info"
                              title="Song Info & Properties"
                            >
                              <Info size={16} />
                            </Button>
                            <LikeButton songId={song.id} size={16} className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" />
                        </div>
                        
                        <div className="flex justify-center relative">
                          <Button
                            variant="ghost"
                            className="rounded-full p-1 min-w-[28px] min-h-[28px] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                            onClick={(e) => {
                              e.stopPropagation();
                              openContextMenu(e, ContextMenuType.SONG, song);
                            }}
                            aria-label="More options"
                            title="More options"
                          >
                            <MoreHorizontal size={18} />
                          </Button>
                        </div>
                    </div>
                </div>
               );
            }}
        />

        {isLibraryInitializing && songs.length === 0 && (
          <div className="px-4 sm:px-6 lg:px-7 pt-2">
            <SkeletonTrackList count={8} />
          </div>
        )}
        
        {songs.length === 0 && !isLibraryInitializing && !isScanning && (
          <div className="px-4 sm:px-6 lg:px-7 py-12 flex items-center justify-center">
            <EmptyLibrary onAddMusic={() => navigate('/settings')} />
          </div>
        )}
        
        {songs.length > 0 && sortedAndFilteredSongs.length === 0 && filter && (
          <div className="p-12 text-center text-text-subtle">
            <p>No songs match "{filter}"</p>
          </div>
        )}
    </div>
  );
};
