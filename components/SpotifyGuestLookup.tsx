import React, { useEffect, useRef, useState } from 'react';
import { parseSpotifyLink } from '../lib/spotifyLinks';
import { useStore } from '../store';
import { formatTime } from '../utils';
import { Button } from './ui/Button';
import { TextInput } from './ui/TextInput';

type GuestMetadata = {
    kind: string;
    id: string;
    url: string;
    title: string;
    artwork?: string;
    artists?: string[];
    album?: string;
    durationMs?: number;
    releaseDate?: string;
};

const lookupErrors: Record<number, string> = {
    404: 'Public Spotify metadata is unavailable for this link.',
    429: 'Spotify is temporarily rate limiting lookups. Try again in a moment.',
};
const lookupFailure = 'Spotify metadata lookup failed. Try again.';

export function SpotifyGuestLookup() {
    const [input, setInput] = useState('');
    const [result, setResult] = useState<GuestMetadata>();
    const [tracks, setTracks] = useState<GuestMetadata[]>([]);
    const [message, setMessage] = useState('');
    const active = useRef<AbortController | null>(null);
    useEffect(() => () => active.current?.abort(), []);
    const localCopy = useStore(state => result?.kind === 'track' && result.id
        ? state.songs?.find(song => song.spotifyId === result.id && !song.isStreaming
            && (song.source === 'local' || !song.source) && (song.url || song.fileHandle))
        : undefined);
    const playSong = useStore(state => state.playSong);

    function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        active.current?.abort();
        setResult(undefined);
        setTracks([]);
        const value = input.trim();
        const link = parseSpotifyLink(value);
        if (link) {
            void lookup(`${link.type}/${link.id}`);
        } else if (/^(?:https?:\/\/|spotify:)/i.test(value)) {
            setMessage('Paste a direct Spotify track, album, artist, or playlist link.');
        } else if (value) {
            void lookup(`search?${new URLSearchParams({ q: value })}`, true);
        } else {
            setMessage('Enter a track name or paste a Spotify link.');
        }
    }

    async function lookup(path: string, search = false) {
        active.current?.abort();
        setResult(undefined);
        const controller = new AbortController();
        active.current = controller;
        setMessage(search ? 'Searching Spotify…' : 'Looking up Spotify metadata…');
        try {
            const response = await fetch(`/api/spotify/guest/${path}`, { signal: controller.signal });
            if (!response.ok) {
                if (!controller.signal.aborted) {
                    const searchError = response.status === 400 ? 'Try a shorter search term.' : 'Spotify search failed. Try again.';
                    setMessage(lookupErrors[response.status] ?? (search ? searchError : lookupFailure));
                }
                return;
            }
            const data = await response.json();
            if (controller.signal.aborted) return;
            if (search) {
                const results: GuestMetadata[] = data.tracks;
                setTracks(results);
                setMessage(results.length === 0 ? 'No tracks found.' : '');
            } else {
                setResult(data);
                setMessage('');
            }
        } catch {
            if (!controller.signal.aborted) setMessage(search ? 'Spotify search failed. Try again.' : lookupFailure);
        } finally {
            if (active.current === controller) active.current = null;
        }
    }

    return (
        <section aria-label="Public Spotify catalog" className="w-full max-w-xl mb-8 text-left">
            <form onSubmit={submit} className="space-y-2">
                <label htmlFor="spotify-guest-link" className="text-text-secondary">Track name or Spotify link</label>
                <div className="flex flex-wrap gap-2">
                    <TextInput id="spotify-guest-link" className="grow min-w-0" value={input}
                        onChange={event => setInput(event.target.value)} placeholder="Search tracks or paste a Spotify link" />
                    <Button type="submit" variant="primary">Search</Button>
                </div>
            </form>
            <p role="status" className="mt-2 text-text-secondary">{message}</p>
            {result && (
                <div className="mt-3 flex items-center gap-4 rounded-xl bg-surface-2 p-4">
                    {result.artwork && <img src={result.artwork} alt="" className="h-16 w-16 rounded object-cover" />}
                    <div className="min-w-0">
                        <p className="capitalize text-text-secondary">Spotify {result.kind}</p>
                        <p className="break-words font-semibold">{result.title}</p>
                        <p className="break-words text-text-secondary">
                            {[result.artists?.join(', '), result.album, result.releaseDate,
                                result.durationMs ? formatTime(result.durationMs / 1000) : undefined].filter(Boolean).join(' · ')}
                        </p>
                        {localCopy && <Button size="sm" onClick={() => void playSong(localCopy)} className="mr-3">Play local copy</Button>}
                        <a href={result.url} target="_blank" rel="noreferrer" className="text-brand underline">Open in Spotify</a>
                    </div>
                </div>
            )}
            {tracks.length > 0 && (
                <ul aria-label="Spotify track results" className="mt-3 max-h-64 overflow-y-auto rounded-xl bg-surface-2 divide-y divide-surface-3">
                    {tracks.map(track => (
                        <li key={track.id}>
                            <Button variant="ghost" className="w-full !items-start !rounded-none flex-col !gap-0 text-left"
                                onClick={() => void lookup(`track/${track.id}`)}>
                                <span>{track.title}</span>
                                <span className="text-text-secondary">{track.artists?.join(', ')}</span>
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
