import { deferred } from '../testUtils/deferred';
/** Tests playback, queue navigation, source resolution, and Spotify session isolation. */

import { resetEventStreamURLCacheForTests } from '../services/eventStreamURL';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlayerSlice } from './playerSlice';
import { createSpotifySlice } from './spotifySlice';
import { libraryService } from '../services/libraryService';
import { api } from '../services/api';
import { managedObjectUrls } from '../lib/playbackLifecycle';
import type { Song } from '../types';
import type { VisualizerScene } from '../lib/visualizerScenes';
vi.mock('../store',()=>({useStore:{getState:()=>({})}}));
const song=(id:string):Song=>({id,title:id,artist:'Artist',album:'Album',duration:120,url:'/audio/'+id,addedAt:1});
function setup() {
 let state:any={};const set=(update:any)=>Object.assign(state,typeof update==='function'?update(state):update);
 state={...createPlayerSlice(set as never,(()=>state) as never,{} as never),...createSpotifySlice(set as never,(()=>state) as never,{} as never),spotifyConnected:true,spotifyAccountProduct:'premium',showToast:vi.fn(),recordStreamEvent:vi.fn()};return state;
}
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();managedObjectUrls.releaseAll()});

it('stores the DJ output mode and both device selections atomically', () => {
 vi.useFakeTimers();
 const state = setup();
 state.setDJOutputRouting('four-channel', 'mixtrack', 'previous-headphones');
 expect(state.audioSettings.djOutputMode).toBe('four-channel');
 expect(state.audioSettings.mainOutputDevice).toBe('mixtrack');
 expect(state.audioSettings.headphoneOutputDevice).toBe('previous-headphones');
 vi.clearAllTimers();
});

describe('Spotify account capabilities', () => {
 it.each(['free', 'unknown'])('blocks %s streaming and preloads without disturbing current local playback', async product => {
  const state = setup(); state.spotifyAccountProduct = product;
  const resolve = vi.spyOn(api, 'resolveSpotifyStreamUrl');
  vi.spyOn(libraryService, 'getSongBySpotifyId').mockResolvedValue(undefined);
  await state.playSong(song('local'));
  await state.playSong({...song('remote'), url: '', spotifyId: 'remote', isStreaming: true});
  expect(state.currentSong.id).toBe('local');
  state.queue = [song('local'), {...song('remote'), spotifyId: 'remote', isStreaming: true}];
  await state.preloadNextTrack();
  expect(resolve).not.toHaveBeenCalled();
 });
 it('resolves a catalog track to an existing local file for a free account even when streaming was preferred', async () => {
  const state = setup(); state.spotifyAccountProduct = 'free'; state.preferLocalPlayback = false;
  const local = {...song('download'), spotifyId: 'remote'};
  state.songs = [local];
  const resolve = vi.spyOn(api, 'resolveSpotifyStreamUrl');
  await state.playSong({...song('remote'), url: '', spotifyId: 'remote', isStreaming: true});
  expect(state.currentSong.url).toBe('/audio/download');
  expect(state.currentSong.isStreaming).toBe(false);
  expect(resolve).not.toHaveBeenCalled();
 });
 it('clears the account plan on logout and stops remote playback when Premium becomes unavailable', () => {
  const state = setup();
  state.currentSong = {...song('remote'), spotifyId: 'remote', isStreaming: true};
  state.isPlaying = true;
  state.setSpotifyAccountProduct('free');
  expect(state.currentSong).toBeNull();
  state.logoutSpotify();
  expect(state.spotifyAccountProduct).toBe('unknown');
 });
});
describe('playback ownership',()=>{
 it('preserves duplicate occurrence through next, previous and direct selection',async()=>{
  const state=setup(),a=song('a'),b=song('b'),queue=[a,b,a];
  await state.playSong(a,queue);state.nextSong();await Promise.resolve();expect(state.currentSongIndex).toBe(1);
  state.nextSong();await Promise.resolve();expect(state.currentSongIndex).toBe(2);
  state.prevSong();await Promise.resolve();expect(state.currentSongIndex).toBe(1);
  state.playQueueItem(2);await Promise.resolve();expect(state.currentSongIndex).toBe(2);
  const pending=state.retryStream(); await pending;expect(state.currentSongIndex).toBe(2);
 });
 it('keeps the playing track selected when reordering the queue',()=>{
  const state=setup(),queue=[song('a'),song('b'),song('c'),song('d')];
  state.queue=queue;state.currentSongIndex=2;state.currentSong=queue[2];
  state.reorderQueue(0,3);
  expect(state.queue.map((s:Song)=>s.id)).toEqual(['b','c','d','a']);
  expect(state.currentSongIndex).toBe(1);
  state.reorderQueue(1,2);
  expect(state.queue.map((s:Song)=>s.id)).toEqual(['b','d','c','a']);
  expect(state.currentSongIndex).toBe(2);
  state.reorderQueue(3,0);
  expect(state.queue.map((s:Song)=>s.id)).toEqual(['a','b','d','c']);
  expect(state.currentSongIndex).toBe(3);
 });
 it('ignores a no-op reorder and out-of-range indices',()=>{
  const state=setup(),queue=[song('a'),song('b')];
  state.queue=queue;state.currentSongIndex=1;state.currentSong=queue[1];
  state.reorderQueue(1,1);
  expect(state.queue.map((s:Song)=>s.id)).toEqual(['a','b']);
  state.reorderQueue(-1,0);
  state.reorderQueue(0,9);
  expect(state.queue.map((s:Song)=>s.id)).toEqual(['a','b']);
  expect(state.currentSongIndex).toBe(1);
 });
 it('cancels a delayed retry after a newer selection or pause',async()=>{
  vi.useFakeTimers();const state=setup();await state.playSong(song('a'));const pending=state.retryStream();
  await state.playSong(song('b'));await vi.advanceTimersByTimeAsync(1000);await pending;expect(state.currentSong.id).toBe('b');
  const pausedRetry=state.retryStream();state.togglePlay();await vi.advanceTimersByTimeAsync(2000);await pausedRetry;expect(state.isPlaying).toBe(false);
 });
 it('regenerates persisted and revoked blobs and does not revoke a reused active URL',async()=>{
  vi.useFakeTimers();let counter=0;vi.spyOn(URL,'createObjectURL').mockImplementation(()=>`blob:owned-${++counter}`);
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  vi.spyOn(libraryService,'verifyPermission').mockResolvedValue(true);
  const getFile=vi.fn().mockResolvedValue(new Blob(['audio']));const a={...song('a'),url:'blob:dead',fileHandle:{getFile} as never};const state=setup();
  await state.playSong(a);const live=state.currentSong;expect(live.url).toBe('blob:owned-1');
  await state.playSong(song('b'));await state.playSong(live);await vi.advanceTimersByTimeAsync(1100);expect(revoke).not.toHaveBeenCalledWith(live.url);
  managedObjectUrls.release(live.url);await state.playSong(live);expect(state.currentSong.url).toBe('blob:owned-2');
 });
});

describe('Party Mode visualizer scenes', () => {
 it('saves and restores both layers and the Milkdrop preset without replacing audio preferences', () => {
  vi.useFakeTimers();
  const state = setup();
  state.setArtworkOverlayEnabled(true);
  state.setVisualizerMode('ELECTRIC_ARC');
  state.setVisualizerArtworkOpacity(64);
  state.setVisualizerBackgroundMode('MILKDROP');
  state.setVisualizerFullscreenEnabled(false);
  state.setVisualizerFullscreenOpacity(72);
  state.setMilkdropPreset('Favorite preset');
  state.saveVisualizerScene('  Encore  ');
  const saved = (state.visualizerScenes as VisualizerScene[]).find(scene => scene.name === 'Encore');
  expect(saved).toBeDefined();
  state.applyVisualizerScene('solar-flare');
  state.setCrossfade(4);
  state.applyVisualizerScene(saved!.id);
  expect(state.artworkOverlayEnabled).toBe(true);
  expect(state.audioSettings).toMatchObject({
   visualizerMode: 'ELECTRIC_ARC',
   visualizerArtworkOpacity: 64,
   visualizerBackgroundMode: 'MILKDROP',
   visualizerFullscreenEnabled: false,
   visualizerFullscreenOpacity: 72,
   crossfadeDuration: 4,
  });
  expect(state.milkdropSettings.currentPreset).toBe('Favorite preset');
  vi.clearAllTimers();
 });

 it('rotates through favorites at playback boundaries and holds the scene while locked', async () => {
  vi.useFakeTimers();
  const state = setup();
  const tracks = [song('a'), song('b'), song('c'), song('d'), song('e')];
  state.setPartySceneRotationEnabled(true);
  state.toggleVisualizerSceneFavorite('electric-night');
  await state.playSong(tracks[0], tracks);
  expect(state.activeVisualizerSceneId).toBeNull();
  state.isPartyMode = true;
  await state.playSong(tracks[1], tracks);
  expect(state.activeVisualizerSceneId).toBe('deep-space');
  await state.playSong(tracks[1], tracks);
  expect(state.activeVisualizerSceneId).toBe('deep-space');
  state.setPartySceneLocked(true);
  await state.playSong(tracks[2], tracks);
  expect(state.activeVisualizerSceneId).toBe('deep-space');
  state.setPartySceneLocked(false);
  await state.playSong(tracks[3], tracks);
  expect(state.activeVisualizerSceneId).toBe('northern-lights');
  state.setPartySceneRotationEnabled(false);
  await state.playSong(tracks[4], tracks);
  expect(state.activeVisualizerSceneId).toBe('northern-lights');
  vi.clearAllTimers();
 });
});

describe('Spotify playback retirement', () => {
 const stream = (id: string): Song => ({...song(id), spotifyId: id, isStreaming: true});
 for (const action of ['logoutSpotify', 'markSpotifyAuthRequired']) {
  it(action + ' stops streaming, removes remote queue entries and cancels retries', async () => {
   vi.useFakeTimers();
   const state = setup(), remote = stream('remote'), local = song('local');
   state.currentSong = remote;
   state.currentSongIndex = 1;
   state.queue = [local, remote, {...stream('pending'), url: ''}];
   state.isPlaying = true;
   state.isBuffering = true;
   state.preloadedTrackId = 'pending';
   const generation = state.playbackGeneration;
   const retry = state.retryStream();
   state[action]();
   expect(state.currentSong).toBeNull();
   expect(state.currentSongIndex).toBe(-1);
   expect(state.isPlaying).toBe(false);
   expect(state.isBuffering).toBe(false);
   expect(state.queue).toEqual([local]);
   expect(state.preloadedTrackId).toBeNull();
   expect(state.playbackGeneration).toBeGreaterThan(generation);
   await vi.runAllTimersAsync();
   await retry;
   expect(state.currentSong).toBeNull();
   expect(state.isPlaying).toBe(false);
  });
 }
 it('keeps downloaded Spotify and Plex playback and duplicate queue positions', () => {
  const state = setup(), downloaded = {...song('local'), spotifyId: 'saved'};
  const plex = {...song('plex'), source: 'plex' as const};
  state.currentSong = downloaded;
  state.queue = [stream('remote'), downloaded, plex, downloaded];
  state.currentSongIndex = 3;
  state.isPlaying = true;
  state.logoutSpotify();
  expect(state.currentSong).toBe(downloaded);
  expect(state.isPlaying).toBe(true);
  expect(state.queue).toEqual([downloaded, plex, downloaded]);
  expect(state.currentSongIndex).toBe(2);
 });
 it('releases a hidden Spotify preload on logout without committing stale state', async () => {
  class PreloadAudio extends EventTarget {
   src = '';
   preload = '';
   removeAttribute = vi.fn(() => {this.src = '';});
   load = vi.fn();
  }
  const audio = new PreloadAudio();
  vi.stubGlobal('Audio', vi.fn(function () {return audio;}));
  try {
   const state = setup();
   state.queue = [song('local'), stream('remote')];
   state.currentSong = state.queue[0];
   state.currentSongIndex = 0;
   state.isPlaying = true;
   const pending = state.preloadNextTrack();
   await vi.waitFor(() => expect(audio.load).toHaveBeenCalled());
   state.logoutSpotify();
   await pending;
   expect(audio.src).toBe('');
   expect(audio.removeAttribute).toHaveBeenCalledWith('src');
   expect(state.preloadedTrackId).toBeNull();
   expect(state.currentSong.id).toBe('local');
   expect(state.isPlaying).toBe(true);
  } finally {
   vi.unstubAllGlobals();
  }
 });
 it('prevents an in-flight Spotify selection from committing after disconnect', async () => {
  const state = setup();
  const lookup = deferred<Awaited<ReturnType<typeof libraryService.getSongBySpotifyId>>>();
  vi.spyOn(libraryService, 'getSongBySpotifyId').mockImplementation(() => lookup.promise);
  const pending = state.playSong({...stream('remote'), url: ''});
  state.logoutSpotify();
  lookup.resolve(undefined);
  await pending;
  expect(state.currentSong).toBeNull();
  expect(state.queue).toEqual([]);
  expect(state.isPlaying).toBe(false);
 });
});


describe('native Spotify audio transport', () => {
 afterEach(() => { resetEventStreamURLCacheForTests(); vi.unstubAllGlobals(); });
 it('selects the direct localhost audio URL instead of the buffered Wails asset path', async () => {
  vi.stubGlobal('window', {go:{main:{App:{GetServerURL:vi.fn().mockResolvedValue('http://127.0.0.1:34115')}}}});
  const state=setup(); state.preferLocalPlayback=false;
  await state.playSong({...song('remote'),spotifyId:'remote',isStreaming:true});
  expect(state.currentSong.url).toBe('http://127.0.0.1:34115/api/spotify/stream/remote?quality=high');
 });
 it('cannot activate a native URL that resolves after account retirement', async () => {
  let release!:(value:string)=>void;
  vi.stubGlobal('window', {go:{main:{App:{GetServerURL:vi.fn().mockReturnValue(new Promise<string>(resolve=>{release=resolve;}))}}}});
  const state=setup(); state.preferLocalPlayback=false;
  const pending=state.playSong({...song('remote'),spotifyId:'remote',isStreaming:true});
  await vi.waitFor(()=>expect(release).toBeDefined());
  state.logoutSpotify(); release('http://127.0.0.1:34115'); await pending;
  expect(state.currentSong).toBeNull();
  expect(state.isPlaying).toBe(false);
 });
});

describe('shuffle and repeat', () => {
 it('shuffles playback order without losing the current track and restores normal order when disabled', async () => {
  const state = setup();
  const tracks = [song('a'), song('b'), song('c'), song('d')];
  await state.playSong(tracks[0], tracks);
  state.toggleShuffle();
  expect(state.shuffleEnabled).toBe(true);
  expect(state.shuffleOrder[0]).toBe(0);
  expect([...state.shuffleOrder].sort()).toEqual([0, 1, 2, 3]);
  const expected = state.shuffleOrder[1];
  state.nextSong();
  await Promise.resolve();
  expect(state.currentSongIndex).toBe(expected);
  // Advancing again must use the existing shuffle order rather than reshuffling.
  const expectedNext = state.shuffleOrder[2];
  state.nextSong();
  await Promise.resolve();
  expect(state.currentSongIndex).toBe(expectedNext);
  state.toggleShuffle();
  expect(state.shuffleEnabled).toBe(false);
  expect(state.shuffleOrder).toBeNull();
 });

 it('wraps with repeat-all, repeats the current track on natural end with repeat-one, and stops when repeat is off', async () => {
  const state = setup();
  const tracks = [song('a'), song('b')];
  await state.playSong(tracks[1], tracks, undefined, 1);
  state.nextSong(true);
  await Promise.resolve();
  expect(state.isPlaying).toBe(false);

  state.repeatMode = 'all';
  await state.playSong(tracks[1], tracks, undefined, 1);
  state.nextSong(true);
  await Promise.resolve();
  expect(state.currentSongIndex).toBe(0);
  expect(state.isPlaying).toBe(true);

  state.repeatMode = 'one';
  await state.playSong(tracks[0], tracks, undefined, 0);
  state.nextSong(true);
  await Promise.resolve();
  expect(state.currentSong.id).toBe('a');
  expect(state.currentSongIndex).toBe(0);
  // Manual next still advances, wrapping at the end.
  state.nextSong();
  await Promise.resolve();
  expect(state.currentSongIndex).toBe(1);
  state.nextSong();
  await Promise.resolve();
  expect(state.currentSongIndex).toBe(0);
 });

 it('cycles repeat modes off -> all -> one -> off', () => {
  const state = setup();
  expect(state.repeatMode).toBe('off');
  state.cycleRepeatMode(); expect(state.repeatMode).toBe('all');
  state.cycleRepeatMode(); expect(state.repeatMode).toBe('one');
  state.cycleRepeatMode(); expect(state.repeatMode).toBe('off');
 });

 it('remaps shuffle order when queue items are added, removed, or reordered', async () => {
  const state = setup();
  const tracks = [song('a'), song('b'), song('c'), song('d')];
  await state.playSong(tracks[0], tracks);
  state.toggleShuffle();
  state.addToQueue(song('e'));
  expect([...state.shuffleOrder].sort()).toEqual([0, 1, 2, 3, 4]);
  state.removeFromQueue(0);
  expect(state.currentSongIndex).toBeGreaterThanOrEqual(0);
  expect(state.currentSongIndex).toBeLessThan(4);
  expect(state.queue.map((s: Song) => s.id)).toEqual(['b', 'c', 'd', 'e']);
  expect([...state.shuffleOrder].sort()).toEqual([0, 1, 2, 3]);
  expect(state.shuffleOrder.indexOf(state.currentSongIndex)).toBeGreaterThanOrEqual(0);
  state.reorderQueue(1, 3);
  expect([...state.shuffleOrder].sort()).toEqual([0, 1, 2, 3]);
 });

 it('continues with the next shuffled track when removing the current track', async () => {
  const state = setup();
  const tracks = [song('a'), song('b'), song('c'), song('d')];
  await state.playSong(tracks[0], tracks);
  state.toggleShuffle();
  const expectedNextIndex = state.shuffleOrder[1];
  const expectedNextId = state.queue[expectedNextIndex].id;
  state.removeFromQueue(state.currentSongIndex);
  await Promise.resolve();
  expect(state.currentSong.id).toBe(expectedNextId);
  const expectedFollowingIndex = state.shuffleOrder[state.shuffleOrder.indexOf(state.currentSongIndex) + 1]
   ?? state.shuffleOrder[0];
  state.nextSong();
  await Promise.resolve();
  expect(state.currentSong.id).toBe(state.queue[expectedFollowingIndex].id);
 });

 it('starts queue playback from nextSong when selection was cleared', async () => {
  const state = setup();
  const tracks = [song('a'), song('b')];
  state.queue = tracks;
  state.currentSongIndex = -1;
  state.currentSong = null;
  state.nextSong();
  await Promise.resolve();
  expect(state.currentSong.id).toBe('a');
  expect(state.currentSongIndex).toBe(0);
 });
});
