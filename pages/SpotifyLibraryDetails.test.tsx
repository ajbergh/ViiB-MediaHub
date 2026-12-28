// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStore } from '../store';
import type { Song } from '../types';
import { AlbumDetail } from './AlbumDetail';
import { ArtistDetail } from './ArtistDetail';

vi.mock('react-virtuoso', () => ({
    Virtuoso: ({ components: { Header }, context, data, itemContent }: {
        components: { Header: React.ComponentType<{ context: unknown }> };
        context: unknown;
        data: unknown[];
        itemContent: (index: number, item: unknown) => React.ReactNode;
    }) => <><Header context={context} />{data.map((item, index) => <React.Fragment key={index}>{itemContent(index, item)}</React.Fragment>)}</>,
}));

const artist = 'A$AP Rocky';
const artistId = '13ubrt8QOOCPljQ2FL1Kca';
const albumId = '2noRn2Aes5aoNVsU6iWThc';
const trackId = '11dFghVXANMlKmJXsNCbNl';
const firstSong: Song = { id: 'local', title: 'Local track', artist, album: 'Local album', duration: 180, url: '/api/audio/local', addedAt: 1, spotifyId: trackId };
const initialState = useStore.getState();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useStore.setState({ spotifyConnected: false, songs: [firstSong], fetchArtistMetadata: vi.fn(async () => true), fetchAlbumMetadata: vi.fn(async () => true) });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useStore.setState(initialState, true);
    vi.unstubAllGlobals();
});

async function mount(path: string) {
    await act(async () => root.render(<MemoryRouter initialEntries={[path]}><Routes>
        <Route path="/artist/:artistName" element={<ArtistDetail />} />
        <Route path="/album/:albumName/:artistName" element={<AlbumDetail />} />
    </Routes></MemoryRouter>));
}

it('shows an open Spotify bio on the library artist page with a saved link and no account', async () => {
    const url = `https://open.spotify.com/artist/${artistId}`;
    useStore.setState({ artistMetadata: { [artist]: { name: artist, url, imageUrl: '', fetchedAt: 1 } } });
    const fetchDetails = vi.fn(async () => Response.json({ kind: 'artist', id: artistId, title: artist, url,
        biography: 'A public artist biography.', monthlyListeners: 1234,
        topTracks: [{ id: trackId, title: 'Spotify top track', url: 'https://open.spotify.com/track/' + trackId }],
    }));
    vi.stubGlobal('fetch', fetchDetails);
    await mount(`/artist/${encodeURIComponent(artist)}`);
    expect(fetchDetails).toHaveBeenCalledExactlyOnceWith(`/api/spotify/guest/artist/${artistId}?cache=prefer`, { signal: expect.any(AbortSignal) });
    expect(host.querySelector('details[open]')?.textContent).toContain('A public artist biography.');
    expect(host.textContent).toContain('1,234 monthly listeners on Spotify');
    expect(host.textContent).toContain('Spotify top track');
    expect(host.textContent).toContain('Discography');
});

it('ignores artist metadata when its stored Spotify ID and link disagree', async () => {
    useStore.setState({ artistMetadata: { [artist]: { name: artist, spotifyId: artistId,
        url: 'https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi', imageUrl: '', fetchedAt: 1,
    } } });
    const fetchDetails = vi.fn();
    vi.stubGlobal('fetch', fetchDetails);
    await mount(`/artist/${encodeURIComponent(artist)}`);
    expect(fetchDetails).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Discography');
});

it('renders saved artist details immediately and keeps them if Spotify is offline', async () => {
    const url = `https://open.spotify.com/artist/${artistId}`;
    useStore.setState({ artistMetadata: { [artist]: { name: artist, url, imageUrl: '', fetchedAt: 1 } } });
    let failRefresh!: (error: Error) => void;
    const refreshing = new Promise<Response>((_, reject) => { failRefresh = reject; });
    const fetchDetails = vi.fn((path: string) => path.endsWith('?cache=prefer')
        ? Promise.resolve(Response.json({ kind: 'artist', id: artistId, title: artist, url, biography: 'Saved bio.' },
            { headers: { 'X-ViiB-Spotify-Cache': 'stale' } }))
        : refreshing);
    vi.stubGlobal('fetch', fetchDetails);
    await mount(`/artist/${encodeURIComponent(artist)}`);
    expect(host.querySelector('details[open]')?.textContent).toContain('Saved bio.');
    expect(fetchDetails.mock.calls.map(([path]) => path)).toEqual([
        `/api/spotify/guest/artist/${artistId}?cache=prefer`,
        `/api/spotify/guest/artist/${artistId}`,
    ]);
    await act(async () => failRefresh(new Error('Offline')));
    expect(host.querySelector('details[open]')?.textContent).toContain('Saved bio.');
    expect(host.textContent).not.toContain('temporarily unavailable');
});

it('shows the label and marks only exact track matches in a library album', async () => {
    useStore.setState({ songs: [firstSong, { ...firstSong, id: 'different', title: 'Another local track', spotifyId: undefined }],
        albumMetadata: { [`Local album::${artist}`]: { name: 'Local album', artist, spotifyId: albumId,
            url: '', releaseDate: '', coverUrl: '', fetchedAt: 1 } },
    });
    const fetchDetails = vi.fn(async () => Response.json({ kind: 'album', id: albumId, title: 'Local album',
        label: 'Fixture Records', releaseDate: '2001-03-12', collection: { tracks: [{ id: trackId, explicit: true }], total: 1 },
    }));
    vi.stubGlobal('fetch', fetchDetails);
    await mount(`/album/Local%20album/${encodeURIComponent(artist)}`);
    expect(fetchDetails).toHaveBeenCalledExactlyOnceWith(`/api/spotify/guest/album/${albumId}?cache=prefer`, { signal: expect.any(AbortSignal) });
    expect(host.textContent).toContain('Fixture Records · Spotify');
    expect(host.textContent).toContain('2001');
    expect(host.textContent?.match(/Explicit/g)).toHaveLength(1);
});
