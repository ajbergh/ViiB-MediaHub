import { parseSpotifyLink } from '../lib/spotifyLinks';

export type GuestSpotifyMetadata = {
    kind: string;
    id: string;
    url: string;
    title: string;
    artwork?: string;
    artists?: string[];
    album?: string;
    durationMs?: number;
    releaseDate?: string;
    owner?: string;
    biography?: string;
    monthlyListeners?: number;
    topTracks?: GuestSpotifyMetadata[];
    label?: string;
    discNumber?: number;
    trackNumber?: number;
    explicit?: boolean;
    collection?: { tracks: (GuestSpotifyMetadata | null)[]; total: number };
};

export type SpotifyLibraryEntity = 'artist' | 'album';
type SpotifyLink = { spotifyId?: string; url: string };

export function spotifyLibraryEntityId(kind: SpotifyLibraryEntity, metadata: SpotifyLink | undefined) {
    if (!metadata) return undefined;
    const link = parseSpotifyLink(metadata.url);
    const stored = metadata.spotifyId && /^[A-Za-z0-9]{22}$/.test(metadata.spotifyId) ? metadata.spotifyId : undefined;
    if (!link) return stored;
    if (link.type !== kind || (stored && stored !== link.id)) return undefined;
    return link.id;
}

export async function readSpotifyLibraryDetails(kind: SpotifyLibraryEntity, id: string, signal: AbortSignal, preferLocal: boolean) {
    const response = await fetch(`/api/spotify/guest/${kind}/${id}${preferLocal ? '?cache=prefer' : ''}`, { signal });
    if (!response.ok) throw new Error('Spotify details unavailable');
    const data: GuestSpotifyMetadata = await response.json();
    if (data.kind !== kind || data.id !== id) throw new Error('Spotify returned a different resource');
    return { data, stale: response.headers.get('X-ViiB-Spotify-Cache') === 'stale' };
}
