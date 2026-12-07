// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStore } from '../store';
import { matchSpotifyCrate } from '../lib/spotifyCrate';
import type { Song } from '../types';
import type { GuestSpotifyMetadata } from '../services/spotifyGuest';
import { SpotifyGuestCrate } from './SpotifyGuestCrate';

const mocks = vi.hoisted(() => ({ beatgrid: vi.fn(), recommendations: vi.fn(), rows: new Map() }));
vi.mock('../services/api', () => ({ api: { getTrackBeatGrid: mocks.beatgrid, getTrackTransitionRecommendations: mocks.recommendations } }));
vi.mock('../hooks/useAnalysisFeatures', () => ({ useAnalysisFeatures: () => ({ rows: mocks.rows, status: 'loaded' }) }));

const playlistId = '37i9dQZF1DXcBWIGoYBM5M';
const firstId = '11dFghVXANMlKmJXsNCbNl';
const playlist = { kind: 'playlist', id: playlistId, title: 'Guest playlist', url: `https://open.spotify.com/playlist/${playlistId}` };
const track = (id: string, title: string): GuestSpotifyMetadata => ({ kind: 'track', id, title, url: `https://open.spotify.com/track/${id}`, artists: ['Fixture Artist'], durationMs: 180000 });
const local = (id: string, title: string, overrides?: Partial<Song>): Song => ({ id, title, artist: 'Fixture Artist', album: 'Fixture Album', duration: 180, addedAt: 1, url: `/api/audio/${id}`, ...overrides });
const initial = useStore.getState();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.rows.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useStore.setState(initial, true);
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

async function click(label: string) {
    const button = [...host.querySelectorAll('button')].find(item => item.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
}

it('reviews a signed-out crate, saves selected copies in order and filters transitions to the saved crate', async () => {
    const first = track(firstId, 'Linked track');
    const fixtureTracks = [first, track('BBBBBBBBBBBBBBBBBBBBBB', 'Missing track'), track('CCCCCCCCCCCCCCCCCCCCCC', 'Two copies'), first, null];
    const fetchPlaylist = vi.fn(async () => Response.json({ ...playlist, collection: { tracks: fixtureTracks, total: 5 } }));
    vi.stubGlobal('fetch', fetchPlaylist);
    const createPlaylist = vi.fn(async (name: string, songIds: string[] = []) => ({ id: 'saved-crate', name, songIds, createdAt: 1 }));
    useStore.setState({ spotifyConnected: false, createPlaylist, songs: [
        local('first', 'Local title', { spotifyId: firstId }),
        local('wrong', 'Missing track (Live)'),
        local('copy-a', 'Two copies'),
        local('copy-b', 'Two copies'),
        local('plex', 'Missing track', { source: 'plex' }),
    ] });
    mocks.rows.set('first', { songId: 'first', bpm: 125.5, camelotKey: '8A', energyLevel: 7, hasManualBeatGrid: true, sourceFingerprint: 'current-file' });
    mocks.beatgrid.mockResolvedValueOnce({ beats: [0, 0.5], downbeatIndices: [0], locked: true, provenance: 'manual', sourceFingerprint: 'older-file' });
    mocks.beatgrid.mockResolvedValue({ beats: [0, 0.5], downbeatIndices: [0], locked: true, provenance: 'manual', sourceFingerprint: 'current-file' });
    mocks.recommendations.mockResolvedValue({ recommendations: [
        { songId: 'copy-b', title: 'Two copies', artist: 'Fixture Artist', score: .9, components: [] },
        { songId: 'wrong', title: 'Outside crate', artist: 'Fixture Artist', score: .99, components: [] },
    ] });

    await act(async () => root.render(<MemoryRouter><SpotifyGuestCrate playlist={playlist} /></MemoryRouter>));
    await click('Create local DJ crate');
    expect(fetchPlaylist).toHaveBeenCalledExactlyOnceWith(`/api/spotify/guest/playlist/${playlistId}/crate`, { signal: expect.any(AbortSignal) });
    expect(host.textContent).toContain('2 selected · 1 missing · 1 unavailable · 1 unselected');
    expect(host.textContent).toContain('125.5 BPM · 8A · Energy 7/10 · Manual beatgrid on file');
    await click('Verify beatgrid');
    expect(host.textContent).toContain('Beatgrid needs review');
    expect(host.textContent).not.toContain('Beatgrid ready for sync');
    await click('Verify beatgrid');
    expect(host.textContent).toContain('Beatgrid ready for sync');
    const ambiguous = host.querySelector<HTMLSelectElement>('select[aria-label="Local copy for entry 3"]')!;
    await act(async () => { ambiguous.value = 'copy-b'; ambiguous.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('Save local crate');
    expect(createPlaylist).toHaveBeenCalledExactlyOnceWith('Guest playlist — DJ crate', ['first', 'copy-b', 'first']);
    expect(host.querySelector('a[href="/playlist/saved-crate"]')).not.toBeNull();
    await click('Find transitions in crate');
    expect(mocks.recommendations).toHaveBeenCalledExactlyOnceWith('first', 5, 'hold', { playlistId: 'saved-crate' });
    expect(host.textContent).toContain('90% match');
    expect(host.textContent).not.toContain('Outside crate');
});

it('suggests one unlinked recording by title, artist and duration while preserving confirmed identities', () => {
    const spotify = track(firstId, 'Title (Remix)');
    const candidate = local('candidate', 'Title — Remix', { duration: 181 });
    const mismatches = [local('original', 'Title'), local('wrong-duration', 'Title (Remix)', { duration: 210 }),
        local('wrong-artist', 'Title (Remix)', { artist: 'Other' }), local('stream', 'Title (Remix)', { isStreaming: true })];
    const [suggested] = matchSpotifyCrate([spotify], [candidate, ...mismatches]);
    expect(suggested).toMatchObject({ method: 'metadata', suggestedId: 'candidate', candidates: [candidate] });

    const otherEdition = { ...candidate, spotifyId: 'CCCCCCCCCCCCCCCCCCCCCC' };
    const [unconfirmed] = matchSpotifyCrate([spotify], [otherEdition, ...mismatches]);
    expect(unconfirmed.suggestedId).toBeUndefined();
    expect(unconfirmed.candidates).toEqual([otherEdition]);
});
