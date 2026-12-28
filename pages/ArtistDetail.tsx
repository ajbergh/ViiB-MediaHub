/**
 * ViiB MediaHub - Artist Detail Page
 *
 * Detailed view of a single artist showing their albums in a grid.
 *
 * @module ArtistDetail
 */

import React, { useMemo, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useStore, useAlbums } from '../store';
import { Play, ArrowLeft, User, MoreHorizontal, ExternalLink, Shuffle, Disc } from 'lucide-react';
import { formatTime, generateGradient, coverBackground, shuffleArray, pluralize } from '../utils';
import { ContextMenuType } from '../types';
import { isPlexSourcePath, resolveAlbumArtwork } from '../lib/artwork';
import { splitArtistNames } from '../lib/artistNames';
import { spotifyTrackToSong } from '../lib/spotifyHelpers';
import { SpotifyArtistAbout } from '../components/SpotifyArtistAbout';
import { SpotifyExternalLink } from '../components/SpotifyExternalLink';
import { useSpotifyLibraryDetails } from '../hooks/useSpotifyLibraryDetails';

export const ArtistDetail: React.FC = () => {
    const { artistName } = useParams<{ artistName: string }>();
    const navigate = useNavigate();
    const songs = useStore((state) => state.songs);
    const playSong = useStore((state) => state.playSong);
    const openContextMenu = useStore((state) => state.openContextMenu);
    const spotifyConnected = useStore((state) => state.spotifyConnected);
    const spotifyAccountProduct = useStore((state) => state.spotifyAccountProduct);
    const streamingEnabled = useStore((state) => state.streamingEnabled);
    const fetchArtistMetadata = useStore((state) => state.fetchArtistMetadata);
    const artistMetadata = useStore((state) => state.artistMetadata);
    const albumMetadata = useStore((state) => state.albumMetadata);
    const allAlbums = useAlbums();
    const [, setScrollParent] = useState<HTMLElement | null>(null);

    useEffect(() => {
        setScrollParent(document.querySelector('main'));
    }, []);

    const decodedArtistName = useMemo(() => {
        try {
            return decodeURIComponent(artistName || '');
        } catch {
            return artistName || '';
        }
    }, [artistName]);

    const artistSongs = useMemo(() => {
        const targetLower = decodedArtistName.toLowerCase();
        if (!targetLower) return [];
        return songs.filter(s => {
            const artistsInSong = splitArtistNames(s.artist);
            for (let i = 0; i < artistsInSong.length; i++) {
                if (artistsInSong[i].toLowerCase() === targetLower) return true;
            }
            if (s.albumArtist) {
                const albumArtists = splitArtistNames(s.albumArtist);
                for (let i = 0; i < albumArtists.length; i++) {
                    if (albumArtists[i].toLowerCase() === targetLower) return true;
                }
            }
            return false;
        }).sort((a, b) => {
            if (a.album !== b.album) return a.album.localeCompare(b.album);
            return (a.trackNumber || 0) - (b.trackNumber || 0);
        });
    }, [songs, decodedArtistName]);

    const artistAlbums = useMemo(() => {
        const albumKeys = new Set(artistSongs.map(s => `${s.album}\u0000${s.albumArtist || s.artist}`));
        return allAlbums.filter(album => albumKeys.has(`${album.name}\u0000${album.artist}`))
            .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    }, [artistSongs, allAlbums]);

    useEffect(() => {
        if (decodedArtistName) fetchArtistMetadata(decodedArtistName);
    }, [decodedArtistName, fetchArtistMetadata]);

    const metadata = artistMetadata[decodedArtistName];
    const spotify = useSpotifyLibraryDetails('artist', artistSongs.length > 0 ? metadata : undefined);
    const spotifyArtist = spotify?.data;
    const artistHasPlex = useMemo(() => artistSongs.some(song => isPlexSourcePath(song.path)), [artistSongs]);
    // Plex artist portraits are synced separately from album artwork. If PMS
    // does not provide one, keep the neutral fallback rather than using an
    // unrelated album cover as an artist photo.
    const imageUrl = metadata?.imageUrl || (artistHasPlex ? undefined : artistSongs[0]?.coverUrl);
    const totalDuration = useMemo(() => artistSongs.reduce((acc, s) => acc + s.duration, 0), [artistSongs]);
    const durationHours = Math.floor(totalDuration / 3600);
    const durationMin = Math.floor((totalDuration % 3600) / 60);

    if (!artistName || artistSongs.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-text-subtle">
                <User size={64} className="mb-4 opacity-50" />
                <h2 className="text-xl font-bold mb-2">Artist not found</h2>
                <button onClick={() => navigate('/artists')} className="text-brand hover:underline">Back to Artists</button>
            </div>
        );
    }

    const getHeaderGradient = () => {
        const gradient = generateGradient(decodedArtistName);
        const match = gradient.match(/hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)/);
        if (match) {
            const [, h, s, l] = match;
            return `linear-gradient(to bottom, hsl(${h}, ${s}%, ${Math.max(20, parseInt(l)) / 2}%) 0%, rgb(18, 18, 18) 100%)`;
        }
        return 'linear-gradient(to bottom, rgb(64, 64, 64) 0%, rgb(18, 18, 18) 100%)';
    };

    const artistObject = {
        name: decodedArtistName,
        songCount: artistSongs.length,
        albumCount: artistAlbums.length,
        imageUrl,
    };

    const handlePlayAll = () => {
        if (artistSongs.length > 0) playSong(artistSongs[0], artistSongs);
    };

    const handleShuffle = () => {
        if (artistSongs.length > 0) {
            const shuffled = shuffleArray(artistSongs);
            playSong(shuffled[0], shuffled);
        }
    };

    const canStreamSpotify = spotifyConnected && spotifyAccountProduct === 'premium' && streamingEnabled;

    const handlePlaySpotifyTrack = (track: { id: string; title: string; artists?: string[]; album?: string; durationMs?: number; artwork?: string }, e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!canStreamSpotify) return;
        const song = spotifyTrackToSong({
            id: track.id,
            name: track.title,
            artists: track.artists?.map(a => ({ name: a })),
            album: track.album ? { name: track.album, images: track.artwork ? [{ url: track.artwork }] : [] } : undefined,
            duration_ms: track.durationMs || 0,
        });
        playSong(song);
    };

    return (
        <div className="h-full relative animate-fade-in overflow-y-auto" id="artist-detail-scroll">
            <div
                className="absolute top-0 left-0 w-full h-[400px] z-0 opacity-40 pointer-events-none"
                style={{ background: getHeaderGradient() }}
            />

            <div className="relative z-10 px-4 py-6 pt-16 sm:p-8 sm:pt-16 flex flex-col md:flex-row gap-6 md:gap-8 items-start md:items-end">
                <button
                    type="button"
                    onClick={() => navigate(-1)}
                    className="absolute top-4 left-4 sm:top-6 sm:left-6 min-w-[32px] min-h-[32px] w-8 h-8 bg-surface-0/40 rounded-full flex items-center justify-center hover:bg-surface-0/60 text-text-main transition-all duration-200 z-20"
                    aria-label="Go back"
                >
                    <ArrowLeft size={20} />
                </button>

                <div
                    className="w-48 h-48 md:w-52 md:h-52 shadow-2xl flex-shrink-0 relative group cursor-pointer rounded-full overflow-hidden"
                    onContextMenu={(e) => openContextMenu(e, ContextMenuType.ARTIST, artistObject)}
                >
                    {imageUrl ? (
                        <img src={imageUrl} alt={decodedArtistName} className="w-full h-full object-cover" />
                    ) : (
                        <div
                            className="w-full h-full flex items-center justify-center text-white/30 text-display font-bold"
                            style={{ background: generateGradient(decodedArtistName) }}
                        >
                            {decodedArtistName.charAt(0)}
                        </div>
                    )}
                </div>

                <div className="flex flex-col gap-2 z-10 w-full min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-white">Artist</span>
                        {metadata && <span title="Metadata enhanced from Spotify or Plex cache" className="text-[10px] bg-white/20 px-2 py-0.5 rounded text-white font-medium">Enhanced</span>}
                    </div>
                    <h1
                        className="text-display font-bold text-white tracking-tight leading-tight line-clamp-2 drop-shadow-lg"
                        onContextMenu={(e) => openContextMenu(e, ContextMenuType.ARTIST, artistObject)}
                    >
                        {decodedArtistName}
                    </h1>
                    <div className="flex items-center flex-wrap gap-2 text-sm text-white font-medium mt-4 shadow-black drop-shadow-md">
                        <span>{pluralize(artistSongs.length, 'song')}</span>
                        <span className="w-1 h-1 bg-white rounded-full mx-1"></span>
                        <span>{pluralize(artistAlbums.length, 'album')}</span>
                        <span className="w-1 h-1 bg-white rounded-full mx-1"></span>
                        <span className="text-text-subtle">{durationHours > 0 ? `${durationHours} hr ${durationMin} min` : `${durationMin} min`}</span>
                    </div>
                    {spotifyArtist?.monthlyListeners !== undefined && (
                        <p className="text-sm text-text-secondary">{spotifyArtist.monthlyListeners.toLocaleString()} monthly listeners on Spotify</p>
                    )}
                </div>
            </div>

            <div className="relative z-10 px-4 sm:px-8 py-6 flex flex-wrap items-center gap-4 sm:gap-6">
                <button
                    type="button"
                    onClick={handlePlayAll}
                    className="w-14 h-14 shrink-0 bg-brand hover:bg-brand-hover rounded-full flex items-center justify-center hover:scale-105 transition-all duration-200 shadow-lg shadow-black/40 text-surface-0"
                    aria-label="Play all"
                >
                    <Play size={28} className="fill-current ml-1" />
                </button>
                <button
                    type="button"
                    onClick={handleShuffle}
                    className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center text-text-secondary hover:text-text-main transition-all duration-200 rounded-full"
                    title="Shuffle play"
                    aria-label="Shuffle play"
                >
                    <Shuffle size={28} />
                </button>
                <div className="relative">
                    <button
                        type="button"
                        onClick={(e) => openContextMenu(e, ContextMenuType.ARTIST, artistObject)}
                        className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center text-text-secondary hover:text-text-main transition-all duration-200 rounded-full"
                        aria-label="More options"
                    >
                        <MoreHorizontal size={32} />
                    </button>
                </div>
                {metadata?.url && (
                    <SpotifyExternalLink
                        href={metadata.url}
                        className="ml-auto flex items-center gap-2 text-xs font-bold text-text-secondary hover:text-white bg-white/5 hover:bg-white/10 px-4 py-2 rounded-full transition-all duration-200"
                    >
                        <ExternalLink size={14} /> Spotify
                    </SpotifyExternalLink>
                )}
            </div>

            {spotifyArtist?.biography && <div className="relative z-10 px-4 sm:px-8 pb-4">
                <SpotifyArtistAbout key={spotifyArtist.id} name={spotifyArtist.title} biography={spotifyArtist.biography} url={spotifyArtist.url} initiallyOpen />
            </div>}
            {!!spotifyArtist?.topTracks?.length && <div className="relative z-10 px-4 sm:px-8 pb-4">
                <details className="rounded-xl bg-surface-1 p-4 sm:p-6">
                    <summary className="cursor-pointer font-semibold">Top tracks on Spotify</summary>
                    <ol className="mt-2 divide-y divide-surface-border">
                        {spotifyArtist.topTracks.map((track, index) => (
                            <li key={track.id} className="flex items-center gap-3 py-2">
                                <span className="w-6 text-center text-text-subtle">{index + 1}</span>
                                {canStreamSpotify ? (
                                    <span
                                        onClick={(e) => handlePlaySpotifyTrack(track, e)}
                                        className="grow min-w-0 truncate text-brand hover:underline cursor-pointer"
                                    >
                                        {track.title}
                                    </span>
                                ) : (
                                    <SpotifyExternalLink href={track.url} className="grow min-w-0 truncate text-brand hover:underline">{track.title}</SpotifyExternalLink>
                                )}
                                {!!track.durationMs && <span className="text-text-secondary">{formatTime(track.durationMs / 1000)}</span>}
                            </li>
                        ))}
                    </ol>
                </details>
            </div>}
            {spotify?.unavailable && <p className="relative z-10 px-4 sm:px-8 pb-4 text-sm text-text-secondary">Spotify artist details are temporarily unavailable.</p>}

            <div className="px-8 pt-4 pb-6 relative z-10">
                <h2 className="text-xl font-bold text-text-main flex items-center gap-2">
                    <Disc size={20} className="text-text-secondary" /> Discography
                </h2>
            </div>

            {artistAlbums.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-12 text-center relative z-10">
                    <Disc size={64} className="text-text-subtle mb-4" />
                    <h3 className="text-lg font-bold text-text-main mb-2">No albums found</h3>
                    <p className="text-text-secondary">This artist doesn't have any albums in your library.</p>
                </div>
            ) : (
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-6 px-8 pb-32 relative z-10">
                    {artistAlbums.map((album) => {
                        const metadataKey = `${album.name}::${album.artist}`;
                        const albumMeta = albumMetadata[metadataKey];
                        const coverUrl = resolveAlbumArtwork(album.coverUrl, albumMeta?.coverUrl, album.plexBacked);

                        return (
                            <div
                                key={`${album.name}::${album.artist}`}
                                className="bg-surface-2 p-4 rounded-lg hover:bg-surface-3 transition-all group cursor-pointer border border-transparent hover:border-surface-border flex flex-col"
                                onClick={() => navigate(`/album/${encodeURIComponent(album.name)}/${encodeURIComponent(album.artist)}`)}
                                onContextMenu={(e) => openContextMenu(e, ContextMenuType.ALBUM, album)}
                            >
                                <div
                                    className="w-full aspect-square rounded-md mb-4 shadow-lg flex items-center justify-center text-display font-bold text-white/20 relative overflow-hidden bg-surface-3"
                                    style={{ background: coverBackground(coverUrl, album.name) }}
                                >
                                    {!coverUrl && <span className="z-10">{album.name.charAt(0)}</span>}
                                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                        <div className="w-12 h-12 bg-brand rounded-full flex items-center justify-center shadow-lg transform translate-y-4 group-hover:translate-y-0 transition-transform duration-300">
                                            <svg className="w-6 h-6 text-black fill-current ml-1" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                                        </div>
                                    </div>
                                </div>
                                <h4 className="font-bold truncate text-text-main mb-1">{album.name}</h4>
                                <div className="flex justify-between items-center mt-auto">
                                    <p className="text-sm text-text-secondary">{pluralize(album.songCount, 'song')}</p>
                                    {albumMeta?.releaseDate && (
                                        <span className="text-[10px] text-text-subtle font-mono">{new Date(albumMeta.releaseDate).getFullYear()}</span>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};
