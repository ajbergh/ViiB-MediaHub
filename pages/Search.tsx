/**
 * Search presents categorized ViiB-catalog results, including synchronized
 * Plex tracks. Backend mode uses the indexed v2 API; browser-only mode and
 * request failures use the loaded-song fallback so navigation remains available
 * offline.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Disc3, ListPlus, Play, Search as SearchIcon, UserRound } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from '../store';
import { Song } from '../types';
import { api } from '../services/api';
import { libraryV2, ClientLibrarySearchResult } from '../services/libraryV2';
import { coverThumbnailUrl, isPlexSourcePath, resolveAlbumArtwork } from '../lib/artwork';
import { generateGradient, formatTime, pluralize } from '../utils';
import { EmptySearchResults } from '../components/EmptyState';
import { TextInput } from '../components/ui/TextInput';
import { Page, PageHeader } from '../components/ui/Page';

type SearchTab = 'all' | 'tracks' | 'albums' | 'artists' | 'playlists';

const SEARCH_TABS: SearchTab[] = ['all', 'tracks', 'albums', 'artists', 'playlists'];

function normalizeSearchCoverPath(coverPath?: string): string | undefined {
  if (!coverPath) return undefined;
  if (coverPath.startsWith('plex://art/')) {
    const target = coverPath.slice('plex://art/'.length);
    const queryIndex = target.indexOf('?');
    const songId = queryIndex >= 0 ? target.slice(0, queryIndex) : target;
    const query = queryIndex >= 0 ? target.slice(queryIndex) : '';
    return songId ? `${api.getCoverUrl(encodeURIComponent(songId))}${query}` : undefined;
  }
  if (
    coverPath.startsWith('/api/cover/') ||
    coverPath.startsWith('http://') ||
    coverPath.startsWith('https://') ||
    coverPath.startsWith('data:') ||
    coverPath.startsWith('blob:') ||
    coverPath.startsWith('/')
  ) {
    return coverPath;
  }
  return undefined;
}

const emptyResults = (query = ''): ClientLibrarySearchResult => ({
  query,
  tracks: [],
  albums: [],
  artists: [],
  playlists: [],
});

// localSearch is a bounded fallback for browser-only mode. It intentionally
// searches only renderer-resident data and is not the large-library path.
function localSearch(query: string, songs: Song[], playlists: ReturnType<typeof useStore.getState>['playlists']): ClientLibrarySearchResult {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return emptyResults(query);

  const tracks = songs.filter(song =>
    song.title.toLocaleLowerCase().includes(normalized) ||
    song.artist.toLocaleLowerCase().includes(normalized) ||
    song.albumArtist?.toLocaleLowerCase().includes(normalized) ||
    song.album.toLocaleLowerCase().includes(normalized) ||
    song.genre?.some(genre => genre.toLocaleLowerCase().includes(normalized)),
  ).slice(0, 100);

  const albums = new Map<string, ClientLibrarySearchResult['albums'][number]>();
  const artists = new Map<string, { name: string; songCount: number; albumNames: Set<string> }>();
  for (const song of songs) {
    const albumArtist = song.albumArtist || song.artist;
    if (song.album.toLocaleLowerCase().includes(normalized) || albumArtist.toLocaleLowerCase().includes(normalized)) {
      const key = `${song.album}\u0000${albumArtist}`;
      const existing = albums.get(key);
      if (existing) existing.songCount += 1;
      else albums.set(key, { name: song.album, artist: albumArtist, songCount: 1, coverPath: song.coverUrl });
    }
    for (const name of new Set([song.artist, song.albumArtist].filter((name): name is string => Boolean(name)))) {
      if (!name.toLocaleLowerCase().includes(normalized)) continue;
      const existing = artists.get(name) || { name, songCount: 0, albumNames: new Set<string>() };
      existing.songCount += 1;
      existing.albumNames.add(song.album);
      artists.set(name, existing);
    }
  }

  return {
    query,
    tracks,
    albums: [...albums.values()].slice(0, 100),
    artists: [...artists.values()].slice(0, 100).map(artist => ({
      name: artist.name,
      songCount: artist.songCount,
      albumCount: artist.albumNames.size,
    })),
    playlists: playlists
      .filter(playlist => playlist.name.toLocaleLowerCase().includes(normalized))
      .slice(0, 100)
      .map(playlist => ({ id: playlist.id, name: playlist.name, songCount: playlist.songIds.length })),
  };
}

const ArtistResultArtwork: React.FC<{ name: string; imageUrl?: string }> = ({ name, imageUrl }) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <div className="aspect-square rounded-full overflow-hidden mb-3 flex items-center justify-center" style={{ background: generateGradient(name) }}>
      {imageUrl && imageUrl !== failedUrl ? (
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          className="w-full h-full object-cover"
          onError={() => setFailedUrl(imageUrl)}
        />
      ) : (
        <UserRound size={36} className="text-text-main/70" aria-hidden="true" />
      )}
    </div>
  );
};

const AlbumResultArtwork: React.FC<{ name: string; imageUrl?: string }> = ({ name, imageUrl }) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(imageUrl && imageUrl !== failedUrl);
  return (
    <div className="aspect-square rounded-md overflow-hidden mb-3 shadow-lg flex items-center justify-center" style={{ background: generateGradient(name) }}>
      {showImage ? (
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          className="w-full h-full object-cover"
          onError={() => setFailedUrl(imageUrl!)}
        />
      ) : (
        <Disc3 size={36} className="text-text-main/70" aria-hidden="true" />
      )}
    </div>
  );
};

const RECENT_SEARCHES_KEY = 'viib-recent-library-searches';
const loadRecentSearches = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string').slice(0, 6) : [];
  } catch { return []; }
};

export const Search: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const songs = useStore(state => state.songs);
  const playlists = useStore(state => state.playlists);
  const artistMetadata = useStore(state => state.artistMetadata);
  const albumMetadata = useStore(state => state.albumMetadata) ?? {};
  const albumFallbacks = useMemo(() => {
    const map = new Map<string, { coverUrl?: string; plexBacked: boolean }>();
    for (const song of songs) {
      const artist = song.albumArtist || song.artist;
      const key = `${song.album}\u0000${artist}`;
      const existing = map.get(key);
      const plexBacked = Boolean(existing?.plexBacked || isPlexSourcePath(song.path));
      const coverUrl = existing?.coverUrl || song.coverUrl;
      map.set(key, { coverUrl, plexBacked });
    }
    return map;
  }, [songs]);
  const artistImages = useMemo(() => {
    const images = new Map<string, string>();
    for (const song of songs) {
      if (!song.coverUrl) continue;
      for (const name of [song.artist, song.albumArtist]) {
        if (!name) continue;
        const key = name.toLocaleLowerCase();
        if (!images.has(key)) images.set(key, song.coverUrl);
      }
    }
    // Artist portraits take precedence over album artwork, as on Artists/Home.
    for (const [name, metadata] of Object.entries(artistMetadata)) {
      if (metadata.imageUrl) images.set(name.toLocaleLowerCase(), metadata.imageUrl);
    }
    return images;
  }, [songs, artistMetadata]);
  const backendAvailable = useStore(state => state.backendAvailable);
  const playSong = useStore(state => state.playSong);
  const addToQueue = useStore(state => state.addToQueue);
  const showToast = useStore(state => state.showToast);
  const localSearchQuery = useStore(state => state.localSearchQuery);
  const localSearchTab = useStore(state => state.localSearchTab) as SearchTab;
  const setLocalSearchQuery = useStore(state => state.setLocalSearchQuery);
  const setLocalSearchTab = useStore(state => state.setLocalSearchTab);

  const locationQuery = (location.state as { query?: string } | null)?.query;
  const [input, setInput] = useState(locationQuery || localSearchQuery || '');
  const [query, setQuery] = useState(locationQuery || localSearchQuery || '');
  const [tab, setTab] = useState<SearchTab>(localSearchTab || 'all');
  const [results, setResults] = useState<ClientLibrarySearchResult>(emptyResults());
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches);

  const rememberSearch = (term: string) => {
    const trimmed = term.trim();
    if (trimmed.length < 2) return;
    const trimmedLower = trimmed.toLocaleLowerCase();
    setRecentSearches(previous => {
      const next = [
        trimmed,
        ...previous.filter(item => {
          const lower = item.toLocaleLowerCase();
          // Drop duplicates and shorter prefixes of the newly committed query.
          return lower !== trimmedLower && !trimmedLower.startsWith(lower);
        }),
      ].slice(0, 6);
      try { localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next)); } catch { /* ignore storage limits */ }
      return next;
    });
  };
  const clearRecentSearches = () => {
    setRecentSearches([]);
    try { localStorage.removeItem(RECENT_SEARCHES_KEY); } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!locationQuery) return;
    setInput(locationQuery);
    setQuery(locationQuery);
    setLocalSearchQuery(locationQuery);
    rememberSearch(locationQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationQuery, setLocalSearchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const trimmed = input.trim();
      setQuery(trimmed);
      setLocalSearchQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [input, setLocalSearchQuery]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    const timer = window.setTimeout(() => rememberSearch(trimmed), 800);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    if (!query) {
      setResults(emptyResults());
      setLoading(false);
      setSearchError(null);
      return () => controller.abort();
    }

    const run = async () => {
      setLoading(true);
      setSearchError(null);
      try {
        const next = backendAvailable
          ? await libraryV2.search(query, 100, controller.signal)
          : localSearch(query, songs, playlists);
        setResults(next);
      } catch (error) {
        if (controller.signal.aborted) return;
        console.warn('Server search failed; using local fallback:', error);
        setResults(localSearch(query, songs, playlists));
        setSearchError('Server search was unavailable; showing local results.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void run();
    return () => controller.abort();
  }, [backendAvailable, playlists, query, songs]);

  const totalResults = results.tracks.length + results.albums.length + results.artists.length + results.playlists.length;
  const counts = useMemo(() => ({
    all: totalResults,
    tracks: results.tracks.length,
    albums: results.albums.length,
    artists: results.artists.length,
    playlists: results.playlists.length,
  }), [results, totalResults]);

  const selectTab = (next: SearchTab) => {
    setTab(next);
    setLocalSearchTab(next);
  };

  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % SEARCH_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + SEARCH_TABS.length) % SEARCH_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SEARCH_TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = SEARCH_TABS[nextIndex];
    selectTab(nextTab);
    tabRefs.current[nextIndex]?.focus();
  };

  const clearSearch = () => {
    setInput('');
    setQuery('');
    setLocalSearchQuery('');
  };

  const getAlbumArtworkUrl = (album: ClientLibrarySearchResult['albums'][number]) => {
    const fallback = albumFallbacks.get(`${album.name}\u0000${album.artist}`);
    const metadata = albumMetadata[`${album.name}::${album.artist}`] || albumMetadata[album.name];
    const plexBacked = Boolean(fallback?.plexBacked || album.coverPath?.startsWith('plex://art/'));
    const catalogArtwork = normalizeSearchCoverPath(album.coverPath) ?? fallback?.coverUrl;
    const resolved = resolveAlbumArtwork(catalogArtwork, metadata?.coverUrl, plexBacked);
    return coverThumbnailUrl(resolved, 256);
  };

  const playAlbum = (album: string, artist: string) => {
    const albumSongs = songs
      .filter(song => song.album === album && (song.albumArtist || song.artist) === artist)
      .sort((a, b) => (a.discNumber || 0) - (b.discNumber || 0) || (a.trackNumber || 0) - (b.trackNumber || 0));
    if (albumSongs[0]) playSong(albumSongs[0], albumSongs);
  };

  const addAlbum = (album: string, artist: string) => {
    const albumSongs = songs.filter(song => song.album === album && (song.albumArtist || song.artist) === artist);
    if (albumSongs.length) {
      addToQueue(albumSongs);
      showToast({ type: 'success', message: `Added ${albumSongs.length} tracks to queue` });
    }
  };

  return (
    <Page withPlayerPadding={false} className="flex flex-col">
      <PageHeader heading="Search" className="mb-6 flex-shrink-0" titleClassName="text-section mb-0" />

      <div className="w-full max-w-3xl mb-4 flex-shrink-0">
        <TextInput
          className="w-full"
          inputClassName="[&::-webkit-search-cancel-button]:hidden"
          leftIcon={<SearchIcon size={18} className="text-text-secondary" aria-hidden="true" />}
          type="search"
          placeholder="Search tracks, albums, artists, genres, paths, and playlists"
          aria-label="Search library"
          value={input}
          onChange={event => setInput(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              setQuery(input.trim());
              setLocalSearchQuery(input.trim());
              rememberSearch(input);
            }
          }}
          onClear={clearSearch}
          clearLabel="Clear search"
          autoFocus
        />
      </div>
      {!query && recentSearches.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 max-w-3xl">
          <span className="text-xs font-semibold text-text-subtle uppercase tracking-wider">Recent</span>
          {recentSearches.map(term => (
            <button
              key={term}
              type="button"
              onClick={() => { setInput(term); setQuery(term); setLocalSearchQuery(term); }}
              className="rounded-full border border-surface-3 bg-surface-2 px-3 py-1 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-main"
            >
              {term}
            </button>
          ))}
          <button type="button" onClick={clearRecentSearches} className="ml-1 text-xs text-text-subtle hover:text-text-main underline">
            Clear
          </button>
        </div>
      )}

      {searchError && <p className="text-sm text-warning mb-3" role="status">{searchError}</p>}
      {query && (
        <div className="flex gap-2 mb-6 flex-wrap" role="tablist" aria-label="Search result categories">
          {SEARCH_TABS.map((item, index) => (
            <button
              key={item}
              ref={el => { tabRefs.current[index] = el; }}
              type="button"
              role="tab"
              aria-selected={tab === item}
              tabIndex={tab === item ? 0 : -1}
              onClick={() => selectTab(item)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`min-h-[36px] inline-flex items-center px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${tab === item ? 'bg-text-main text-surface-0 font-bold' : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'}`}
            >
              {item[0].toUpperCase() + item.slice(1)} ({counts[item]})
            </button>
          ))}
        </div>
      )}

      {!query ? (
        <div className="flex flex-col items-center justify-center mt-16 text-center">
          <div className="w-16 h-16 rounded-full bg-surface-2 flex items-center justify-center mb-4 text-text-subtle">
            <SearchIcon size={32} />
          </div>
          <h2 className="text-lg font-bold text-text-main mb-1">Search your library</h2>
          <p className="text-sm text-text-secondary max-w-sm">Find songs, albums, artists, genres, and playlists across your catalog.</p>
        </div>
      ) : loading && totalResults === 0 ? (
        <div className="text-text-secondary py-10" role="status">Searching…</div>
      ) : totalResults === 0 ? (
        <EmptySearchResults query={query} onClear={clearSearch} />
      ) : (
        <div
          className="flex-1 overflow-y-auto pb-32 space-y-8"
          onClickCapture={() => {
            if (query.trim().length >= 2) rememberSearch(query);
          }}
        >
          {(tab === 'all' || tab === 'artists') && results.artists.length > 0 && (
            <section>
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 className="text-section font-bold tracking-tight">Artists</h2>
                {tab === 'all' && results.artists.length > 5 && <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => selectTab('artists')}>See all {results.artists.length}</button>}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2">
                {(tab === 'all' ? results.artists.slice(0, 5) : results.artists).map(artist => (
                  <button
                    key={artist.name}
                    type="button"
                    onClick={() => navigate(`/artist/${encodeURIComponent(artist.name)}`)}
                    className="text-left bg-transparent hover:bg-surface-hover rounded-lg p-3 transition-colors"
                  >
                    <ArtistResultArtwork name={artist.name} imageUrl={artistImages.get(artist.name.toLocaleLowerCase())} />
                    <div className="font-bold text-sm truncate text-text-main">{artist.name}</div>
                    <div className="text-xs text-text-secondary mt-0.5">{pluralize(artist.songCount, 'track')} · {pluralize(artist.albumCount, 'album')}</div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {(tab === 'all' || tab === 'albums') && results.albums.length > 0 && (
            <section>
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 className="text-section font-bold tracking-tight">Albums</h2>
                {tab === 'all' && results.albums.length > 5 && <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => selectTab('albums')}>See all {results.albums.length}</button>}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2">
                {(tab === 'all' ? results.albums.slice(0, 5) : results.albums).map(album => (
                  <div key={`${album.name}\u0000${album.artist}`} className="bg-transparent hover:bg-surface-hover rounded-lg p-3 group transition-colors flex flex-col">
                    <button type="button" className="w-full text-left flex-1" onClick={() => navigate(`/album/${encodeURIComponent(album.name)}/${encodeURIComponent(album.artist)}`)}>
                      <AlbumResultArtwork name={album.name} imageUrl={getAlbumArtworkUrl(album)} />
                      <div className="font-bold text-sm truncate text-text-main">{album.name}</div>
                      <div className="text-xs text-text-secondary truncate mt-0.5">{album.artist} · {album.songCount}</div>
                    </button>
                    <div className="flex items-center gap-2 mt-3 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
                      <button type="button" onClick={() => playAlbum(album.name, album.artist)} className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-full bg-brand text-surface-0 hover:bg-brand-hover transition-colors" aria-label={`Play ${album.name}`}><Play size={15} fill="currentColor" /></button>
                      <button type="button" onClick={() => addAlbum(album.name, album.artist)} className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-full bg-surface-3 text-text-main hover:bg-surface-highlight transition-colors" aria-label={`Add ${album.name} to queue`}><ListPlus size={15} /></button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(tab === 'all' || tab === 'tracks') && results.tracks.length > 0 && (
            <section>
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-section font-bold tracking-tight">Tracks</h2>
                {tab === 'all' && results.tracks.length > 12 && <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => selectTab('tracks')}>See all {results.tracks.length}</button>}
              </div>
              <div className="space-y-0.5">
                {(tab === 'all' ? results.tracks.slice(0, 12) : results.tracks).map(track => (
                  <div key={track.id} className="group flex items-center gap-3 px-3 py-2 rounded-md hover:bg-surface-hover transition-colors">
                    <button type="button" onClick={() => playSong(track, results.tracks)} className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-full hover:bg-surface-3 text-text-secondary hover:text-text-main opacity-100 md:opacity-80 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all" aria-label={`Play ${track.title}`}><Play size={16} fill="currentColor" /></button>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-sm text-text-main truncate">{track.title}</div>
                      <div className="text-xs text-text-secondary truncate">{track.artist} — {track.album}</div>
                    </div>
                    <div className="text-xs text-text-secondary tabular-nums">{formatTime(track.duration)}</div>
                    <button type="button" onClick={() => addToQueue(track)} className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-full hover:bg-surface-3 text-text-secondary hover:text-text-main opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all" aria-label={`Add ${track.title} to queue`}><ListPlus size={16} /></button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(tab === 'all' || tab === 'playlists') && results.playlists.length > 0 && (
            <section>
              <h2 className="text-section font-bold tracking-tight mb-3">Playlists</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {results.playlists.map(playlist => (
                  <button type="button" key={playlist.id} onClick={() => navigate(`/playlist/${playlist.id}`)} className="text-left bg-surface-2/70 hover:bg-surface-hover rounded-lg p-4 transition-colors">
                    <div className="font-bold text-sm text-text-main truncate">{playlist.name}</div>
                    <div className="text-xs text-text-secondary mt-0.5">{pluralize(playlist.songCount, 'track')}</div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </Page>
  );
};
