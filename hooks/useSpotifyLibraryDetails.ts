import { useEffect, useState } from 'react';
import { readSpotifyLibraryDetails, spotifyLibraryEntityId, type GuestSpotifyMetadata, type SpotifyLibraryEntity } from '../services/spotifyGuest';

type Details = { id: string; kind: SpotifyLibraryEntity; data?: GuestSpotifyMetadata; unavailable?: boolean };

export function useSpotifyLibraryDetails(kind: SpotifyLibraryEntity, metadata: { spotifyId?: string; url: string } | undefined) {
    const id = spotifyLibraryEntityId(kind, metadata);
    const [result, setResult] = useState<Details>();

    useEffect(() => {
        if (!id) return;
        const controller = new AbortController();
        const { signal } = controller;
        void readSpotifyLibraryDetails(kind, id, signal).then(data => {
            if (!signal.aborted) setResult({ id, kind, data });
        }, () => {
            if (!signal.aborted) setResult({ id, kind, unavailable: true });
        });
        return () => controller.abort();
    }, [id, kind]);

    return result?.id === id && result?.kind === kind ? result : undefined;
}
