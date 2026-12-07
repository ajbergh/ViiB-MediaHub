import type { GuestSpotifyMetadata } from '../services/spotifyGuest';
import type { Song } from '../types';

export type SpotifyCrateMatch = {
    track: GuestSpotifyMetadata | null;
    candidates: Song[];
    method: 'id' | 'metadata' | 'missing' | 'unavailable';
    suggestedId?: string;
};

// Keep version words such as live, remix and edit when comparing recordings.
function recordingText(value: string) {
    return value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function matchSpotifyCrate(tracks: (GuestSpotifyMetadata | null)[], songs: Song[]): SpotifyCrateMatch[] {
    const bySpotifyId = new Map<string, Song[]>();
    const byTitle = new Map<string, Song[]>();
    function index(map: Map<string, Song[]>, key: string, song: Song) {
        const matches = map.get(key);
        if (matches) matches.push(song);
        else map.set(key, [song]);
    }
    for (const song of songs) {
        if (song.isStreaming || (song.source && song.source !== 'local') || !(song.url || song.fileHandle)) continue;
        if (song.spotifyId) index(bySpotifyId, song.spotifyId, song);
        index(byTitle, recordingText(song.title), song);
    }

    return tracks.map(track => {
        if (!track) return { track, candidates: [], method: 'unavailable' };
        const exact = bySpotifyId.get(track.id);
        if (exact?.length) return { track, candidates: exact, method: 'id', suggestedId: exact.length === 1 ? exact[0].id : undefined };

        const title = recordingText(track.title);
        const artistNames = track.artists?.map(recordingText).filter(Boolean) ?? [];
        const seconds = (track.durationMs ?? 0) / 1000;
        if (!title || !artistNames.length || seconds <= 0) return { track, candidates: [], method: 'missing' };
        const allArtists = artistNames.join(' ');
        const candidates = (byTitle.get(title) ?? []).filter(song => {
            const localArtist = recordingText(song.artist || song.albumArtist || '');
            const tolerance = Math.min(3, Math.max(2, song.duration * .005));
            return song.duration > 0 && (localArtist === artistNames[0] || localArtist === allArtists)
                && Math.abs(song.duration - seconds) <= tolerance;
        });
        if (!candidates.length) return { track, candidates, method: 'missing' };
        return { track, candidates, method: 'metadata', suggestedId: candidates.length === 1 && !candidates[0].spotifyId ? candidates[0].id : undefined };
    });
}
