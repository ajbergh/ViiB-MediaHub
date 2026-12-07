import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAnalysisFeatures } from '../hooks/useAnalysisFeatures';
import { canSyncBeatGrid, resolvedGridPatch } from '../lib/beatGridConfidence';
import { matchSpotifyCrate } from '../lib/spotifyCrate';
import { api, type TrackAnalysisFeature, type TransitionRecommendation } from '../services/api';
import type { GuestSpotifyMetadata } from '../services/spotifyGuest';
import { useStore } from '../store';
import type { Playlist, Song } from '../types';
import { Button } from './ui/Button';
import { TextInput } from './ui/TextInput';

type Collection = NonNullable<GuestSpotifyMetadata['collection']>;

export function SpotifyGuestCrate({ playlist }: { playlist: GuestSpotifyMetadata }) {
    const [loading, setLoading] = useState(false);
    const [failure, setFailure] = useState('');
    const [loaded, setLoaded] = useState<GuestSpotifyMetadata>();
    const pending = useRef<AbortController | null>(null);
    useEffect(() => () => pending.current?.abort(), []);

    async function load() {
        if (pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        const { signal } = controller;
        setLoading(true);
        setFailure('');
        try {
            const response = await fetch(`/api/spotify/guest/playlist/${playlist.id}/crate`, { signal });
            if (!response.ok) {
                const error = await response.json().catch(() => ({}));
                if (response.status === 504) throw new Error('Spotify took too long to load this playlist. Try again.');
                throw new Error(response.status >= 500 ? 'Could not load the public Spotify playlist. Try again.' : error.error || 'Could not load the public Spotify playlist.');
            }
            const data: GuestSpotifyMetadata = await response.json();
            if (data.kind !== 'playlist' || data.id !== playlist.id || !Array.isArray(data.collection?.tracks) || data.collection.total < data.collection.tracks.length) {
                throw new Error('Spotify returned an invalid playlist.');
            }
            if (!signal.aborted) setLoaded(data);
        } catch (error) {
            if (!signal.aborted) setFailure(error instanceof Error ? error.message : 'Could not load the public Spotify playlist.');
        } finally {
            pending.current = null;
            if (!signal.aborted) setLoading(false);
        }
    }

    return loaded?.collection ? <CrateReview title={loaded.title} collection={loaded.collection} /> : (
        <div>
            <Button variant="primary" disabled={loading} onClick={() => void load()}>
                {loading ? 'Loading playlist…' : 'Create local DJ crate'}
            </Button>
            {failure && <p role="alert" className="mt-2 text-text-secondary">{failure}</p>}
        </div>
    );
}

function CrateReview({ title, collection }: { title: string; collection: Collection }) {
    const songs = useStore(state => state.songs);
    const createPlaylist = useStore(state => state.createPlaylist);
    const [name, setName] = useState(() => `${[...title].slice(0, 45).join('')} — DJ crate`);
    const [choices, setChoices] = useState<Record<number, string>>({});
    const [saved, setSaved] = useState<Playlist>();
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);

    const matches = useMemo(() => matchSpotifyCrate(collection.tracks, songs), [collection.tracks, songs]);
    const selected = useMemo(() => matches.map((match, index) =>
        match.candidates.find(song => song.id === (choices[index] ?? match.suggestedId))), [matches, choices]);
    const selectedIds = useMemo(() => selected.flatMap(song => song ? [song.id] : []), [selected]);
    const analysisIds = useMemo(() => [...new Set(selectedIds)], [selectedIds]);
    const analysis = useAnalysisFeatures({ songIds: analysisIds, enabled: analysisIds.length > 0 });
    const missing = matches.filter(row => row.method === 'missing').length;
    const unavailable = matches.filter(row => row.method === 'unavailable').length;
    const unresolved = matches.filter((row, index) => row.candidates.length > 0 && !selected[index]).length;
    const validName = name.trim() && new TextEncoder().encode(name.trim()).length <= 200;

    async function save(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (savingRef.current || saved || !validName || selectedIds.length === 0) return;
        savingRef.current = true;
        setSaving(true);
        setError('');
        try {
            const created = await createPlaylist(name.trim(), selectedIds);
            if (!created) throw new Error('Local crate was not created');
            setSaved(created);
        } catch {
            setError('Could not save the local crate. Try again.');
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }

    return (
        <section aria-label="Local DJ crate" className="space-y-4 rounded-xl bg-surface-1 p-4 sm:p-6">
            <h3 className="text-section font-semibold">Local DJ crate</h3>
            {saved ? <>
                <p role="status">Saved {saved.songIds.length} tracks in Spotify playlist order.</p>
                <Link to={`/playlist/${encodeURIComponent(saved.id)}`} className="text-brand underline">Open {saved.name}</Link>
                <CrateTransitions playlist={saved} tracks={songs} />
            </> : <>
                {collection.tracks.length < collection.total && <p className="text-sm text-text-secondary">Reviewing the first {collection.tracks.length} of {collection.total} Spotify playlist entries.</p>}
                <p role="status" className="text-sm text-text-secondary">{selectedIds.length} selected · {missing} missing · {unavailable} unavailable · {unresolved} unselected</p>
                {analysis.status === 'failed' && <p className="text-sm text-text-secondary">Local DJ analysis could not be loaded.</p>}
                <ol aria-label="Crate matches" className="max-h-96 overflow-auto divide-y divide-surface-border">
                    {matches.map((match, index) => <li key={index} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center">
                        <div className="min-w-0">
                            <p className="break-words font-medium">{index + 1}. {match.track?.title ?? 'Unavailable Spotify entry'}</p>
                            {match.track?.artists?.length ? <p className="text-sm text-text-secondary">{match.track.artists.join(', ')}</p> : null}
                            <p className="text-sm text-text-secondary">{match.candidates.length > 1 ? 'Multiple local matches' : match.method === 'id' ? 'Spotify ID match' : match.method === 'metadata' ? 'Title, artist and duration match' : match.method === 'missing' ? 'Missing from your library' : 'Unavailable'}</p>
                        </div>
                        {match.candidates.length > 0 && <div>
                            <select aria-label={`Local copy for entry ${index + 1}`} disabled={saving} value={selected[index]?.id ?? ''}
                                className="w-full rounded bg-surface-3 p-2 text-sm"
                                onChange={event => setChoices(previous => ({ ...previous, [index]: event.target.value }))}>
                                <option value="">Skip this entry</option>
                                {match.candidates.map(song => <option key={song.id} value={song.id}>{song.title} · {song.artist} · {song.album}{match.candidates.length > 1 && song.path ? ` · ${song.path}` : ''}</option>)}
                            </select>
                            {selected[index] && <CrateAnalysis key={selected[index].id} feature={analysis.rows.get(selected[index].id)} />}
                        </div>}
                    </li>)}
                </ol>
                <form onSubmit={save} className="flex flex-wrap gap-2">
                    <TextInput aria-label="Crate name" value={name} onChange={event => setName(event.target.value)} disabled={saving} className="grow min-w-0" />
                    <Button type="submit" variant="primary" disabled={saving || !validName || selectedIds.length === 0}>{saving ? 'Saving…' : 'Save local crate'}</Button>
                </form>
                {!validName && <p className="text-sm text-text-secondary">Enter a crate name of up to 200 bytes.</p>}
                {error && <p role="alert" className="text-text-secondary">{error}</p>}
            </>}
        </section>
    );
}

function CrateAnalysis({ feature }: { feature?: TrackAnalysisFeature }) {
    const [verified, setVerified] = useState<{ feature: TrackAnalysisFeature; ready: boolean }>();
    const [checking, setChecking] = useState(false);
    const pending = useRef<AbortController | null>(null);
    useEffect(() => () => pending.current?.abort(), []);
    async function verify() {
        if (!feature || pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        setChecking(true);
        try {
            const grid = await api.getTrackBeatGrid(feature.songId, controller.signal);
            const patch = resolvedGridPatch(feature, grid, 0);
            const sameSource = !feature.sourceFingerprint || feature.sourceFingerprint === grid.sourceFingerprint;
            const ready = sameSource && canSyncBeatGrid({ beatGrid: patch.beatGrid ?? null, beatGridSource: patch.beatGridSource ?? 'unknown', beatGridLocked: patch.beatGridLocked ?? false });
            if (!controller.signal.aborted) setVerified({ feature, ready });
        } catch {
            if (!controller.signal.aborted) setVerified({ feature, ready: false });
        } finally {
            pending.current = null;
            if (!controller.signal.aborted) setChecking(false);
        }
    }
    if (!feature) return <p className="mt-1 text-sm text-text-secondary">DJ analysis unavailable</p>;
    const grid = verified?.feature === feature ? (verified.ready ? 'Beatgrid ready for sync' : 'Beatgrid needs review')
        : feature.hasManualBeatGrid ? 'Manual beatgrid on file' : 'Beatgrid needs review';
    return <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-text-secondary">
        <p>{typeof feature.bpm === 'number' ? `${Number(feature.bpm.toFixed(2))} BPM` : 'BPM unknown'} · {feature.camelotKey ?? 'Key unknown'} · {feature.energyLevel === undefined ? 'Energy unknown' : `Energy ${feature.energyLevel}/10`} · {grid}</p>
        {feature.hasManualBeatGrid && <Button size="sm" variant="ghost" disabled={checking} onClick={() => void verify()}>{checking ? 'Checking…' : 'Verify beatgrid'}</Button>}
    </div>;
}

function CrateTransitions({ playlist, tracks }: { playlist: Playlist; tracks: Song[] }) {
    const options = useMemo(() => {
        const byId = new Map(tracks.map(track => [track.id, track]));
        return [...new Set(playlist.songIds)].flatMap(id => { const song = byId.get(id); return song ? [song] : []; });
    }, [playlist.songIds, tracks]);
    const [source, setSource] = useState('');
    const activeSource = options.find(song => song.id === source)?.id ?? options[0]?.id;
    const [result, setResult] = useState<TransitionRecommendation[]>();
    const [status, setStatus] = useState('');
    const [loading, setLoading] = useState(false);

    async function find() {
        if (!activeSource || loading) return;
        setResult(undefined);
        setStatus('');
        setLoading(true);
        try {
            const response = await api.getTrackTransitionRecommendations(activeSource, 5, 'hold', { playlistId: playlist.id });
            const allowed = new Set(playlist.songIds);
            const recommendations = response.recommendations.filter(track => track.songId !== activeSource && allowed.has(track.songId));
            setResult(recommendations);
            if (!recommendations.length) setStatus('No compatible transitions found with the available analysis.');
        } catch {
            setStatus('Transition recommendations need usable local track analysis. Prepare your library and try again.');
        } finally {
            setLoading(false);
        }
    }

    return options.length < 2 ? null : <div className="space-y-2">
        <div className="flex flex-wrap gap-2 items-center">
            <label htmlFor="spotify-crate-transition-source">Transition from</label>
            <select id="spotify-crate-transition-source" value={activeSource} disabled={loading} className="max-w-full rounded bg-surface-3 p-2 text-sm"
                onChange={event => { setSource(event.target.value); setResult(undefined); setStatus(''); }}>
                {options.map(song => <option key={song.id} value={song.id}>{song.title} · {song.artist}</option>)}
            </select>
            <Button disabled={loading} onClick={() => void find()}>{loading ? 'Checking transitions…' : 'Find transitions in crate'}</Button>
        </div>
        {status && <p role="status" className="text-sm text-text-secondary">{status}</p>}
        {!!result?.length && <ol aria-label="Crate transition suggestions" className="divide-y divide-surface-border">
            {result.map(track => <li key={track.songId} className="py-2">
                <p className="font-medium">{track.title} · {track.artist}</p>
                <p className="text-sm text-text-secondary">{Math.round(track.score * 100)}% match{track.components[0] ? ` · ${track.components[0].rationale}` : ''}</p>
            </li>)}
        </ol>}
    </div>;
}
