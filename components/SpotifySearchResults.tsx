import React from 'react';
import { Music } from 'lucide-react';
import { Button } from './ui/Button';

export const spotifySearchCategories = [
    ['tracks', 'Tracks'], ['albums', 'Albums'], ['artists', 'Artists'], ['playlists', 'Playlists'],
] as const;

export type SpotifySearchCategory = typeof spotifySearchCategories[number][0];

export function SpotifySearchCategories({ active, counts, onChange }: {
    active: SpotifySearchCategory;
    counts: Partial<Record<SpotifySearchCategory, number>>;
    onChange: (category: SpotifySearchCategory) => void;
}) {
    return (
        <div role="group" aria-label="Spotify result categories" className="flex gap-2 flex-wrap">
            {spotifySearchCategories.map(([category, label]) => (
                <Button key={category} onClick={() => onChange(category)} aria-pressed={active === category}
                    variant={active === category ? 'primary' : 'secondary'} className="px-4 py-2 text-sm font-medium">
                    {label}{counts[category] ? ` (${counts[category]})` : ''}
                </Button>
            ))}
        </div>
    );
}

export const spotifyCatalogCardClass = 'bg-surface-1 hover:bg-surface-2 p-4 rounded-lg transition-colors group relative cursor-pointer';

export function SpotifyCatalogGrid({ columns, children }: { columns: number; children: React.ReactNode }) {
    return (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-[repeat(var(--card-cols,5),minmax(0,1fr))] gap-4"
            style={{ '--card-cols': columns } as React.CSSProperties}>
            {children}
        </div>
    );
}

export function SpotifyCatalogCover({ artwork, alt = '', children }: { artwork?: string; alt?: string; children?: React.ReactNode }) {
    return (
        <div className="aspect-square mb-4 relative shadow-lg rounded-md overflow-hidden bg-surface-3">
            {artwork ? <img src={artwork} alt={alt} className="w-full h-full object-cover" />
                : <div className="w-full h-full flex items-center justify-center"><Music size={40} className="text-text-subtle" /></div>}
            {children}
        </div>
    );
}
