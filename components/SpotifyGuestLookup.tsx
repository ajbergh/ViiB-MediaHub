import React, { useEffect, useRef, useState } from 'react';
import { parseSpotifyLink } from '../lib/spotifyLinks';
import { Button } from './ui/Button';
import { TextInput } from './ui/TextInput';

type GuestMetadata = {
    kind: string;
    url: string;
    title: string;
    artwork?: string;
};

const lookupErrors: Record<number, string> = {
    404: 'Public Spotify metadata is unavailable for this link.',
    429: 'Spotify is temporarily rate limiting lookups. Try again in a moment.',
};
const lookupFailure = 'Spotify metadata lookup failed. Try again.';

export function SpotifyGuestLookup() {
    const [input, setInput] = useState('');
    const [result, setResult] = useState<GuestMetadata>();
    const [message, setMessage] = useState('');
    const active = useRef<AbortController | null>(null);
    useEffect(() => () => active.current?.abort(), []);

    async function lookup(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        active.current?.abort();
        setResult(undefined);
        const link = parseSpotifyLink(input);
        if (!link) {
            setMessage('Paste a direct Spotify track, album, artist, or playlist link.');
            return;
        }

        const controller = new AbortController();
        active.current = controller;
        setMessage('Looking up Spotify metadata…');
        try {
            const response = await fetch(`/api/spotify/guest/${link.type}/${link.id}`, { signal: controller.signal });
            if (!response.ok) {
                if (!controller.signal.aborted) setMessage(lookupErrors[response.status] ?? lookupFailure);
                return;
            }
            const metadata: GuestMetadata = await response.json();
            if (controller.signal.aborted) return;
            setResult(metadata);
            setMessage('');
        } catch {
            if (!controller.signal.aborted) setMessage(lookupFailure);
        } finally {
            if (active.current === controller) active.current = null;
        }
    }

    return (
        <section aria-label="Public Spotify link lookup" className="w-full max-w-xl mb-8 text-left">
            <form onSubmit={lookup} className="space-y-2">
                <label htmlFor="spotify-guest-link" className="text-text-secondary">Spotify link or URI</label>
                <div className="flex flex-wrap gap-2">
                    <TextInput id="spotify-guest-link" className="grow min-w-0" value={input}
                        onChange={event => setInput(event.target.value)} placeholder="https://open.spotify.com/…" />
                    <Button type="submit" variant="primary">Look up</Button>
                </div>
            </form>
            <p role="status" className="mt-2 text-text-secondary">{message}</p>
            {result && (
                <div className="mt-3 flex items-center gap-4 rounded-xl bg-surface-2 p-4">
                    {result.artwork && <img src={result.artwork} alt="" className="h-16 w-16 rounded object-cover" />}
                    <div className="min-w-0">
                        <p className="capitalize text-text-secondary">Spotify {result.kind}</p>
                        <p className="break-words font-semibold">{result.title}</p>
                        <a href={result.url} target="_blank" rel="noreferrer" className="text-brand underline">Open in Spotify</a>
                    </div>
                </div>
            )}
        </section>
    );
}
