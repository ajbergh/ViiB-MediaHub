// @vitest-environment jsdom
/** Tests Spotify browsing, search, paging, and account/session changes. */

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpotifySearchOptions } from '../services/spotifyService';
import { useStore } from '../store';
import { Spotify } from './Spotify';
import { SpotifyRateLimitError, SpotifyApiError } from '../lib/spotifyErrors';

const mocks = vi.hoisted(() => ({
    search: vi.fn(), profile: vi.fn(), status: vi.fn(), songs: vi.fn(),
    recent: vi.fn(), albums: vi.fn(), playlists: vi.fn(),
}));
vi.mock('../services/spotifyService', () => ({
    SpotifyService: {
        search: mocks.search,
        getUserProfile: mocks.profile,
        getRecentlyPlayed: mocks.recent,
        getSavedAlbums: mocks.albums,
        getSavedPlaylists: mocks.playlists,
    },
}));
vi.mock('../services/api', () => ({ api: { getSpotifyAuthStatus: mocks.status } }));
vi.mock('../services/libraryService', () => ({ libraryService: { getAllSongs: mocks.songs } }));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
}

function results(name: string) {
    return {
        tracks: {
            items: [{
                id: name, name, duration_ms: 180000,
                artists: [{ id: 'fixture-artist', name: 'Fixture Artist' }],
                album: { id: 'fixture-album', name: 'Fixture Album', images: [] },
            }],
            next: null,
        },
        albums: { items: [], next: null },
        artists: { items: [], next: null },
        playlists: { items: [], next: null },
    };
}

type Results = ReturnType<typeof results>;
const initialState = useStore.getState();
let root: Root | undefined;
let host: HTMLDivElement;
let profile: ReturnType<typeof deferred<null>>;
let requests: Array<{
    query: string;
    options: SpotifySearchOptions;
    final: ReturnType<typeof deferred<Results>>;
}>;

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useStore.setState({
        spotifyConnected: false, spotifySessionGeneration: 0, spotifyAuthRequired: false,
        spotifyUser: null, spotifySearchQuery: '', spotifySearchResults: null,
        spotifyLastSearchedQuery: '', spotifyRecentlyPlayed: null,
        spotifySavedAlbums: null, spotifySavedPlaylists: null, spotifyCacheGeneration: -1,
        spotifyActiveTab: 'search',
    });
    profile = deferred<null>();
    mocks.profile.mockReturnValue(profile.promise);
    mocks.status.mockResolvedValue({ connected: true, authRequired: false });
    mocks.songs.mockResolvedValue([]);
    mocks.recent.mockResolvedValue({ items: [] });
    mocks.albums.mockResolvedValue({ items: [] });
    mocks.playlists.mockResolvedValue({ items: [] });
    requests = [];
    mocks.search.mockImplementation((query: string, _types: string[], _limit: number, _offset: number, options: SpotifySearchOptions) => {
        const final = deferred<Results>();
        requests.push({ query, options, final });
        return final.promise;
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    // Finish the pending profile after unmount so its timeout is also cleaned up.
    await act(async () => profile.resolve(null));
    host.remove();
    useStore.setState(initialState, true);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function mount() {
    await act(async () => root!.render(<MemoryRouter initialEntries={['/spotify']}><Routes><Route path="/spotify" element={<Spotify />} /><Route path="/spotify/artist/:id" element={<p>Artist destination</p>} /></Routes></MemoryRouter>));
}

function searchInput() {
    const input = host.querySelector<HTMLInputElement>('input[placeholder^="Search Spotify"]');
    expect(input).not.toBeNull();
    return input!;
}

async function typeQuery(query: string) {
    const input = searchInput();
    await act(async () => {
        // Bypass React's value tracker to simulate a real controlled-input change.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe(query);
}

async function enter() {
    await act(async () => searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
}

async function advance(ms: number) {
    await act(async () => { vi.advanceTimersByTime(ms); });
}

async function tab(label: string) {
    const button = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
}

it('looks up public metadata with Spotify disconnected', async () => {
    const id = '11dFghVXANMlKmJXsNCbNl';
    const url = `https://open.spotify.com/track/${id}`;
    mocks.status.mockResolvedValue({ connected: false, authRequired: false });
    const fetchMetadata = vi.fn(async () => Response.json({ kind: 'track', url, title: 'Guest Track' }));
    vi.stubGlobal('fetch', fetchMetadata);
    await mount();
    const input = host.querySelector<HTMLInputElement>('#spotify-guest-link')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, `${url}?si=shared`);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tab('Search');

    expect(fetchMetadata).toHaveBeenCalledExactlyOnceWith(`/api/spotify/guest/track/${id}`, { signal: expect.any(AbortSignal) });
    expect(host.textContent).toContain('Guest Track');
    expect(host.querySelector(`a[href="${url}"]`)?.textContent).toBe('Open in Spotify');
    expect(mocks.search).not.toHaveBeenCalled();
    expect(useStore.getState().spotifyConnected).toBe(false);
});

it('searches as a guest, opens rich details, and plays an exact local recording', async () => {
    const id = '11dFghVXANMlKmJXsNCbNl';
    const track = { id, kind: 'track', title: 'Guest Track', artists: ['Guest Artist'], album: 'Guest Album',
        durationMs: 183000, releaseDate: '2017-05-26', url: `https://open.spotify.com/track/${id}` };
    const unmatched = { ...track, id: '7MXVkk9YMctZqd1Srtv4MB', title: 'Unmatched Track' };
    const local = { id: 'local-track', spotifyId: id, source: 'local' as const, title: track.title,
        artist: 'Guest Artist', album: 'Guest Album', duration: 183, addedAt: 0, url: '/api/audio/local-track' };
    const playSong = vi.fn();
    useStore.setState({ songs: [local, { ...local, id: 'remote', spotifyId: unmatched.id, isStreaming: true }], playSong });
    mocks.status.mockResolvedValue({ connected: false, authRequired: false });
    const fetchCatalog = vi.fn(async (url: string) => Response.json(url.includes('/search?')
        ? { tracks: [track, unmatched] } : url.endsWith(id) ? track : unmatched));
    vi.stubGlobal('fetch', fetchCatalog);
    await mount();
    const input = host.querySelector<HTMLInputElement>('#spotify-guest-link')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Daft Punk');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tab('Search');
    const trackButtons = host.querySelectorAll<HTMLButtonElement>('ul[aria-label="Spotify track results"] button');
    expect(trackButtons).toHaveLength(2);
    await act(async () => trackButtons[0].click());
    expect(host.textContent).toContain('Guest Album · 2017-05-26 · 3:03');
    await tab('Play local copy');
    expect(playSong).toHaveBeenCalledExactlyOnceWith(local);
    await tab('Back to results');
    await act(async () => trackButtons[1].click());
    expect(host.textContent).not.toContain('Play local copy');
    expect(fetchCatalog.mock.calls.map(([url]) => url)).toEqual([
        '/api/spotify/guest/search?q=Daft+Punk&type=track%2Calbum%2Cartist%2Cplaylist',
        `/api/spotify/guest/track/${id}`,
        `/api/spotify/guest/track/${unmatched.id}`,
    ]);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(useStore.getState().spotifyConnected).toBe(false);
});

it('shares catalog filters and card sizing with guests and explains account features', async () => {
    const album = { kind: 'album', id: '2noRn2Aes5aoNVsU6iWThc', title: 'Discovery', artists: ['Daft Punk'],
        artwork: 'https://i.scdn.co/image/cover', url: 'https://open.spotify.com/album/2noRn2Aes5aoNVsU6iWThc' };
    const playlist = { kind: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M', title: 'Guest mix', owner: 'Spotify',
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' };
    const track = { kind: 'track', id: '11dFghVXANMlKmJXsNCbNl', title: 'Guest track', url: 'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl' };
    const artist = { kind: 'artist', id: '4tZwfgrHOc3mvqYlEYSvVi', title: 'Daft Punk', url: 'https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi' };
    mocks.status.mockResolvedValue({ connected: false, authRequired: false });
    const fetchCatalog = vi.fn(async (url: string) => {
        if (url.includes('offset=10')) return Response.json({ albums: [{ ...album, id: '0tGPJ0bkWOUmH7MEOR77qc', title: 'More albums' }] });
        if (url.includes('/playlist/')) return Response.json({ ...playlist, collection: { tracks: [track, null, track], total: 40 } });
        if (url.includes('/artist/')) return Response.json({ ...artist, biography: 'A public bio from Spotify.', monthlyListeners: 1234, topTracks: [track] });
        if (url.includes('/album/')) return Response.json({ ...album, label: 'Guest Records', collection: {
            tracks: [{ ...track, discNumber: 1, trackNumber: 2 }, { ...track, discNumber: 2, trackNumber: 1, explicit: true, durationMs: 120000 }], total: 2,
        } });
        return Response.json({ tracks: [track], albums: [album], artists: [artist], playlists: [playlist], next: { albums: 10 } });
    });
    vi.stubGlobal('fetch', fetchCatalog);
    await mount();
    expect(host.textContent).toContain('recently played tracks, saved albums, and personal playlists');
    expect(host.textContent).toContain('Sign in with Spotify');
    const input = host.querySelector<HTMLInputElement>('#spotify-guest-link')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Daft Punk');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tab('Search');
    await tab('Albums (1)');
    expect(host.querySelector('[aria-label="Card size"]')).toBeTruthy();
    expect(host.querySelector(`img[src="${album.artwork}"]`)).toBeTruthy();
    await tab('Load more');
    expect(host.textContent).toContain('More albums');
    expect(fetchCatalog).toHaveBeenLastCalledWith('/api/spotify/guest/search?q=Daft+Punk&type=album&offset=10', { signal: expect.any(AbortSignal) });
    await act(async () => host.querySelector<HTMLButtonElement>(`#spotify-guest-hit-${album.id}`)!.click());
    expect(host.textContent).toContain('Guest Records');
    expect(host.textContent).toContain('Disc 2');
    expect(host.querySelector('ol[aria-label="Collection tracks"]')?.textContent).toContain('Explicit2:00');
    await tab('Back to results');
    await tab('Artists (1)');
    await act(async () => host.querySelector<HTMLButtonElement>(`#spotify-guest-hit-${artist.id}`)!.click());
    expect(host.querySelector('details summary')?.textContent).toBe('About Daft Punk');
    expect(host.textContent).toContain('A public bio from Spotify.');
    expect(host.textContent).toContain('1,234 monthly listeners');
    expect(host.querySelector('ol[aria-label="Artist top tracks"]')?.textContent).toContain('Guest track');
    await tab('Back to results');
    await tab('Playlists (1)');
    await act(async () => host.querySelector<HTMLButtonElement>(`#spotify-guest-hit-${playlist.id}`)!.click());
    expect(host.textContent).toContain('First 3 of 40 tracks');
    expect(host.textContent).toContain('Create local DJ crate');
    const preview = [...host.querySelectorAll('ol[aria-label="Collection tracks"] li')];
    expect(preview.map(row => row.textContent)).toEqual(['1Guest trackOpen in Spotify', '2Unavailable track', '3Guest trackOpen in Spotify']);
    await tab('Back to results');
    expect(document.activeElement?.id).toBe(`spotify-guest-hit-${playlist.id}`);
    expect(useStore.getState().spotifyConnected).toBe(false);
});

it.each([false, true])('offers account views according to OAuth capability %s', async oauthViews => {
    const requests = vi.fn(async (url: string) => new Response(JSON.stringify(
        url === '/api/spotify/account' ? {oauthViews} : {items: []},
    )));
    vi.stubGlobal('fetch', requests);
    await mount();
    await tab('Spotify Account');
    const views = host.querySelector<HTMLSelectElement>('select')!;
    expect(views.querySelector<HTMLOptionElement>('option[value="liked"]')!.disabled).toBe(false);
    expect([...views.options].slice(1).every(option => option.disabled === !oauthViews)).toBe(true);
    expect(requests.mock.calls.map(([url]) => url)).toEqual([
        '/api/spotify/account', '/api/spotify/account/liked?offset=0&path=me%2Ftracks',
    ]);
    if (!oauthViews) expect(host.textContent).toContain('require an OAuth connection');
});

it.each(['free', 'unknown'])('keeps %s metadata search and library available while disabling media', async product => {
    const play = vi.fn(), queue = vi.fn();
    useStore.setState({ playSong: play, addToQueue: queue });
    mocks.status.mockResolvedValue({ connected: true, authRequired: false, product });
    await mount();
    expect(useStore.getState().spotifyConnected).toBe(true);
    expect(host.textContent).toContain(product === 'free' ? 'Spotify Free connected' : 'account plan is unverified');
    await typeQuery('metadata');
    await enter();
    await act(async () => requests[0].final.resolve(results('Metadata track')));
    expect(host.textContent).toContain('Metadata track');
    const media = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(button => /queue|download/i.test(button.title));
    expect(media.length).toBeGreaterThan(0);
    expect(media.every(button => button.disabled)).toBe(true);
    await act(async () => media.forEach(button => button.click()));
    expect(queue).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    await tab('Saved Albums');
    expect(mocks.albums).toHaveBeenCalled();
});

describe('Spotify interactive search regressions', () => {
    it('restores a logged-in session and dispatches Enter immediately while the profile is pending', async () => {
        await mount();
        expect(mocks.status).toHaveBeenCalledTimes(1);
        expect(useStore.getState().spotifyConnected).toBe(true);
        expect(mocks.profile).toHaveBeenCalledTimes(1);
        expect(useStore.getState().spotifyUser).toBeNull();
        expect(host.textContent).toContain('Spotify account');

        await typeQuery('instant query');
        expect(mocks.search).not.toHaveBeenCalled();
        await enter();
        expect(mocks.search).toHaveBeenCalledTimes(1);
        expect(mocks.search).toHaveBeenCalledWith('instant query', ['album', 'playlist', 'track', 'artist'], 20, 0, {
            signal: expect.any(AbortSignal), onCatalogResults: expect.any(Function),
        });
        expect(requests[0].options.signal!.aborted).toBe(false);
        expect(useStore.getState().spotifySearchQuery).toBe('instant query');
        expect(useStore.getState().spotifyUser).toBeNull();
        await advance(150);
        expect(mocks.search).toHaveBeenCalledTimes(1);
    });

    it('debounces typing for 150ms and resets the delay when the input changes', async () => {
        await mount();
        await typeQuery('first draft');
        await advance(149);
        expect(mocks.search).not.toHaveBeenCalled();
        await typeQuery('final query');
        await advance(149);
        expect(mocks.search).not.toHaveBeenCalled();
        await advance(1);
        expect(mocks.search).toHaveBeenCalledTimes(1);
        expect(requests[0].query).toBe('final query');
        expect(useStore.getState().spotifySearchQuery).toBe('final query');
    });

    it('renders catalog results before fallback resolves, then displays the final results', async () => {
        await mount();
        await typeQuery('progressive query');
        await enter();
        const catalog = results('Early catalog track');
        // The final service promise deliberately remains pending during publication.
        await act(async () => requests[0].options.onCatalogResults!(catalog));
        expect(host.textContent).toContain('Early catalog track');
        expect(useStore.getState().spotifySearchResults).toEqual(catalog);
        expect(host.querySelector('svg.animate-spin')).toBeNull();

        const final = results('Final fallback track');
        await act(async () => requests[0].final.resolve(final));
        expect(host.textContent).toContain('Final fallback track');
        expect(host.textContent).not.toContain('Early catalog track');
        expect(useStore.getState().spotifySearchResults).toEqual(final);
    });

    it('aborts on input changes before debounce and suppresses stale callbacks and completions', async () => {
        await mount();
        await typeQuery('old query');
        await enter();
        const old = requests[0];
        await typeQuery('new query');
        expect(old.options.signal!.aborted).toBe(true);
        expect(mocks.search).toHaveBeenCalledTimes(1);
        await act(async () => old.options.onCatalogResults!(results('Stale early track')));
        expect(host.textContent).not.toContain('Stale early track');
        expect(useStore.getState().spotifySearchResults).toBeNull();

        await enter();
        const fresh = results('Current track');
        await act(async () => requests[1].options.onCatalogResults!(fresh));
        await act(async () => {
            old.options.onCatalogResults!(results('Stale callback track'));
            old.final.resolve(results('Stale final track'));
        });
        expect(host.textContent).toContain('Current track');
        expect(host.textContent).not.toContain('Stale');
        expect(useStore.getState().spotifySearchResults).toEqual(fresh);
        expect(requests[1].options.signal!.aborted).toBe(false);
    });

    it('aborts when leaving Search and searches again only when returning to Search', async () => {
        await mount();
        await typeQuery('tab query');
        await enter();
        const old = requests[0];
        await tab('Recently Played');
        expect(old.options.signal!.aborted).toBe(true);
        expect(mocks.recent).toHaveBeenCalledWith(50);
        await act(async () => {
            old.options.onCatalogResults!(results('Off-tab catalog track'));
            old.final.resolve(results('Off-tab final track'));
        });
        await advance(150);
        expect(mocks.search).toHaveBeenCalledTimes(1);
        expect(useStore.getState().spotifySearchResults).toBeNull();
        await tab('Search');
        expect(mocks.search).toHaveBeenCalledTimes(2);
        expect(requests[1].query).toBe('tab query');
        expect(requests[1].options.signal!.aborted).toBe(false);
    });

    it('does not search a persisted query while a library tab is active', async () => {
        useStore.setState({ spotifySearchQuery: 'persisted query', spotifyActiveTab: 'albums' });
        await mount();
        await advance(150);
        expect(mocks.albums).toHaveBeenCalledWith(20, 0);
        expect(mocks.search).not.toHaveBeenCalled();
        await tab('Search');
        expect(mocks.search).toHaveBeenCalledTimes(1);
        expect(requests[0].query).toBe('persisted query');
    });

    it('aborts on unmount and ignores late catalog callbacks and final completion', async () => {
        await mount();
        await typeQuery('unmount query');
        await enter();
        const request = requests[0];
        await act(async () => root!.unmount());
        root = undefined;
        expect(request.options.signal!.aborted).toBe(true);
        await act(async () => {
            request.options.onCatalogResults!(results('Unmounted catalog track'));
            request.final.resolve(results('Unmounted final track'));
        });
        expect(host.textContent).toBe('');
        expect(useStore.getState().spotifySearchResults).toBeNull();
    });
});

describe('Spotify saved library pagination', () => {
    const playlist = (id: string) => ({ id, name: id, images: [], tracks: { total: 1 } });
    it('uses provider positions for offsets and preserves duplicates and unavailable entries', async () => {
        mocks.playlists.mockResolvedValueOnce({ offset: 0, total: 4, next: 'more', items: [playlist('same'), null] })
            .mockResolvedValueOnce({ offset: 2, total: 4, next: null, items: [playlist('same'), playlist('last')] });
        await mount(); await tab('Saved Playlists'); await tab('Load more');
        expect(mocks.playlists).toHaveBeenLastCalledWith(20, 2);
        expect(host.querySelectorAll('[aria-label="Open Spotify playlist same"]')).toHaveLength(2);
        expect(host.querySelector('[aria-label="Open Spotify playlist last"]')).not.toBeNull();
        expect(host.textContent).not.toContain('Load more');
    });
    it('keeps existing cards when a changed total invalidates a page and allows refresh', async () => {
        mocks.albums.mockResolvedValueOnce({ offset: 0, total: 2, next: 'more', items: [{ album: { id: 'old', name: 'Old album', images: [] } }] })
            .mockResolvedValueOnce({ offset: 1, total: 3, next: 'more', items: [{ album: { id: 'new', name: 'New album', images: [] } }] })
            .mockResolvedValueOnce({ offset: 0, total: 0, next: null, items: [] });
        await mount(); await tab('Saved Albums'); await tab('Load more');
        expect(host.textContent).toContain('Old album');
        expect(host.textContent).not.toContain('New album');
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not load more');
        await tab('Refresh library');
        expect(mocks.albums).toHaveBeenLastCalledWith(20, 0);
        expect(host.textContent).not.toContain('Old album');
    });
    it('discards a late page when the account generation changes', async () => {
        const late = deferred<any>();
        mocks.playlists.mockResolvedValueOnce({ offset: 0, total: 2, next: 'more', items: [playlist('old')] }).mockReturnValueOnce(late.promise);
        await mount(); await tab('Saved Playlists'); await tab('Load more');
        await act(async () => useStore.setState({ spotifySessionGeneration: 1, spotifyConnected: false }));
        await act(async () => late.resolve({ offset: 1, total: 2, next: null, items: [playlist('retired')] }));
        expect(host.textContent).not.toContain('retired');
    });
});


it('shows a provider failure instead of claiming an empty recent history', async () => {
    mocks.recent.mockRejectedValueOnce(new Error('fixture failure')).mockResolvedValueOnce({ items: [] });
    await mount(); await tab('Recently Played');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Spotify could not load this view');
    expect(host.textContent).not.toContain('No recently played tracks');
    await tab('Retry library request');
    expect(mocks.recent).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('No recently played tracks');
});

it('counts down a library cooldown and only enables retry after it expires', async () => {
    mocks.recent.mockRejectedValueOnce(new SpotifyRateLimitError('limited', 2)).mockResolvedValueOnce({items:[]});
    await mount(); await tab('Recently Played');
    const retry = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry library request')!;
    expect(retry().disabled).toBe(true);
    await tab('Retry library request');
    expect(mocks.recent).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('1 second.');
    await advance(1000);
    expect(retry().disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('cooldown has ended');
    await tab('Retry library request');
    expect(mocks.recent).toHaveBeenCalledTimes(2);
});

it('explains unavailable browser history without offering a retry loop', async () => {
    mocks.recent.mockRejectedValue(new SpotifyApiError('Unavailable', 501));
    await mount(); await tab('Recently Played');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('unavailable with Spotify browser sign-in');
    expect(host.textContent).not.toContain('Retry library request');
});

it('renders dated Web App groups, preserves repeated tracks and appends history pages', async () => {
    const track = results('Repeated track').tracks.items[0];
    const group = {uri:'',name:'',type:'group',date:'2026-11-15',subtitle:'',images:[],group_id:'0',children_group_id:'5',group_count:2};
    const item = {uri:'spotify:track:fixture',name:track.name,type:'song',date:group.date,subtitle:'Fixture Artist',images:[],group_id:'5',children_group_id:'',group_count:0,track};
    mocks.recent.mockResolvedValueOnce({source:'webplayer_recents',items:[group,item,item],limit:50,offset:0,next_offset:3,total:4})
        .mockResolvedValueOnce({source:'webplayer_recents',items:[{...item,name:'Older track',track:{...track,name:'Older track'},group_id:'0',date:'2026-11-14'}],limit:50,offset:3,next_offset:null,total:4});
    await mount(); await tab('Recently Played');
    expect(host.querySelector('[aria-label="Recently played on 2026-11-15"]')).not.toBeNull();
    expect(host.textContent).toContain('2 songs played');
    expect(host.textContent).not.toContain('Repeated track');
    const expand = host.querySelector<HTMLButtonElement>('[aria-label="Expand 2 songs played"]')!;
    await act(async () => expand.click());
    const play = vi.fn();
    await act(async () => useStore.setState({spotifyAccountProduct: 'premium', playSong: play}));
    const playButtons = host.querySelectorAll<HTMLButtonElement>('[aria-label="Play Repeated track"]');
    expect(playButtons).toHaveLength(2);
    await act(async () => playButtons[1].click());
    expect(play.mock.calls[0]?.[3]).toBe(1);
    await tab('Load more history');
    expect(mocks.recent).toHaveBeenLastCalledWith(50,3);
    expect(host.textContent).toContain('Older track');
    expect(host.textContent).not.toContain('Load more history');
    expect(host.querySelectorAll('[aria-label="Play Repeated track"]')).toHaveLength(2);
});


it('preserves loaded history and offers refresh when the next page total changes', async () => {
    const track = results('Cached song').tracks.items[0];
    const item = {uri: 'spotify:track:fixture', name: track.name, type: 'song', date: '2026-11-15',
        subtitle: '', images: [], group_id: '0', children_group_id: '', group_count: 0, track};
    const first = {source: 'webplayer_recents', items: [item], limit: 50, offset: 0, next_offset: 1, total: 2};
    mocks.recent.mockResolvedValueOnce(first)
        .mockResolvedValueOnce({...first, offset: 1, total: 3})
        .mockResolvedValueOnce({...first, next_offset: null, total: 1});
    await mount(); await tab('Recently Played');
    await tab('Load more history');
    expect(host.textContent).toContain('Cached song');
    expect(host.textContent).toContain('Refresh history to continue');
    expect(host.textContent).not.toContain('Load more history');
    await tab('Refresh history');
    expect(mocks.recent).toHaveBeenLastCalledWith(50);
    expect(host.textContent).not.toContain('Refresh history to continue');
});

it('resolves a direct Spotify link without sending a text search', async () => {
    const id = 'TTTTTTTTTTTTTTTTTTTTTT';
    const track = {...results('Linked song').tracks.items[0], id};
    const fetchResource = vi.fn(async () => new Response(JSON.stringify(track)));
    vi.stubGlobal('fetch', fetchResource);
    await mount(); await typeQuery(`https://open.spotify.com/intl-us/track/${id}?si=fixture`); await enter();
    expect(requests).toHaveLength(0);
    expect(fetchResource.mock.calls).toHaveLength(1);
    expect(host.textContent).toContain('Linked song');
});

it('shows a current search failure, clears old results, and retries the same query', async () => {
    await mount(); await typeQuery('previous'); await enter();
    await act(async () => requests[0].final.resolve(results('Previous track')));
    await typeQuery('current'); await enter();
    await act(async () => requests[1].final.reject(new Error('fixture search failure')));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Spotify search failed');
    expect(host.textContent).not.toContain('Previous track');
    await tab('Retry search');
    expect(requests[2].query).toBe('current');
    await act(async () => requests[2].final.resolve(results('Retried track')));
    expect(host.textContent).toContain('Retried track');
    expect(host.querySelector('[role="alert"]')).toBeNull();
});

 describe('Spotify artist navigation', () => {
    it('opens an artist result from the Artists tab', async () => {
        await mount(); await typeQuery('artist query'); await enter();
        const catalog = results('track');
        catalog.artists.items = [{id: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'Result Artist', images: []}] as any;
        await act(async () => requests[0].final.resolve(catalog));
        await tab('Artists (1)');
        const artistLink = host.querySelector<HTMLAnchorElement>('a[aria-label="View artist Result Artist"]');
        expect(artistLink?.getAttribute('href')).toBe('/spotify/artist/AAAAAAAAAAAAAAAAAAAAAA');
        await act(async () => artistLink!.click());
        expect(host.textContent).toContain('Artist destination');
    });
    it('opens the same artist destination from a track artist name without playing the track', async () => {
        const play = vi.fn(); useStore.setState({playSong: play});
        await mount(); await typeQuery('track query'); await enter();
        await act(async () => requests[0].final.resolve(results('track')));
        const artistLink = host.querySelector<HTMLAnchorElement>('a[href="/spotify/artist/fixture-artist"]');
        expect(artistLink).not.toBeNull();
        await act(async () => artistLink!.click());
        expect(host.textContent).toContain('Artist destination');
        expect(play).not.toHaveBeenCalled();
    });
 });

describe('Spotify state persistence across navigation', () => {
    it('does not publish a retiring account profile into the new session cache', async () => {
        await mount();
        await act(async () => {
            useStore.getState().logoutSpotify();
            profile.resolve({ id: 'retired-account', display_name: 'Retired Account' } as never);
            await Promise.resolve();
        });
        expect(useStore.getState().spotifyUser).toBeNull();
    });

    it('merges search pagination into the latest enriched results', async () => {
        await mount(); await typeQuery('paging'); await enter();
        const catalog = results('First');
        catalog.tracks.next = 'next' as never;
        Object.assign(catalog.tracks, { offset: 0, limit: 1, total: 2 });
        await act(async () => requests[0].options.onCatalogResults!(catalog));
        await tab('Load More');
        const page = requests[1];
        const enriched = results('Enriched first');
        Object.assign(enriched.tracks, { next: 'next', offset: 0, limit: 1, total: 2 });
        await act(async () => requests[0].final.resolve(enriched));
        await act(async () => page.final.resolve(results('Second')));
        expect(host.textContent).toContain('Enriched first');
        expect(host.textContent).toContain('Second');
    });

    it('does not reload saved albums, playlists, or completed search results when switching tabs or remounting', async () => {
        mocks.albums.mockResolvedValue({
            offset: 0,
            total: 1,
            next: null,
            items: [{ album: { id: 'cached-album', name: 'Cached Album', images: [], artists: [{ name: 'Artist' }] } }],
        });
        mocks.playlists.mockResolvedValue({
            offset: 0,
            total: 1,
            next: null,
            items: [{ id: 'cached-pl', name: 'Cached Playlist', images: [], tracks: { total: 5 } }],
        });

        await mount();
        await typeQuery('cached search');
        await enter();
        await act(async () => requests[0].final.resolve(results('Cached Track')));
        expect(mocks.search).toHaveBeenCalledTimes(1);

        await tab('Saved Albums');
        expect(mocks.albums).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain('Cached Album');

        await tab('Saved Playlists');
        expect(mocks.playlists).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain('Cached Playlist');

        // Unmount and remount Spotify page (simulating navigating to detail page and back)
        await act(async () => root!.unmount());
        root = createRoot(host);
        await mount();

        // Still on Saved Playlists without re-fetching
        expect(mocks.playlists).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain('Cached Playlist');

        // Switch back to Saved Albums without re-fetching
        await tab('Saved Albums');
        expect(mocks.albums).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain('Cached Album');

        // Switch back to Search without re-fetching
        await tab('Search');
        await advance(200);
        expect(mocks.search).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain('Cached Track');
    });
});

