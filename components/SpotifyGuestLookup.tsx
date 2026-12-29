import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Music, Search } from 'lucide-react';
import { parseSpotifyLink } from '../lib/spotifyLinks';
import { useStore } from '../store';
import { formatTime } from '../utils';
import type { GuestSpotifyMetadata as GuestMetadata } from '../services/spotifyGuest';
import { SpotifyArtistAbout } from './SpotifyArtistAbout';
import { SpotifyGuestCrate } from './SpotifyGuestCrate';
import { SpotifyExternalLink } from './SpotifyExternalLink';
import { SpotifyCatalogCover, SpotifyCatalogGrid, spotifyCatalogCardClass, SpotifySearchCategories, spotifySearchCategories, type SpotifySearchCategory } from './SpotifySearchResults';
import { Button } from './ui/Button';
import { CardSizeSlider } from './ui/CardSizeSlider';
import { TextInput } from './ui/TextInput';

type GuestSearchResults = Partial<Record<SpotifySearchCategory, GuestMetadata[]>> & {
    next?: Partial<Record<SpotifySearchCategory, number>>;
};

const guestSearchTypes = spotifySearchCategories.map(([category]) => category.slice(0, -1)).join(',');
const lookupErrors: Record<number, string> = {
    404: 'Public Spotify metadata is unavailable for this link.',
    429: 'Spotify is temporarily rate limiting lookups. Try again in a moment.',
};

function TrackArtwork({ artwork }: { artwork?: string }) {
    return <span className="w-10 h-10 rounded overflow-hidden shrink-0 bg-surface-3 flex items-center justify-center">
        {artwork ? <img src={artwork} alt="" className="w-full h-full object-cover" /> : <Music size={16} className="text-text-subtle" />}
    </span>;
}

function GuestTrackList({ tracks, label }: { tracks: (GuestMetadata | null)[]; label: string }) {
    const showDiscs = tracks.some(track => (track?.discNumber ?? 0) > 1);
    let disc: number | undefined;
    return (
        <ol aria-label={label} className="bg-surface-1 rounded-xl overflow-hidden">
            {tracks.map((track, index) => {
                const discBreak = showDiscs && track?.discNumber !== undefined && track.discNumber !== disc;
                if (discBreak) disc = track.discNumber;
                return <React.Fragment key={index}>
                    {discBreak && <li className="px-3 pt-3 text-sm font-semibold text-text-secondary">Disc {disc}</li>}
                    <li className="flex items-center gap-3 p-3 border-b border-surface-border last:border-0">
                        <span className="w-6 shrink-0 text-center text-text-subtle">{track?.trackNumber ?? index + 1}</span>
                        {track ? <><TrackArtwork artwork={track.artwork} />
                            <div className="grow min-w-0"><div className="truncate">{track.title}</div>
                                <div className="text-sm text-text-secondary truncate">
                                    {track.explicit && <span className="mr-2 rounded bg-surface-3 px-1 text-xs">Explicit</span>}
                                    {track.artists?.join(', ')}
                                </div>
                            </div>
                            {track.durationMs ? <span className="hidden sm:block text-sm text-text-subtle font-mono">{formatTime(track.durationMs / 1000)}</span> : null}
                            <SpotifyExternalLink href={track.url} aria-label={`Open ${track.title} in Spotify`}
                                className="text-brand text-sm underline shrink-0">Open in Spotify</SpotifyExternalLink>
                        </> : <span className="text-text-secondary">Unavailable track</span>}
                    </li>
                </React.Fragment>;
            })}
        </ol>
    );
}

export function SpotifyGuestLookup({ cardColumns, onCardColumnsChange }: {
    cardColumns: number;
    onCardColumnsChange: (columns: number) => void;
}) {
    const [input, setInput] = useState('');
    const [query, setQuery] = useState('');
    const [result, setResult] = useState<GuestMetadata>();
    const [results, setResults] = useState<GuestSearchResults>();
    const [category, setCategory] = useState<SpotifySearchCategory>('tracks');
    const [message, setMessage] = useState('');
    const active = useRef<AbortController | null>(null);
    const heading = useRef<HTMLHeadingElement>(null);
    const returnFocus = useRef<string | undefined>(undefined);
    useEffect(() => () => active.current?.abort(), []);
    useEffect(() => {
        if (result) heading.current?.focus();
        else if (returnFocus.current) {
            document.getElementById(returnFocus.current)?.focus();
            returnFocus.current = undefined;
        }
    }, [result]);
    const localCopy = useStore(state => result?.kind === 'track' && result.id
        ? state.songs?.find(song => song.spotifyId === result.id && !song.isStreaming
            && (song.source === 'local' || !song.source) && (song.url || song.fileHandle))
        : undefined);
    const playSong = useStore(state => state.playSong);

    function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        active.current?.abort();
        setResult(undefined);
        setResults(undefined);
        const value = input.trim();
        const link = parseSpotifyLink(value);
        if (link) {
            void lookup(link.type, link.id);
        } else if (/^(?:https?:\/\/|spotify:)/i.test(value)) {
            setMessage('Paste a direct Spotify track, album, artist, or playlist link.');
        } else if (value) {
            setQuery(value);
            void search(value);
        } else {
            setMessage('Enter a search term or paste a Spotify link.');
        }
    }

    async function request<T>(path: string, pending: string, failed: string, apply: (data: T) => void) {
        active.current?.abort();
        const controller = new AbortController();
        active.current = controller;
        setMessage(pending);
        try {
            const response = await fetch(`/api/spotify/guest/${path}`, { signal: controller.signal });
            if (!response.ok) {
                if (!controller.signal.aborted) setMessage(lookupErrors[response.status] ?? failed);
                return;
            }
            const data: T = await response.json();
            if (controller.signal.aborted) return;
            apply(data);
            setMessage('');
        } catch {
            if (!controller.signal.aborted) setMessage(failed);
        } finally {
            if (active.current === controller) active.current = null;
        }
    }

    function lookup(kind: string, id: string) {
        return request<GuestMetadata>(`${kind}/${id}`, 'Looking up Spotify metadata…', 'Spotify metadata lookup failed. Try again.', setResult);
    }

    function search(term: string, page?: { category: SpotifySearchCategory; offset: number }) {
        const params = new URLSearchParams({ q: term, type: page ? page.category.slice(0, -1) : guestSearchTypes });
        if (page) params.set('offset', String(page.offset));
        return request<GuestSearchResults>(`search?${params}`, 'Searching Spotify…', 'Spotify search failed. Try again.', data => {
            if (!page) {
                setResults(data);
                return;
            }
            setResults(previous => {
                const items = [...(previous?.[page.category] ?? [])];
                const seen = new Set(items.map(item => item.id));
                for (const item of data[page.category] ?? []) {
                    if (seen.has(item.id)) continue;
                    items.push(item);
                    seen.add(item.id);
                }
                return { ...previous, [page.category]: items, next: { ...previous?.next, [page.category]: data.next?.[page.category] } };
            });
        });
    }

    function backToResults() {
        returnFocus.current = `spotify-guest-hit-${result?.id}`;
        setResult(undefined);
    }

    const hits = results?.[category] ?? [];
    const nextOffset = results?.next?.[category];
    return (
        <section aria-label="Public Spotify catalog" className="pb-16">
            <form onSubmit={submit} className="flex flex-wrap gap-2 w-full max-w-3xl mb-4">
                <TextInput id="spotify-guest-link" aria-label="Search Spotify or paste a link" className="grow min-w-0" value={input}
                    leftIcon={<Search size={22} className="text-text-secondary" />}
                    onChange={event => setInput(event.target.value)} placeholder="Search Spotify for songs, albums, artists, or playlists..." />
                <Button type="submit" variant="primary">Search</Button>
            </form>
            <p role="status" className="text-text-secondary">{message}</p>
            {!result && !results && !message && (
                <div className="max-w-3xl rounded-xl border border-dashed border-surface-border bg-surface-1 p-6 text-sm text-text-secondary">
                    <p className="font-medium text-text-main">Try a search or paste a Spotify link</p>
                    <p className="mt-1">Works for public tracks, albums, artists, and playlists without a Spotify account. Local copies you already own can be played from matching track results.</p>
                </div>
            )}
            {result && (
                <div className="space-y-4 mt-4">
                    {results && <Button variant="ghost" leftIcon={<ArrowLeft size={16} />} onClick={backToResults}>Back to results</Button>}
                    <div className="flex items-center gap-4 sm:gap-6 rounded-xl bg-surface-1 p-4 sm:p-6">
                        {result.artwork && <img src={result.artwork} alt="" className="w-20 h-20 sm:w-32 sm:h-32 rounded-md object-cover shrink-0" />}
                        <div className="min-w-0">
                            <p className="capitalize text-text-secondary">Spotify {result.kind}</p>
                            <h2 ref={heading} tabIndex={-1} className="break-words text-section font-semibold">{result.title}</h2>
                            <p className="break-words text-text-secondary">
                                {[result.artists?.join(', '), result.album, result.owner, result.releaseDate, result.label,
                                    result.durationMs ? formatTime(result.durationMs / 1000) : undefined].filter(Boolean).join(' · ')}
                            </p>
                            {result.monthlyListeners !== undefined && <p className="text-text-secondary">{result.monthlyListeners.toLocaleString()} monthly listeners</p>}
                            {result.explicit && <p className="text-sm text-text-secondary">Explicit</p>}
                            <div className="mt-2 flex items-center flex-wrap gap-3">
                                {localCopy && <Button size="sm" onClick={() => void playSong(localCopy)}>Play local copy</Button>}
                                <SpotifyExternalLink href={result.url} className="text-brand underline">Open in Spotify</SpotifyExternalLink>
                            </div>
                            {!result.collection && (result.kind === 'album' || result.kind === 'playlist') && (
                                <p className="mt-2 text-sm text-text-secondary">The track list is unavailable in MediaHub.</p>
                            )}
                        </div>
                    </div>
                    {result.kind === 'playlist' && <SpotifyGuestCrate key={result.id} playlist={result} />}
                    {result.biography && <SpotifyArtistAbout name={result.title} biography={result.biography} url={result.url} />}
                    {!!result.topTracks?.length && <section>
                        <h3 className="font-semibold mb-2">Top tracks</h3>
                        <GuestTrackList tracks={result.topTracks} label="Artist top tracks" />
                    </section>}
                    {result.collection && <div>
                        <h3 className="font-semibold mb-2">
                            {result.collection.tracks.length < result.collection.total
                                ? `First ${result.collection.tracks.length} of ${result.collection.total} tracks` : `${result.collection.total} tracks`}
                        </h3>
                        <GuestTrackList tracks={result.collection.tracks} label="Collection tracks" />
                    </div>}
                </div>
            )}
            {results && <div hidden={Boolean(result)}>
                <div className="flex flex-wrap items-center justify-between gap-3 my-4">
                    <SpotifySearchCategories active={category} onChange={setCategory} counts={Object.fromEntries(
                        spotifySearchCategories.map(([key]) => [key, results[key]?.length]),
                    )} />
                    {category !== 'tracks' && hits.length > 0 && <CardSizeSlider value={cardColumns} onChange={onCardColumnsChange} />}
                </div>
                {category === 'tracks' && hits.length > 0 && (
                    <ul aria-label="Spotify track results" className="bg-surface-1 rounded-xl overflow-hidden">
                        {hits.map((track, index) => <li key={track.id} className="border-b border-surface-border last:border-0">
                            <button type="button" id={`spotify-guest-hit-${track.id}`} className="w-full flex items-center gap-3 p-3 text-left hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
                                onClick={() => void lookup(track.kind, track.id)}>
                                <span className="w-6 shrink-0 text-center text-text-subtle">{index + 1}</span>
                                <TrackArtwork artwork={track.artwork} />
                                <span className="grow min-w-0">
                                    <span className="block font-medium truncate">{track.title}</span>
                                    <span className="block text-sm text-text-secondary truncate">{track.artists?.join(', ')}</span>
                                </span>
                                {track.durationMs ? <span className="text-sm text-text-subtle font-mono">{formatTime(track.durationMs / 1000)}</span> : null}
                            </button>
                        </li>)}
                    </ul>
                )}
                {category !== 'tracks' && hits.length > 0 && <SpotifyCatalogGrid columns={cardColumns}>
                    {hits.map(item => <button key={item.id} type="button" id={`spotify-guest-hit-${item.id}`}
                        className={`${spotifyCatalogCardClass} min-w-0 text-left focus-visible:ring-2 focus-visible:ring-brand`}
                        onClick={() => void lookup(item.kind, item.id)}>
                        <SpotifyCatalogCover artwork={item.artwork} />
                        <span className="block font-semibold truncate">{item.title}</span>
                        <span className="block text-sm text-text-secondary truncate">{item.artists?.join(', ') || item.owner}</span>
                    </button>)}
                </SpotifyCatalogGrid>}
                {hits.length === 0 && <p className="text-text-secondary">No {category} found.</p>}
                {nextOffset !== undefined && <Button className="mt-4" onClick={() => void search(query, { category, offset: nextOffset })}>Load more</Button>}
            </div>}
        </section>
    );
}
