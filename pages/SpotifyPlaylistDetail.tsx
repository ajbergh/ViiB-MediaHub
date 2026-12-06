/**
 * ViiB MediaHub - Spotify Playlist Detail Page
 * 
 * Browse and download playlists from the Spotify catalog.
 * 
 * Features:
 * - Full playlist catalog metadata through the backend
 * - Track listing with artist and album info
 * - Download entire playlist button
 * - Download individual tracks
 * - Playlist owner and track count display
 * - External link to Spotify
 * 
 * Requires a connected backend Spotify session; media actions depend on recording availability and account capability.
 * 
 * @module SpotifyPlaylistDetail
 */

import { SpotifyAccountNotice } from '../components/SpotifyAccountNotice';
import { savedLibraryDownloadOrigins } from '../lib/spotifyDownloadOrigins';
import {fetchSpotifyPlaylist} from '../services/spotifyPlaylist';
import { backendSpotifyFetch } from '../services/spotifyBackend';
import { SpotifyArtistLinks } from '../components/SpotifyArtistLinks';
import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router';
import { ArrowLeft, Play, MoreHorizontal, Loader2, Clock, ExternalLink, Download, Shuffle, ListPlus, Music, RotateCcw } from 'lucide-react';
import { useStore } from '../store';
import { formatTime , shuffleArray } from '../utils';
import { parseRetryAfterSeconds } from '../lib/retryAfter';
import { SpotifyAuthError, SpotifyRateLimitError, SpotifyApiError } from '../lib/spotifyErrors';
import { spotifyPlaylistToSongs, spotifyTrackToSong } from '../lib/spotifyHelpers';
import { ContextMenuType } from '../types';
import api from '../services/api';
import { Button } from '../components/ui/Button';

interface SpotifyPlaylistFull {
  id: string;
  name: string;
  description: string;
  images: { url: string; height: number; width: number }[];
  owner: { display_name: string; id: string };
  followers: { total: number } | null;
  public: boolean | null;
  external_urls: { spotify: string };
  tracks: {
    total: number;
    items: {
      added_at: string | null;
      occurrence_id?: string;
      track: {
        id: string;
        name: string;
        duration_ms: number;
        explicit: boolean;
        preview_url: string | null;
        artists: { name: string; id: string }[];
        album: {
          name: string;
          images: { url: string }[];
        };
      };
    }[];
  };
}

export const SpotifyPlaylistDetail: React.FC = () => {
  const mediaDisabled = useStore(s => !s.spotifyConnected || s.spotifyAccountProduct !== 'premium');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const sessionGeneration = useStore(s => s.spotifySessionGeneration);
  const downloadOrigins = savedLibraryDownloadOrigins(location.state, id, sessionGeneration);
  const addLog = useStore(s => s.addLog);
  const playSong = useStore(s => s.playSong);
  const addToQueue = useStore(s => s.addToQueue);
  const showToast = useStore(s => s.showToast);
  const openContextMenu = useStore(s => s.openContextMenu);
  
  const [playlist, setPlaylist] = useState<SpotifyPlaylistFull | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isAuthError, setIsAuthError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [isDownloading, setIsDownloading] = useState(false);

  const playlistSongs = useMemo(() => (playlist ? spotifyPlaylistToSongs(playlist) : []), [playlist]);

  // Play the entire playlist
  const handlePlayPlaylist = () => {
    if (mediaDisabled) return;
    if (!playlist || playlistSongs.length === 0) return;
    playSong(playlistSongs[0], playlistSongs);
    addLog('info', `▶ Playing playlist: ${playlist.name}`);
  };

  // Shuffle play the playlist
  const handleShufflePlaylist = () => {
    if (mediaDisabled) return;
    if (!playlist || playlistSongs.length === 0) return;
    const shuffled = shuffleArray(playlistSongs);
    playSong(shuffled[0], shuffled);
    addLog('info', `🔀 Shuffling playlist: ${playlist.name}`);
  };

  // Play a specific track (with rest of playlist as context)
  const handlePlayTrack = (trackIndex: number) => {
    if (mediaDisabled) return;
    if (playlistSongs.length > 0 && trackIndex < playlistSongs.length) {
      playSong(playlistSongs[trackIndex], playlistSongs, undefined, trackIndex);
    }
  };

  // Add playlist to queue
  const handleAddToQueue = () => {
    if (mediaDisabled) return;
    if (!playlist || playlistSongs.length === 0) return;
    addToQueue(playlistSongs);
    showToast({ type: 'success', message: `Added ${playlistSongs.length} tracks to queue` });
  };

  const handleTrackContextMenu = (e: React.MouseEvent, track: SpotifyPlaylistFull['tracks']['items'][0]['track']) => {
    e.preventDefault();
    const song = spotifyTrackToSong(track);
    openContextMenu(e, ContextMenuType.SONG, song);
  };

  const handleDownload = async () => {
    if (mediaDisabled) return;
    if (!playlist) return;
    
    setIsDownloading(true);
    try {
      await api.downloadPlaylist(playlist.id, playlist.name, playlist.owner.display_name, downloadOrigins);
      const message = `Playlist download queued: ${playlist.name}`;
      addLog('success', message);
      useStore.getState().showToast({type: 'success', message});
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not queue playlist download.';
      addLog('error', message);
      useStore.getState().showToast({type: 'error', message});
    } finally {
      setIsDownloading(false);
    }
  };

  useEffect(() => {
    let active = true;
    const current = () => active && useStore.getState().spotifySessionGeneration === sessionGeneration;
    setPlaylist(null);
    const fetchPlaylist = async () => {
      if (!id) return;
      
      setIsLoading(true);
      setError(null);
      setIsAuthError(false);
      
      try {

        const response = await backendSpotifyFetch(`/playlists/${id}`);

        if (response.status === 429) {
          throw new SpotifyRateLimitError(
            'Rate limited while fetching playlist',
            parseRetryAfterSeconds(response.headers.get('Retry-After'))
          );
        }

        // For 404/403 errors, try the scraping fallback for first-party playlists
        if (response.status === 404 || response.status === 403) {
          console.log('[SpotifyPlaylistDetail] API returned ' + response.status + ', trying scraping fallback');
          try {
            const scrapedData = await api.getPlaylistByScraping(id);
            if (scrapedData) {
              // Transform scraped data to match SpotifyPlaylistFull interface
              const transformedPlaylist: SpotifyPlaylistFull = {
                id: scrapedData.id,
                name: scrapedData.name,
                description: scrapedData.description || '',
                images: scrapedData.images || [],
                owner: {
                  display_name: scrapedData.owner?.display_name || 'Spotify',
                  id: scrapedData.owner?.id || 'spotify',
                },
                followers: { total: 0 },
                public: true,
                external_urls: {
                  spotify: `https://open.spotify.com/playlist/${scrapedData.id}`,
                },
                tracks: {
                  total: scrapedData.tracks?.items?.length || 0,
                  items: (scrapedData.tracks?.items || []).map((item: any) => ({
                    added_at: '',
                    track: {
                      id: item.track?.id || '',
                      name: item.track?.name || '',
                      duration_ms: item.track?.duration_ms || 0,
                      explicit: false,
                      preview_url: null,
                      artists: item.track?.artists || [],
                      album: {
                        name: item.track?.album?.name || '',
                        images: item.track?.album?.images || [],
                      },
                    },
                  })),
                },
              };
              if (current()) setPlaylist(transformedPlaylist);
              return;
            }
          } catch (scrapeError) {
            console.error('[SpotifyPlaylistDetail] Scraping fallback failed:', scrapeError);
            // Continue to throw the original API error
          }
          throw new SpotifyApiError(
            'Failed to fetch playlist details',
            response.status
          );
        }

        if (!response.ok) {
          throw new SpotifyApiError(
            'Failed to fetch playlist details',
            response.status
          );
        }

        const data = await fetchSpotifyPlaylist(id,response);
        if (current()) setPlaylist(data);
      } catch (err) {
        if (!current()) return;
        if (err instanceof SpotifyRateLimitError) {
          setError(`Rate limited. Please try again in ${err.retryAfter} seconds.`);
          addLog('warn', `Rate limited while fetching playlist`);
        } else if (err instanceof SpotifyAuthError) {
          setIsAuthError(true);
          setError('Authentication failed. Please reconnect to Spotify.');
          addLog('error', 'Spotify auth error fetching playlist');
        } else if (err instanceof SpotifyApiError) {
          setError('Failed to load playlist. Please try again.');
          addLog('error', `Spotify API error: ${err.message}`);
        } else {
          setError('An unexpected error occurred.');
          console.error('Playlist fetch error:', err);
        }
      } finally {
        if (current()) setIsLoading(false);
      }
    };

    fetchPlaylist();
    return () => {active = false;};
  }, [id, addLog, sessionGeneration, retryCount]);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center">
        <Loader2 className="animate-spin text-brand" size={48} />
      </div>
    );
  }

  if (error || !playlist) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-4 md:p-8 text-center">
        <p className="text-error mb-4" role="alert">{error || 'Playlist not found'}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button
            variant="primary"
            accent="brand"
            onClick={() => setRetryCount(c => c + 1)}
            leftIcon={<RotateCcw size={16} />}
          >
            Retry
          </Button>
          <Button
            variant="secondary"
            onClick={() => navigate('/settings', { state: { tab: 'integrations' } })}
          >
            {isAuthError ? 'Reconnect' : 'Account settings'}
          </Button>
          <Button
            variant="secondary"
            onClick={() => navigate('/spotify')}
            leftIcon={<ArrowLeft size={18} />}
          >
            Back to Spotify
          </Button>
        </div>
      </div>
    );
  }

  const totalDuration = playlist.tracks.items.reduce((sum, item) => sum + (item.track?.duration_ms || 0), 0);

  return (
    <div className="h-full overflow-y-auto">
      <div className="px-4 md:px-8 pt-4"><SpotifyAccountNotice /></div>
      {/* Header */}
      <div className="bg-gradient-to-b from-brand/20 to-transparent">
        <div className="px-4 py-6 md:p-8">
          <Button
            variant="ghost"
            onClick={() => navigate('/spotify')}
            leftIcon={<ArrowLeft size={20} />}
            className="px-0 py-0 mb-4 min-h-[32px] text-text-secondary hover:text-text-main hover:bg-transparent"
          >
            Back
          </Button>

          <div className="flex flex-col gap-6 sm:flex-row sm:gap-8 sm:items-end">
            <div className="w-48 h-48 sm:w-64 sm:h-64 flex-shrink-0 shadow-2xl rounded-lg overflow-hidden bg-surface-3 flex items-center justify-center">
              {playlist.images[0]?.url ? (
                <img 
                  src={playlist.images[0].url} 
                  alt={playlist.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Music size={64} className="text-text-subtle" />
              )}
            </div>

            <div className="min-w-0 w-full flex-1 pb-4">
              <p className="text-sm font-bold uppercase tracking-wider text-text-secondary mb-2">Playlist</p>
              <h1 className="text-display font-bold mb-4 leading-tight break-words">{playlist.name}</h1>
              {playlist.description && (
                <p className="text-text-secondary mb-4">{playlist.description.replace(/<[^>]*>?/gm, '')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2 text-text-secondary">
                <span className="font-bold text-text-main">
                  {playlist.owner.display_name}
                </span>
                <span>•</span>
                {playlist.followers && <span>{playlist.followers.total.toLocaleString()} likes</span>}
                <span>•</span>
                <span>{playlist.tracks.total} songs</span>
                <span>•</span>
                <span>{formatTime(totalDuration / 1000)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="px-4 py-6 md:px-8 flex flex-wrap items-center gap-4 bg-gradient-to-b from-transparent to-surface-0">
        <Button
          variant="primary"
          accent="brand"
          size="icon"
          onClick={handlePlayPlaylist}
          className="w-14 h-14 p-0 rounded-full shadow-xl hover:scale-105 transition-all duration-200 text-surface-0"
          aria-label="Play playlist"
            disabled={mediaDisabled}
        >
          <Play size={24} fill="currentColor" />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          onClick={handleShufflePlaylist}
          className="w-10 h-10 p-0 rounded-full"
          aria-label="Shuffle playlist"
          title="Shuffle"
            disabled={mediaDisabled}
        >
          <Shuffle size={18} />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          onClick={handleAddToQueue}
          className="w-10 h-10 p-0 rounded-full"
          aria-label="Add to queue"
          title="Add to queue"
            disabled={mediaDisabled}
        >
          <ListPlus size={18} />
        </Button>
        <Button
          variant="secondary"
          onClick={handleDownload}
          disabled={mediaDisabled || isDownloading}
          leftIcon={isDownloading ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
          className="rounded-full px-4 py-2 text-sm font-bold"
          aria-label="Download playlist"
        >
          Download
        </Button>
        <a 
          href={playlist.external_urls.spotify} 
          target="_blank" 
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[36px] bg-surface-2 hover:bg-surface-3 rounded-full text-sm font-bold transition-colors"
        >
          Open in Spotify <ExternalLink size={14} />
        </a>
      </div>

      {/* Track List */}
      <div className="px-4 md:px-8 pb-32">
        <div className="bg-surface-1 rounded-xl overflow-hidden">
          {/* Header */}
          <div className="grid grid-cols-[1fr_auto] md:grid-cols-[40px_60px_1fr_1fr_80px_40px] gap-3 md:gap-4 px-4 py-3 border-b border-surface-border text-text-subtle text-sm font-bold">
            <div className="hidden md:block text-center">#</div>
            <div className="hidden md:block"></div>
            <div>Title</div>
            <div className="hidden md:block">Album</div>
            <div className="hidden md:flex items-center justify-center gap-1">
              <Clock size={16} />
            </div>
            <div></div>
          </div>

          {/* Tracks */}
          {playlist.tracks.items.filter(item => item.track).map((item, idx) => (
            <div 
              key={item.occurrence_id ?? idx}
              aria-disabled={mediaDisabled}
              onClick={mediaDisabled ? undefined : () => handlePlayTrack(idx)}
              onContextMenu={(e) => handleTrackContextMenu(e, item.track)}
              className="grid grid-cols-[1fr_auto] md:grid-cols-[40px_60px_1fr_1fr_80px_40px] gap-3 md:gap-4 px-4 py-3 hover:bg-surface-hover group transition-all duration-200 border-b border-surface-border last:border-0 cursor-pointer items-center"
            >
              <div className="hidden md:flex text-center text-text-subtle items-center justify-center">
                <span className="group-hover:hidden">{idx + 1}</span>
                <Play size={16} className="hidden group-hover:block text-brand fill-current" />
              </div>
              <div className="hidden md:flex items-center">
                <img 
                  src={item.track.album.images?.[0]?.url || playlist.images?.[0]?.url || '/placeholder-album.svg'} 
                  alt={item.track.album.name}
                  className="w-10 h-10 rounded bg-surface-2"
                  onError={(e) => {
                    const target = e.target as HTMLImageElement;
                    target.src = playlist.images?.[0]?.url || '/placeholder-album.svg';
                  }}
                />
              </div>
              <div className="flex flex-col justify-center min-w-0">
                <div className="font-medium text-text-main truncate group-hover:text-brand transition-all duration-200">
                  {item.track.name}
                </div>
                <div className="text-sm text-text-secondary truncate">
                  <SpotifyArtistLinks artists={item.track.artists} />
                </div>
                <div className="md:hidden text-xs text-text-subtle truncate mt-0.5 flex items-center gap-2">
                  <span className="truncate">{item.track.album.name}</span>
                  <span className="font-mono shrink-0">{formatTime(item.track.duration_ms / 1000)}</span>
                </div>
              </div>
              <div className="hidden md:flex text-text-secondary truncate items-center">
                {item.track.album.name}
              </div>
              <div className="hidden md:flex text-text-subtle font-mono text-sm items-center justify-center">
                {formatTime(item.track.duration_ms / 1000)}
              </div>
              <div className="flex items-center justify-center">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={(e) => { e.stopPropagation(); handleTrackContextMenu(e, item.track); }}
                  className="w-8 h-8 p-0 text-text-subtle hover:text-text-main opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity"
                  aria-label="More"
                >
                  <MoreHorizontal size={18} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
