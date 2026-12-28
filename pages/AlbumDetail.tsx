/**
 * ViiB MediaHub - Album Detail Page
 *
 * Detailed view of a single album with track listing and metadata.
 *
 * @module AlbumDetail
 */

import { splitArtistNames } from '../lib/artistNames';
import React, { useMemo, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useStore, useAlbumCovers } from '../store';
import { Play, Pause, Clock, ArrowLeft, Disc, Download, MoreHorizontal, ExternalLink, ChevronDown, ChevronUp, RefreshCw, Pencil } from 'lucide-react';
import { formatTime, generateGradient, pluralize, formatLongDuration } from '../utils';
import { ContextMenuType, Song } from '../types';
import { Virtuoso, Components } from 'react-virtuoso';
import api from '../services/api';
import { LikeButton } from '../components/LikeButton';
import { AlbumLikeButton } from '../components/AlbumLikeButton';
import { AlbumMetadataDialog } from '../components/AlbumMetadataDialog';
import { Button } from '../components/ui/Button';
import { isPlexSourcePath, resolveAlbumArtwork } from '../lib/artwork';
import { useSpotifyLibraryDetails } from '../hooks/useSpotifyLibraryDetails';
import { SpotifyExternalLink } from '../components/SpotifyExternalLink';

const AlbumHeader: React.FC<{ context?: any }> = ({ context }) => {
    if (!context) return null;

    const {
        decodedAlbumName,
        getHeaderGradient,
        navigate,
        openContextMenu,
        albumObject,
        coverUrl,
        metadata,
        spotifyReleaseDate,
        spotifyLabel,
        metadataKey,
        firstSong,
        artist,
        year,
        originalYear,
        albumSongs,
        totalDuration,
        playSong,
        togglePlay,
        isAlbumPlaying,
        showFullDesc,
        setShowFullDesc,
        isRefreshing,
        handleRefreshMetadata,
        handleDownloadAlbum,
        openMetadataEditor,
    } = context;

    return (
        <>
            <div
                className="absolute top-0 left-0 w-full h-[500px] z-0 opacity-40 pointer-events-none"
                style={{ background: getHeaderGradient() }}
            />

            <div className="relative z-10 px-4 py-6 pt-16 sm:p-8 sm:pt-16 flex flex-col md:flex-row gap-6 md:gap-8 items-start md:items-end">
                <button
                    type="button"
                    onClick={() => navigate(-1)}
                    className="absolute top-4 left-4 sm:top-6 sm:left-6 min-w-[32px] min-h-[32px] w-8 h-8 bg-surface-0/40 rounded-full flex items-center justify-center hover:bg-surface-0/60 text-text-main transition-colors z-20"
                    aria-label="Go back"
                >
                    <ArrowLeft size={20} />
                </button>

                <div
                    className="w-52 h-52 shadow-2xl flex-shrink-0 relative group cursor-pointer"
                    onContextMenu={(e) => openContextMenu(e, ContextMenuType.ALBUM, albumObject)}
                >
                    {coverUrl ? (
                        <img src={coverUrl} alt={decodedAlbumName} className="w-full h-full object-cover rounded shadow-lg" />
                    ) : (
                        <div
                            className="w-full h-full flex items-center justify-center rounded shadow-lg text-white/30 text-display font-bold bg-surface-3"
                            style={{ background: generateGradient(decodedAlbumName) }}
                        >
                            {decodedAlbumName.charAt(0)}
                        </div>
                    )}
                </div>

                <div className="flex flex-col gap-2 z-10 w-full min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-white">Album</span>
                        {metadata && <span title="Metadata enhanced from Spotify or Plex cache" className="text-[10px] bg-white/20 px-2 py-0.5 rounded text-white font-medium">Enhanced</span>}
                    </div>

                    <h1
                        className="text-display font-bold text-white tracking-tight leading-snug line-clamp-2 drop-shadow-lg"
                        onContextMenu={(e) => openContextMenu(e, ContextMenuType.ALBUM, albumObject)}
                    >
                        {decodedAlbumName}
                    </h1>
                    <div className="flex items-center flex-wrap gap-2 text-sm text-white font-medium mt-4 shadow-black drop-shadow-md">
                        <div className="flex items-center gap-2">
                            <div className="w-6 h-6 rounded-full bg-surface-2 flex items-center justify-center overflow-hidden">
                                {firstSong?.coverUrl ? (
                                    <img src={firstSong.coverUrl} className="w-full h-full object-cover blur-sm scale-150" alt="" />
                                ) : (
                                    <span className="text-[10px]">{artist?.charAt(0)}</span>
                                )}
                            </div>
                            <button
                                type="button"
                                className="hover:underline cursor-pointer font-bold"
                                onClick={() => {
                                    const target = splitArtistNames(artist)[0] || artist;
                                    if (target) navigate(`/artist/${encodeURIComponent(target)}`);
                                }}
                                onContextMenu={(e) => openContextMenu(e, ContextMenuType.ARTIST, {name: artist})}
                            >
                                {artist}
                            </button>
                        </div>
                        <span className="w-1 h-1 bg-white rounded-full mx-1"></span>
                        <span>
                          {metadata?.releaseDate ? new Date(metadata.releaseDate).getFullYear() : (year || spotifyReleaseDate?.slice(0, 4) || 'Unknown Year')}
                          {originalYear && originalYear !== year && (
                            <span className="text-text-subtle ml-1">(Originally: {originalYear})</span>
                          )}
                        </span>
                        <span className="w-1 h-1 bg-white rounded-full mx-1"></span>
                        <span>{pluralize(albumSongs.length, 'song')}, <span className="text-text-subtle">{formatLongDuration(totalDuration)}</span></span>

                        {metadata?.genre && (
                            <>
                                <span className="w-1 h-1 bg-white rounded-full mx-1"></span>
                                <span className="text-text-subtle">{metadata.genre}</span>
                            </>
                        )}
                    </div>
                    {spotifyLabel && <p className="text-sm text-text-secondary">{spotifyLabel} · Spotify</p>}
                </div>
            </div>

            <div className="bg-surface-1/60 px-4 py-6 sm:p-8 sm:pt-6 backdrop-blur-lg relative z-10">
                <div className="flex flex-wrap items-center gap-3 sm:gap-6 mb-8 relative">
                    <button
                        type="button"
                        onClick={() => isAlbumPlaying ? togglePlay() : playSong(albumSongs[0], albumSongs)}
                        className="w-14 h-14 shrink-0 bg-brand hover:bg-brand-hover rounded-full flex items-center justify-center hover:scale-105 transition-all duration-200 shadow-lg shadow-black/40 text-surface-0"
                        aria-label={isAlbumPlaying ? 'Pause album' : 'Play album'}
                    >
                        {isAlbumPlaying ? (
                            <Pause size={28} className="fill-current" />
                        ) : (
                            <Play size={28} className="fill-current ml-1" />
                        )}
                    </button>
                    <AlbumLikeButton albumKey={metadataKey} size={32} className="text-text-secondary hover:text-text-main" />
                    <button type="button" onClick={handleDownloadAlbum} className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center shrink-0 text-text-secondary hover:text-text-main transition-all duration-200" aria-label="Download album" title={metadata?.spotifyId ? 'Download album' : 'No Spotify album match'}><Download size={32} /></button>
                    <div className="relative shrink-0">
                        <button
                            type="button"
                            onClick={(e) => openContextMenu(e, ContextMenuType.ALBUM, albumObject)}
                            className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center text-text-secondary hover:text-text-main transition-all duration-200"
                            aria-label="More options"
                        >
                            <MoreHorizontal size={32} />
                        </button>
                    </div>
                    <Button size="sm" onClick={openMetadataEditor} leftIcon={<Pencil size={14} aria-hidden="true" />}>
                        Edit metadata
                    </Button>
                    {metadata?.url && (
                        <SpotifyExternalLink
                            href={metadata.url}
                            className="sm:ml-auto flex items-center gap-2 text-xs font-bold text-text-secondary hover:text-text-main bg-white/5 hover:bg-white/10 px-4 py-2 rounded-full transition-all duration-200"
                        >
                            <ExternalLink size={14} /> Spotify
                        </SpotifyExternalLink>
                    )}
                    <button
                        type="button"
                        onClick={handleRefreshMetadata}
                        disabled={isRefreshing}
                        className={`${metadata?.url ? '' : 'sm:ml-auto'} flex items-center gap-2 text-xs font-bold text-text-secondary hover:text-text-main bg-white/5 hover:bg-white/10 px-4 py-2 rounded-full transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed`}
                        title="Refresh metadata from Spotify"
                    >
                        <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
                        {isRefreshing ? 'Refreshing...' : 'Refresh'}
                    </button>
                </div>

                {metadata?.description && (
                    <div className="mb-8 max-w-3xl">
                        <div className={`text-text-secondary text-sm leading-relaxed ${!showFullDesc && 'line-clamp-3'}`}>
                            {metadata.description.replace(/<[^>]*>?/gm, '')}
                        </div>
                        {metadata.description.length > 300 && (
                            <button
                                onClick={() => setShowFullDesc(!showFullDesc)}
                                className="mt-2 text-white text-xs font-bold hover:underline flex items-center gap-1"
                            >
                                {showFullDesc ? 'Show Less' : 'More'}
                                {showFullDesc ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                        )}
                    </div>
                )}

                <div className="grid grid-cols-[32px_minmax(0,1fr)_48px_68px] md:grid-cols-[40px_minmax(0,4fr)_minmax(60px,1fr)_60px_76px] gap-2 md:gap-4 px-4 py-2 border-b border-surface-3 text-text-secondary text-xs uppercase tracking-wider font-medium mb-2 sticky top-0 bg-surface-1 z-20 items-center">
                    <div className="text-center">#</div>
                    <div>Title</div>
                    <div className="hidden md:block text-right pr-4">Plays</div>
                    <div className="flex items-center justify-end"><Clock size={16} aria-label="Duration" /></div>
                    <div aria-hidden="true" />
                </div>
            </div>
        </>
    );
};

const AlbumFooter: React.FC<{ context?: any }> = ({ context }) => {
    if (!context) return null;
    const { year, artist, metadata } = context;
    return (
        <div className="pb-32 px-4 sm:px-8 pt-12 text-xs text-text-subtle bg-surface-1/60">
            <p>{year} {artist}</p>
            {metadata?.copyright ? <p>{metadata.copyright}</p> : <p>© {year} {artist}</p>}
        </div>
    );
};

export const AlbumDetail: React.FC = () => {
    const { albumName, artistName } = useParams<{ albumName: string; artistName?: string }>();
    const navigate = useNavigate();
    const { songs, playSong, togglePlay, currentSong, isPlaying, openContextMenu, fetchAlbumMetadata, albumMetadata, clearAlbumMetadata, updateAlbumMetadata, showToast } = useStore();
    const albumCovers = useAlbumCovers();
    const [showFullDesc, setShowFullDesc] = useState(false);
    const [scrollParent, setScrollParent] = useState<HTMLElement | null>(null);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [metadataEditor, setMetadataEditor] = useState<{ album: string; artist: string; tracks: Song[] } | null>(null);

    useEffect(() => {
        setScrollParent(document.querySelector('main'));
    }, []);

    const decodedAlbumName = albumName ?? '';
    const decodedArtistName = artistName ?? '';

    const albumSongs = useMemo(() => {
        return songs.filter(s => {
                const songArtist = s.albumArtist || s.artist;
                return s.album === decodedAlbumName && (!decodedArtistName || songArtist === decodedArtistName);
            })
            .sort((a, b) => {
                if ((a.discNumber || 1) !== (b.discNumber || 1)) {
                    return (a.discNumber || 1) - (b.discNumber || 1);
                }
                return (a.trackNumber || 0) - (b.trackNumber || 0);
            });
    }, [songs, decodedAlbumName, decodedArtistName]);

    const firstSong = albumSongs[0];
    const artist = firstSong ? (firstSong.albumArtist || firstSong.artist) : '';

    useEffect(() => {
        if (decodedAlbumName && artist) fetchAlbumMetadata(decodedAlbumName, artist);
    }, [decodedAlbumName, artist, fetchAlbumMetadata]);

    const year = firstSong?.year;
    const originalYear = firstSong?.originalYear;
    const metadataKey = `${decodedAlbumName}::${artist}`;
    const metadata = albumMetadata[metadataKey];
    const spotifyAlbum = useSpotifyLibraryDetails('album', firstSong ? metadata : undefined)?.data;
    const explicitSpotifyIds = useMemo(() => new Set(spotifyAlbum?.collection?.tracks.flatMap(track => track?.explicit ? [track.id] : [])), [spotifyAlbum]);

    const handleRefreshMetadata = async () => {
        if (!decodedAlbumName || !artist || isRefreshing) return;

        setIsRefreshing(true);
        try {
            await api.resetAlbumMetadata(metadataKey);
            clearAlbumMetadata(metadataKey);
            await fetchAlbumMetadata(decodedAlbumName, artist);
        } catch (error) {
            console.error('Failed to refresh album metadata:', error);
        } finally {
            setIsRefreshing(false);
        }
    };

    const handleDownloadAlbum = async () => {
        if (!metadata?.spotifyId) {
            showToast({ type: 'warning', message: 'No Spotify album match is available to download. Refresh metadata first.' });
            return;
        }
        try {
            await api.downloadAlbum(metadata.spotifyId, decodedAlbumName, artist || 'Unknown Artist');
            showToast({ type: 'success', message: `Album download queued: ${decodedAlbumName}` });
        } catch (error) {
            console.error('Failed to queue album download:', error);
            showToast({ type: 'error', message: error instanceof Error ? error.message : 'Could not queue album download.' });
        }
    };

    // A Plex-backed copy makes PMS artwork authoritative for this logical
    // album. If Plex supplies no artwork, do not borrow local or Spotify art.
    const plexBacked = albumSongs.some(song => isPlexSourcePath(song.path));
    const plexCover = albumSongs.find(song => isPlexSourcePath(song.path) && song.coverUrl)?.coverUrl;
    const catalogCover = plexBacked
        ? plexCover
        : firstSong?.coverUrl || albumCovers[metadataKey] || albumCovers[decodedAlbumName];
    const coverUrl = resolveAlbumArtwork(catalogCover, metadata?.coverUrl, plexBacked);

    const totalDuration = albumSongs.reduce((acc, s) => acc + s.duration, 0);
    const durationHours = Math.floor(totalDuration / 3600);
    const durationMin = Math.floor((totalDuration % 3600) / 60);
    const isAlbumPlaying = isPlaying && albumSongs.some(song => song.id === currentSong?.id);

    const virtualItems = useMemo(() => {
        const items: Array<{ type: 'HEADER' | 'SONG'; data: any }> = [];
        const discs: Record<number, Song[]> = {};

        albumSongs.forEach(song => {
            const disc = song.discNumber || 1;
            if (!discs[disc]) discs[disc] = [];
            discs[disc].push(song);
        });

        const discNumbers = Object.keys(discs).map(Number).sort((a, b) => a - b);
        const hasMultipleDiscs = discNumbers.length > 1;
        discNumbers.forEach(discNum => {
            if (hasMultipleDiscs) items.push({ type: 'HEADER', data: discNum });
            discs[discNum].forEach(song => items.push({ type: 'SONG', data: song }));
        });
        return items;
    }, [albumSongs]);

    if (!albumName || albumSongs.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-text-subtle">
                <Disc size={64} className="mb-4 opacity-50" />
                <h2 className="text-xl font-bold mb-2">Album not found</h2>
                <button onClick={() => navigate('/albums')} className="text-brand hover:underline">Back to Albums</button>
            </div>
        );
    }

    const getHeaderGradient = () => {
        const gradient = generateGradient(decodedAlbumName);
        const match = gradient.match(/hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)/);
        if (match) {
            const [, h, s, l] = match;
            return `linear-gradient(to bottom, hsl(${h}, ${s}%, ${Math.max(20, parseInt(l)) / 2}%) 0%, rgb(18, 18, 18) 100%)`;
        }
        return 'linear-gradient(to bottom, rgb(64, 64, 64) 0%, rgb(18, 18, 18) 100%)';
    };

    const albumObject = {
        name: decodedAlbumName,
        artist,
        songCount: albumSongs.length,
        coverUrl,
    };

    const contextValue = {
        decodedAlbumName,
        getHeaderGradient,
        navigate,
        openContextMenu,
        albumObject,
        coverUrl,
        metadata,
        spotifyReleaseDate: spotifyAlbum?.releaseDate,
        spotifyLabel: spotifyAlbum?.label,
        metadataKey,
        firstSong,
        artist,
        year,
        originalYear,
        albumSongs,
        totalDuration,
        playSong,
        togglePlay,
        isAlbumPlaying,
        showFullDesc,
        setShowFullDesc,
        isRefreshing,
        handleRefreshMetadata,
        handleDownloadAlbum,
        openMetadataEditor: () => setMetadataEditor({
            album: decodedAlbumName,
            artist,
            tracks: albumSongs.filter(track => (track.albumArtist || track.artist) === artist),
        }),
    };

    const components: Components<any, any> = {
        Header: AlbumHeader,
        Footer: AlbumFooter,
    };

    return (
        <div className="h-full relative">
             <Virtuoso
                useWindowScroll={false}
                customScrollParent={scrollParent ?? undefined}
                data={virtualItems}
                context={contextValue}
                components={components}
                itemContent={(index, item) => {
                    if (item.type === 'HEADER') {
                        return (
                            <div className="bg-surface-1/60 px-4 sm:px-8 py-2">
                                <div className="flex items-center gap-4 text-text-secondary">
                                    <Disc size={18} />
                                    <span className="font-bold text-sm">Disc {item.data}</span>
                                </div>
                            </div>
                        );
                    }

                    const song = item.data as Song;
                    const isCurrent = currentSong?.id === song.id;

                    return (
                        <div className="bg-surface-1/60 px-4 sm:px-8">
                            <div
                                className={`grid grid-cols-[32px_minmax(0,1fr)_48px_68px] md:grid-cols-[40px_minmax(0,4fr)_minmax(60px,1fr)_60px_76px] gap-2 md:gap-4 px-4 py-3 rounded-lg hover:bg-surface-hover group transition-all duration-200 cursor-pointer items-center ${isCurrent ? 'bg-surface-hover' : ''}`}
                                onClick={() => playSong(song, albumSongs)}
                                onContextMenu={(e) => openContextMenu(e, ContextMenuType.SONG, song)}
                            >
                                <div className="text-center text-text-secondary font-mono text-sm w-full flex justify-center items-center h-full">
                                    {isCurrent && isPlaying ? (
                                        <div className="w-3 h-3 bg-brand rounded-full animate-pulse shadow-[0_0_8px_rgb(29,185,84)]" />
                                    ) : (
                                        <>
                                            <span className={`group-hover:hidden ${isCurrent ? 'text-brand' : ''}`}>{song.trackNumber}</span>
                                            <Play size={14} className="hidden group-hover:block text-text-main fill-current" />
                                        </>
                                    )}
                                </div>

                                <div className="flex flex-col min-w-0">
                                    <button
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); playSong(song, albumSongs); }}
                                        aria-label={`Play ${song.title}`}
                                        className={`min-w-0 truncate rounded text-left text-base font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${isCurrent ? 'text-brand' : 'text-text-main'}`}
                                    >
                                        {song.title}
                                    </button>
                                    <span className="text-sm text-text-secondary group-hover:text-text-main truncate transition-all duration-200">
                                        {song.spotifyId && explicitSpotifyIds.has(song.spotifyId) && <span className="mr-2 rounded bg-surface-3 px-1 text-xs">Explicit</span>}
                                        {song.artist}
                                    </span>
                                </div>

                                <div className="hidden md:block text-right pr-4 text-text-secondary text-sm font-mono opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-all duration-200">
                                    {song.playCount || 0}
                                </div>

                                <div className="text-right text-text-secondary text-sm font-mono tabular-nums">
                                    {formatTime(song.duration)}
                                </div>

                                <div className="flex items-center justify-end gap-1">
                                    <LikeButton songId={song.id} size={18} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity" />
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            openContextMenu(e, ContextMenuType.SONG, song);
                                        }}
                                        className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center text-text-secondary hover:text-text-main opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all duration-200 rounded-full"
                                        aria-label="More options"
                                    >
                                        <MoreHorizontal size={20} />
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                }}
             />
            {metadataEditor && (
                <AlbumMetadataDialog
                    {...metadataEditor}
                    onClose={() => setMetadataEditor(null)}
                    onSave={async (ids, patch) => {
                        const updated = await updateAlbumMetadata(ids, patch);
                        setMetadataEditor(null);
                        if (updated.album !== decodedAlbumName || updated.artist !== decodedArtistName) {
                            navigate(`/album/${encodeURIComponent(updated.album)}/${encodeURIComponent(updated.artist)}`, { replace: true });
                        }
                        showToast({ type: 'success', message: `Updated metadata for ${ids.length} ${ids.length === 1 ? 'track' : 'tracks'}` });
                    }}
                />
            )}
        </div>
    );
};
