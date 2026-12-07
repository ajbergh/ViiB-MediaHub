import React from 'react';
import { SpotifyExternalLink } from './SpotifyExternalLink';

export function SpotifyArtistAbout({ name, biography, url, initiallyOpen }: { name: string; biography: string; url: string; initiallyOpen?: boolean }) {
    return (
        <details open={initiallyOpen} className="rounded-xl bg-surface-1 p-4 sm:p-6">
            <summary className="cursor-pointer font-semibold">About {name}</summary>
            <p className="mt-3 max-w-prose break-words text-text-secondary">{biography}</p>
            <SpotifyExternalLink href={url} className="mt-3 inline-block text-brand underline">View artist on Spotify</SpotifyExternalLink>
        </details>
    );
}
