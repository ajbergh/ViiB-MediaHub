/**
 * SmartPlaylists.tsx - AI Smart Mix Interface
 * 
 * This component provides the main UI for ViiB MediaHub's AI Smart Mix feature,
 * allowing users to generate playlists using natural language prompts.
 * 
 * Design System Alignment (Phase 4 complete 2025-12-28):
 * - Uses DS primitives: Button, Chip, TextInput.
 * - Typography: text-display, text-section, text-body, text-meta.
 * - Accent: Brand Purple for all state badges and highlights.
 * 
 * Features:
 * - Mode Toggle: Playlist mode vs DJ mode
 * - Natural language prompt input (e.g., "90s alternative rock", "chill evening vibes")
 * - Semantic-first retrieval with metadata/full-catalog fallback
 * - Discovery Mode: Balanced, Discover New, or Favorites
 * - Avoid Recently Played: Configurable time window (1h to 1 week)
 * - One Per Artist: Ensures variety by limiting artist repetition
 * - Time-Aware Mode: Adjusts recommendations based on time of day
 * 
 * DJ Mode Features:
 * - Persona selection (6 DJ personalities with different scoring biases)
 * - Set duration control (15-120 minutes)
 * - Flow strictness slider (BPM continuity)
 * - Talk mode for DJ narration cues
 * - Phase visualization with energy arc
 * 
 * The backend uses semantic-first retrieval with deterministic local filtering
 * and a metadata/full-catalog fallback, plus intelligent sequencing in DJ mode.
 */

import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useStore } from '../store';
import { Sparkles, Play, Save, RefreshCw, Music, Zap, Heart, Clock, Shuffle, User, Compass, Sun, Radio, Mic2, Timer, BarChart3, Server, ShieldCheck, AlertTriangle } from 'lucide-react';
import { Song } from '../types';
import { api, SemanticRetrievalDiagnostics, SemanticStatus, TrackAnalysisFeature } from '../services/api';
import { apiSongToSong } from '../services/backendService';
import { formatTime } from '../utils';
import { Button } from '../components/ui/Button';
import { Chip } from '../components/ui/Chip';
import { TextInput } from '../components/ui/TextInput';

// DJ Persona descriptions for UI
const PERSONA_DESCRIPTIONS: Record<string, { name: string; description: string; icon: React.ReactNode }> = {
  FlowMaster: { name: 'Flow Master', description: 'Smooth transitions, strong BPM continuity', icon: <BarChart3 size={18} /> },
  CrowdPleaser: { name: 'Crowd Pleaser', description: 'Your favorites and highest-rated tracks', icon: <Heart size={18} /> },
  DeepCutDJ: { name: 'Deep Cut DJ', description: 'Hidden gems and underplayed tracks', icon: <Music size={18} /> },
  Explorer: { name: 'Explorer', description: 'Balanced novelty and familiar comfort', icon: <Compass size={18} /> },
  Curator: { name: 'Curator', description: 'Strict genre purity, one artist per set', icon: <User size={18} /> },
  NightDrive: { name: 'Night Drive', description: 'Smooth tempos, medium energy, atmospheric', icon: <Radio size={18} /> },
};

export const SmartPlaylists: React.FC = () => {
  const navigate = useNavigate();
  const [semanticStatus, setSemanticStatus] = useState<SemanticStatus | null>(null);
  const [retrievalDiagnostics, setRetrievalDiagnostics] = useState<SemanticRetrievalDiagnostics | null>(null);
  const [queueAnalysis, setQueueAnalysis] = useState<{ session: number; byId: Record<string, TrackAnalysisFeature> }>();
  const generationRequest = useRef(0);


  useEffect(() => {
    let active = true;
    const refreshSemanticStatus = async () => {
      try {
        const status = await api.getSemanticStatus();
        if (active) setSemanticStatus(status);
      } catch {
        // Smart Playlist generation retains its normal fallback when the
        // semantic service is unavailable, so an unavailable status endpoint
        // should not surface as an error toast on this page.
        if (active) setSemanticStatus(null);
      }
    };

    void refreshSemanticStatus();
    const interval = window.setInterval(() => void refreshSemanticStatus(), 10_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const semanticState = semanticStatus?.state;
  const semanticReady = semanticState === 'ready';
  const semanticIndexing = semanticState === 'indexing' || semanticState === 'preparing';
  const semanticProgress = Math.round((semanticStatus?.progress || 0) * 100);
  const semanticLabel = semanticReady
    ? 'Semantic matching ready'
    : semanticIndexing
      ? semanticState === 'preparing' ? 'Preparing Smart Playlists' : `Semantic index building${semanticProgress > 0 ? ` (${semanticProgress}%)` : ''}`
      : semanticState === 'error'
        ? 'Semantic index needs attention'
        : 'Standard matching active';
  const semanticDescription = semanticReady
    ? 'AI Smart Mix will use meaning-based retrieval when indexed tracks are available for the selected source.'
    : semanticIndexing
      ? 'Standard matching remains available while the background index finishes.'
      : 'Music matching is prepared automatically on this device.';
  const semanticReason = semanticStatus?.reason || semanticStatus?.lastError;

  const spotifySessionGeneration = useStore(state => state.spotifySessionGeneration);
  const playSong = useStore(state => state.playSong);
  const showToast = useStore(state => state.showToast);
  const createPlaylist = useStore(state => state.createPlaylist);
    // AI Smart Mix state (existing persisted identifiers retained)
  const aiDjPrompt = useStore(state => state.aiDjPrompt);
  const aiDjGeneratedSongs = useStore(state => state.aiDjGeneratedSongs);
  const aiDjFilter = useStore(state => state.aiDjFilter);
  const aiDjValidation = useStore(state => state.aiDjValidation);
  const aiDjIsLoading = useStore(state => state.aiDjIsLoading);
  const aiDjDiscoverMode = useStore(state => state.aiDjDiscoverMode);
  const aiDjAvoidRecentlyHours = useStore(state => state.aiDjAvoidRecentlyHours);
  const aiDjOnePerArtist = useStore(state => state.aiDjOnePerArtist);
  const aiDjUseTimeContext = useStore(state => state.aiDjUseTimeContext);
  const aiDjSource = useStore(state => state.aiDjSource);
    // DJ Mode state
  const aiDjMode = useStore(state => state.aiDjMode);
  const aiDjPersona = useStore(state => state.aiDjPersona);
  const aiDjTargetDurationMinutes = useStore(state => state.aiDjTargetDurationMinutes);
  const aiDjFlowStrictness = useStore(state => state.aiDjFlowStrictness);
  const aiDjTalkMode = useStore(state => state.aiDjTalkMode);
  const aiDjPlan = useStore(state => state.aiDjPlan);
  const aiDjPhases = useStore(state => state.aiDjPhases);
  const aiDjNarration = useStore(state => state.aiDjNarration);
    // AI Smart Mix actions
  const setAIDJPrompt = useStore(state => state.setAIDJPrompt);
  const setAIDJGeneratedSongs = useStore(state => state.setAIDJGeneratedSongs);
  const setAIDJFilter = useStore(state => state.setAIDJFilter);
  const setAIDJPlan = useStore(state => state.setAIDJPlan);
  const setAIDJPhases = useStore(state => state.setAIDJPhases);
  const setAIDJNarration = useStore(state => state.setAIDJNarration);
  const clearDJPlanState = () => {
    (setAIDJPlan as ((value: null) => void) | undefined)?.(null);
    (setAIDJPhases as ((value: never[]) => void) | undefined)?.([]);
    (setAIDJNarration as ((value: null) => void) | undefined)?.(null);
  };
  const setAIDJValidation = useStore(state => state.setAIDJValidation);
  const setAIDJIsLoading = useStore(state => state.setAIDJIsLoading);
  const setAIDJDiscoverMode = useStore(state => state.setAIDJDiscoverMode);
  const setAIDJAvoidRecentlyHours = useStore(state => state.setAIDJAvoidRecentlyHours);
  const setAIDJOnePerArtist = useStore(state => state.setAIDJOnePerArtist);
  const setAIDJUseTimeContext = useStore(state => state.setAIDJUseTimeContext);
  const setAIDJSource = useStore(state => state.setAIDJSource);
    // DJ Mode actions
  const setAIDJMode = useStore(state => state.setAIDJMode);
  const setAIDJPersona = useStore(state => state.setAIDJPersona);
  const setAIDJTargetDurationMinutes = useStore(state => state.setAIDJTargetDurationMinutes);
  const setAIDJFlowStrictness = useStore(state => state.setAIDJFlowStrictness);
  const setAIDJTalkMode = useStore(state => state.setAIDJTalkMode);
  const setAIDJDJResult = useStore(state => state.setAIDJDJResult);

  useEffect(() => { setQueueAnalysis(undefined); }, [spotifySessionGeneration]);
  useEffect(() => () => {
    generationRequest.current++;
    setAIDJIsLoading(false);
  }, [setAIDJIsLoading]);

  // Available personas (could be fetched from API)
  const personas = Object.keys(PERSONA_DESCRIPTIONS);

  // Calculate estimated song count based on duration
  const estimatedSongCount = Math.round(aiDjTargetDurationMinutes / 3.5);
  const deterministicRejectCount = aiDjValidation
    ? aiDjValidation.hardExcluded + aiDjValidation.styleMismatches + aiDjValidation.negativeRejected + aiDjValidation.rankingFiltered
    : 0;

  const handleGenerate = async () => {
    if (!aiDjPrompt.trim() || aiDjIsLoading) return;
    const requestSession = useStore.getState().spotifySessionGeneration;
    const requestId = ++generationRequest.current;
    const isCurrentRequest = () => requestId === generationRequest.current && requestSession === useStore.getState().spotifySessionGeneration;
    setQueueAnalysis(undefined);

    setAIDJIsLoading(true);
    setAIDJGeneratedSongs([]);
    setAIDJFilter(null);
    setAIDJValidation(null);
    clearDJPlanState();
    setRetrievalDiagnostics(null);

    try {
      const result = await api.generateSmartPlaylist(aiDjPrompt, { 
        blendMode: 'mixed',
        targetSongs: estimatedSongCount,
        discoverMode: aiDjDiscoverMode,
        avoidRecentlyHours: aiDjAvoidRecentlyHours,
        onePerArtist: aiDjOnePerArtist,
        useTimeContext: aiDjUseTimeContext,
        // DJ Mode options
        mode: aiDjMode ? 'dj' : 'playlist',
        persona: aiDjPersona,
        targetDurationMinutes: aiDjTargetDurationMinutes,
        talkMode: aiDjTalkMode,
        flowStrictness: aiDjFlowStrictness,
        source: aiDjSource,
      });
      if (!isCurrentRequest()) return;
      setRetrievalDiagnostics(result.retrieval || null);
      const apiSongs = result.songs || [];
      setQueueAnalysis({ session: requestSession, byId: Object.fromEntries(apiSongs.filter(song => song.analysis?.songId === song.id).map(song => [song.id, song.analysis!])) });
      // Convert ApiSong[] to Song[] so they have the correct url field for playback
      const songs = apiSongs.map(apiSongToSong);
      const validation = result.validation || result.retrieval?.validation || null;
      setAIDJValidation(validation);
      
      if (aiDjMode && result.dj) {
        // Update DJ mode state with full result
        setAIDJDJResult(
          aiDjPrompt,
          songs,
          result.filter || null,
          result.dj.plan,
          result.dj.phases,
          result.dj.narration || null
        );
      } else {
        setAIDJGeneratedSongs(songs);
        setAIDJFilter(result.filter || null);
        setAIDJPlan(null);
        setAIDJPhases([]);
        setAIDJNarration(null);
      }
      
      if (songs.length === 0) {
        showToast({ 
          type: 'error', 
          message: validation?.shortfallReason === 'search_limit_reached'
            ? 'Search limit reached before finding eligible tracks. Try a more specific request.'
            : validation?.shortfallReason === 'audit_limit_reached'
              ? 'Review limit reached before finding eligible tracks. Try adjusting your request.'
              : aiDjMode
                ? 'No songs found for your DJ set. Try a different prompt or check your library.'
                : 'No songs found matching your request. Try different keywords.'
        });
      } else if (validation?.shortened) {
        showToast({
          type: 'warning',
          message: validation.shortfallReason === 'search_limit_reached'
            ? `Found ${songs.length} matching tracks before reaching the search limit. More matching tracks may remain.`
            : validation.shortfallReason === 'audit_limit_reached'
              ? `Found ${songs.length} matching tracks before reaching the review limit.`
              : `Found ${songs.length} strong matches. No more eligible tracks matched your request.`
        });
      } else if (aiDjMode) {
        showToast({
          type: 'success',
          message: `DJ set ready! ${songs.length} songs across ${result.dj?.plan?.phases?.length || 0} phases.`
        });
      }
    } catch (error: any) {
      if (!isCurrentRequest()) return;
      console.error('Failed to generate playlist:', error);
      
      // Provide more helpful error messages
      let errorMessage = 'Failed to generate playlist. Please try again.';
      if (error?.message?.includes('not configured') || error?.message?.includes('API key')) {
        errorMessage = 'AI provider not configured. Go to Settings to set up Ollama or add an API key.';
      } else if (error?.message?.includes('empty') || error?.message?.includes('no songs')) {
        errorMessage = 'Your library is empty. Scan some folders first in Settings.';
      } else if (error?.message?.includes('network') || error?.message?.includes('fetch')) {
        errorMessage = 'Network error. Check your connection and try again.';
      }
      
      showToast({ type: 'error', message: errorMessage });
    } finally {
      if (requestId === generationRequest.current) setAIDJIsLoading(false);
    }
  };

  const handlePlay = () => {
    if (aiDjGeneratedSongs.length > 0) {
      playSong(aiDjGeneratedSongs[0], aiDjGeneratedSongs);
    }
  };

  const handleSave = async () => {
    if (aiDjGeneratedSongs.length === 0 || !aiDjFilter) return;
    
    try {
      const name = aiDjFilter.description || aiDjPrompt;
      // Use store's createPlaylist to update both backend and frontend state
      await createPlaylist(name, aiDjGeneratedSongs.map(s => s.id));
      showToast({ type: 'success', message: `Playlist "${name}" saved!` });
    } catch (error) {
      console.error('Failed to save playlist:', error);
      showToast({ type: 'error', message: 'Failed to save playlist.' });
    }
  };

  return (
    <div className="min-h-full flex flex-col bg-surface-1 pb-28">
      {/* Header & Input */}
      <div className="px-4 sm:px-6 md:px-8 pt-6 pb-4">
        <div className="flex items-center gap-3 mb-4">
          <h1 className="text-display font-bold tracking-tight text-text-main">Smart Mix</h1>
        </div>

        {/* Mode Toggle */}
        <div className="flex flex-wrap gap-2 mb-4">
          <Chip
            selected={!aiDjMode}
            accent="brand"
            onClick={() => setAIDJMode(false)}
            className="rounded-full px-4 py-1.5 min-h-[36px] text-sm"
          >
            <Music size={15} className="mr-1.5" />
            Playlist
          </Chip>
          <Chip
            selected={aiDjMode}
            accent="brand"
            onClick={() => setAIDJMode(true)}
            className="rounded-full px-4 py-1.5 min-h-[36px] text-sm"
          >
            <Radio size={15} className="mr-1.5" />
            DJ Mode
          </Chip>
        </div>
        
        <p className="text-sm text-text-secondary mb-4 max-w-2xl">
          {aiDjMode 
            ? "Build a structured DJ set with deliberate energy flow and phase progression."
            : "Generate a custom playlist from your library by mood, genre, era, or tempo."
          }
        </p>

        <div
          className={`mb-4 flex max-w-3xl flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${
            semanticReady
              ? 'border-success/30 bg-success/10'
              : semanticIndexing
                ? 'border-brand/30 bg-brand/10'
                : 'border-surface-border bg-surface-2'
          }`}
          aria-live="polite"
        >
          <div className="min-w-0 flex-1">
            <p className={`flex items-center gap-2 text-meta font-semibold ${semanticReady ? 'text-success' : semanticIndexing ? 'text-brand' : 'text-text-main'}`}>
              {semanticIndexing ? (
                <RefreshCw size={16} className="shrink-0 animate-spin text-brand" aria-hidden="true" />
              ) : (
                <Zap size={16} className={`shrink-0 ${semanticReady ? 'text-success' : 'text-text-subtle'}`} aria-hidden="true" />
              )}
              <span>{semanticLabel}</span>
            </p>
            <p className="mt-1 text-meta text-text-secondary">{semanticDescription}</p>
            {!semanticReady && semanticReason && (
              <p className="mt-1 text-meta text-text-subtle">{semanticReason}</p>
            )}
          </div>
          {!semanticReady && (
            <Button
              onClick={() => navigate('/settings', { state: { tab: 'ai' } })}
              variant="secondary"
              className="self-start sm:self-center shrink-0 rounded-full px-3.5 py-1.5 min-h-[36px] text-meta"
            >
              Index settings
            </Button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-3 max-w-3xl">
          <TextInput
            type="text"
            placeholder={aiDjMode 
              ? "e.g., 'Late night deep house session' or 'High energy festival peak time'"
              : "e.g., 'Upbeat 80s pop songs for a workout' or 'Chill jazz for studying'"
            }
            aria-label="AI Smart Mix prompt"
            value={aiDjPrompt}
            onChange={(e) => setAIDJPrompt(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleGenerate()}
            onClear={() => setAIDJPrompt('')}
            clearLabel="Clear prompt"
            className="flex-1 rounded-full px-5 py-3"
          />
          <Button
            onClick={handleGenerate}
            disabled={aiDjIsLoading || !aiDjPrompt.trim()}
            variant="primary"
            accent="brand"
            leftIcon={aiDjIsLoading ? <RefreshCw className="animate-spin" size={16} /> : <Play size={16} fill="currentColor" />}
            className="w-full sm:w-auto shrink-0 whitespace-nowrap px-6 py-3 rounded-full text-sm font-bold min-h-[44px]"
          >
            {aiDjMode ? 'Start Set' : 'Generate'}
          </Button>
        </div>

        <div className="mt-4">
          <h4 className="text-meta text-text-secondary mb-2 flex items-center gap-2">
            <Server size={14} />
            Music source
          </h4>
          <div className="flex flex-wrap gap-2">
            <Chip
              selected={aiDjSource === 'all'}
              accent="brand"
              onClick={() => setAIDJSource('all')}
              className="rounded-lg px-3 py-1.5 min-h-[36px] text-meta font-medium"
            >
              All available
            </Chip>
            <Chip
              selected={aiDjSource === 'local'}
              accent="brand"
              onClick={() => setAIDJSource('local')}
              className="rounded-lg px-3 py-1.5 min-h-[36px] text-meta font-medium"
            >
              Local music
            </Chip>
            <Chip
              selected={aiDjSource === 'plex'}
              accent="brand"
              onClick={() => setAIDJSource('plex')}
              className="rounded-lg px-3 py-1.5 min-h-[36px] text-meta font-medium"
            >
              Plex music
            </Chip>
          </div>
          <p className="text-meta text-text-subtle mt-2">
            Plex tracks are included only while their server is reachable.
          </p>
        </div>

        <div className="mt-4 max-w-xl">
          <label htmlFor="smart-playlist-duration" className="text-meta text-text-secondary mb-1 flex items-center gap-2">
            <Timer size={14} />
            {aiDjMode ? 'Set Duration' : 'Playlist Duration'}: {aiDjTargetDurationMinutes} min (~{estimatedSongCount} songs)
          </label>
          <input
            id="smart-playlist-duration"
            type="range"
            min={15}
            max={120}
            step={5}
            value={aiDjTargetDurationMinutes}
            onChange={(e) => setAIDJTargetDurationMinutes(Number(e.target.value))}
            className="w-full h-7 cursor-pointer accent-brand"
          />
          <div className="flex justify-between text-meta text-text-subtle">
            <span>15 min</span>
            <span>120 min</span>
          </div>
          <p className="text-meta text-text-subtle mt-2">
            Actual length depends on track lengths and available matches.
          </p>
        </div>

        {/* DJ Mode Controls */}
        {aiDjMode && (
          <div className="mt-6 p-4 bg-surface-1 rounded-xl border border-surface-highlight">
            <h3 className="text-meta text-text-secondary mb-3 flex items-center gap-2">
              <Radio size={14} />
              DJ Settings
            </h3>
            
            {/* Persona Selection */}
            <div className="mb-4">
              <label className="text-meta text-text-secondary mb-2 block">Select Persona</label>
              <div className="flex flex-wrap gap-2">
                {personas.map(p => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setAIDJPersona(p as any)}
                    className={`flex items-center gap-2 px-3 py-2 min-h-[36px] rounded-lg text-sm transition-all
                      ${aiDjPersona === p 
                        ? 'bg-brand text-white' 
                        : 'bg-surface-2 text-text-secondary hover:bg-surface-highlight'
                      }`}
                    title={PERSONA_DESCRIPTIONS[p]?.description}
                  >
                    {PERSONA_DESCRIPTIONS[p]?.icon}
                    {PERSONA_DESCRIPTIONS[p]?.name || p}
                  </button>
                ))}
              </div>
              {aiDjPersona && PERSONA_DESCRIPTIONS[aiDjPersona] && (
                <p className="text-meta text-text-subtle mt-2">
                  {PERSONA_DESCRIPTIONS[aiDjPersona].description}
                </p>
              )}
            </div>

            {/* Flow Controls */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="smart-playlist-flow" className="text-meta text-text-secondary mb-1 flex items-center gap-2">
                  <BarChart3 size={14} />
                  Flow Strictness: {aiDjFlowStrictness}%
                </label>
                <input
                  id="smart-playlist-flow"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={aiDjFlowStrictness}
                  onChange={(e) => setAIDJFlowStrictness(Number(e.target.value))}
                  className="w-full h-7 cursor-pointer accent-brand"
                />
                <div className="flex justify-between text-meta text-text-subtle">
                  <span>Loose</span>
                  <span>Strict BPM</span>
                </div>
              </div>
            </div>

            {/* Talk Mode Toggle */}
            <div className="mt-4">
              <label className="inline-flex min-h-[36px] items-center gap-2 text-meta text-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiDjTalkMode}
                  onChange={(e) => setAIDJTalkMode(e.target.checked)}
                  className="w-4 h-4 rounded bg-surface-1 ring-1 ring-surface-3/80 accent-brand"
                />
                <Mic2 size={14} className={aiDjTalkMode ? 'text-brand' : 'text-text-subtle'} />
                <span>DJ Talk Mode</span>
                <span className="text-text-subtle">(show narration cues)</span>
              </label>
            </div>
          </div>
        )}

        {/* Common Controls (shown in both modes) */}
        {!aiDjMode && (
          <>
            {/* Discovery Mode */}
            <div className="mt-4">
              <h4 className="text-meta text-text-secondary mb-2 flex items-center gap-2">
                <Compass size={14} />
                Discovery Mode
              </h4>
              <div className="flex flex-wrap gap-2">
                <Chip
                  selected={aiDjDiscoverMode === 'balanced'}
                  accent="brand"
                  onClick={() => setAIDJDiscoverMode('balanced')}
                  className="rounded-lg px-3 py-1.5 min-h-[36px] text-meta font-medium"
                >
                  Balanced
                </Chip>
                <Chip
                  selected={aiDjDiscoverMode === 'discover'}
                  accent="brand"
                  onClick={() => setAIDJDiscoverMode('discover')}
                  className="rounded-lg px-3 py-1.5 min-h-[36px] text-meta font-medium"
                >
                  Discover New
                </Chip>
                <Chip
                  selected={aiDjDiscoverMode === 'favorites'}
                  accent="brand"
                  onClick={() => setAIDJDiscoverMode('favorites')}
                  className="rounded-lg px-3 py-1.5 min-h-[36px] text-meta font-medium"
                >
                  Favorites
                </Chip>
              </div>
            </div>

            {/* Additional Options */}
            <div className="mt-4 flex flex-wrap gap-4 items-center">
              <label className="flex items-center gap-2 text-meta text-text-secondary">
                <span>Avoid recently played:</span>
                <select
                  value={aiDjAvoidRecentlyHours}
                  onChange={(e) => setAIDJAvoidRecentlyHours(Number(e.target.value))}
                  className={
                    'bg-surface-1 text-text-main rounded-lg px-2.5 py-1.5 min-h-[36px] text-sm ' +
                    'ring-1 ring-surface-3/80 ' +
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-0'
                  }
                >
                  <option value={0}>Off</option>
                  <option value={1}>1 hour</option>
                  <option value={6}>6 hours</option>
                  <option value={24}>24 hours</option>
                  <option value={72}>3 days</option>
                  <option value={168}>1 week</option>
                </select>
              </label>
              <label className="inline-flex min-h-[36px] items-center gap-2 text-meta text-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiDjOnePerArtist}
                  onChange={(e) => setAIDJOnePerArtist(e.target.checked)}
                  className={
                    'w-4 h-4 rounded bg-surface-1 ' +
                    'ring-1 ring-surface-3/80 accent-brand ' +
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-0'
                  }
                />
                <span>One song per artist</span>
              </label>
              <label className="inline-flex min-h-[36px] items-center gap-2 text-meta text-text-secondary cursor-pointer" title="Adjust recommendations based on time of day">
                <input
                  type="checkbox"
                  checked={aiDjUseTimeContext}
                  onChange={(e) => setAIDJUseTimeContext(e.target.checked)}
                  className={
                    'w-4 h-4 rounded bg-surface-1 ' +
                    'ring-1 ring-surface-3/80 accent-brand ' +
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-0'
                  }
                />
                <Sun size={14} className={aiDjUseTimeContext ? 'text-brand' : 'text-text-subtle'} />
                <span>Time-aware</span>
              </label>
            </div>
          </>
        )}
      </div>

      {/* Results */}
      <div className="px-4 sm:px-6 md:px-8 pt-2 pb-8">
        {aiDjGeneratedSongs.length > 0 && (
          <div className="animate-fade-in">
            {aiDjValidation && (
              <div className="mb-4 rounded-xl border border-surface-highlight bg-surface-1 p-4" aria-live="polite">
                <div className="flex items-start gap-3">
                  {aiDjValidation.auditStatus === 'passed' ? (
                    <ShieldCheck size={20} className="mt-0.5 shrink-0 text-success" />
                  ) : (
                    <AlertTriangle size={20} className="mt-0.5 shrink-0 text-warning" />
                  )}
                  <div className="min-w-0 flex-1">
                    <h3 className="text-body font-semibold text-text-main">Request safeguards</h3>
                    <div className="mt-2 flex flex-wrap gap-2 text-meta">
                      {aiDjValidation.requiredStyles?.map(style => (
                        <span key={`required-${style}`} className="rounded-full bg-success/10 px-2.5 py-1 text-success">
                          Required: {style}
                        </span>
                      ))}
                      {aiDjValidation.excludedTerms?.map(term => (
                        <span key={`excluded-${term}`} className="rounded-full bg-error/10 px-2.5 py-1 text-error">
                          Excluded: {term}
                        </span>
                      ))}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-meta text-text-secondary">
                      {deterministicRejectCount > 0 && (
                        <span>{deterministicRejectCount} weak or conflicting candidate matches removed</span>
                      )}
                      {aiDjValidation.auditStatus === 'passed' && (
                        <span>
                          Final AI review checked {aiDjValidation.auditReviewed} tracks
                          {aiDjValidation.auditRejected > 0 ? ` and vetoed ${aiDjValidation.auditRejected}` : ''}
                        </span>
                      )}
                      {aiDjValidation.auditStatus === 'unavailable' && (
                        <span className="text-warning">Final AI review unavailable; deterministic safeguards were still applied</span>
                      )}
                      {aiDjValidation.auditStatus === 'failed' && (
                        <span className="text-warning">Final AI review failed; deterministic safeguards were still applied</span>
                      )}
                    </div>
                    {aiDjValidation.shortened && (
                      <p className="mt-2 text-meta text-warning">
                        {aiDjValidation.shortfallReason === 'audit_limit_reached'
                          ? 'The result is shorter than requested because the review limit was reached while checking additional tracks.'
                          : aiDjValidation.shortfallReason === 'search_limit_reached'
                            ? 'The result is shorter than requested because the search limit was reached. More matching tracks may remain in the library.'
                            : 'The result is shorter than requested because no more eligible tracks matched your request.'}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* DJ Mode: Phase Timeline and Plan Info */}
            {aiDjMode && aiDjPlan && (
              <div className="mb-6">
                {/* Intent Summary */}
                <div className="bg-surface-1 rounded-xl p-4 mb-4 border border-surface-highlight">
                  <h3 className="text-body text-text-main mb-2 flex items-center gap-2">
                    <Radio size={18} className="text-brand" />
                    {aiDjPlan.intentSummary || 'DJ Set'}
                  </h3>
                  <div className="flex gap-4 text-meta text-text-secondary">
                    <span>Persona: {PERSONA_DESCRIPTIONS[aiDjPlan.persona]?.name || aiDjPlan.persona}</span>
                    <span>Duration: {aiDjPlan.targetDurationMin} min</span>
                    <span>{aiDjGeneratedSongs.length} songs</span>
                    {aiDjPlan.fromCache && (
                      <span className="text-xs bg-surface-highlight px-2 py-0.5 rounded-full">cached</span>
                    )}
                  </div>
                </div>

                {/* Phase Timeline */}
                {aiDjPlan.phases && aiDjPlan.phases.length > 0 && (
                  <div className="mb-4">
                    <h4 className="text-meta text-text-secondary mb-2">Set Phases</h4>
                    <div className="flex gap-1">
                      {aiDjPlan.phases.map((phase, i) => {
                        // Calculate phase width based on target count
                        const totalSongs = aiDjPlan.phases.reduce((sum, p) => sum + p.targetCount, 0);
                        const widthPercent = (phase.targetCount / totalSongs) * 100;
                        
                        // Color based on energy level
                        const energyColors: Record<string, string> = {
                          low: 'bg-blue-500/70',
                          medium: 'bg-brand/70',
                          high: 'bg-orange-500/70',
                        };
                        const bgColor = energyColors[phase.targetEnergy] || 'bg-surface-highlight';
                        
                        return (
                          <div 
                            key={i}
                            className={`${bgColor} rounded-lg p-2 text-center transition-all hover:opacity-80`}
                            style={{ width: `${widthPercent}%`, minWidth: '60px' }}
                            title={`${phase.name}: ${phase.minBPM}-${phase.maxBPM} BPM, ${phase.targetEnergy} energy, ${phase.targetCount} songs`}
                          >
                            <div className="text-meta text-white font-medium truncate">{phase.name}</div>
                            <div className="text-xs text-white/70">{phase.targetCount} songs</div>
                            <div className="text-xs text-white/70">{phase.minBPM}-{phase.maxBPM} BPM</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* DJ Narration (if talk mode) */}
                {aiDjTalkMode && aiDjNarration && (
                  <div className="bg-surface-2 rounded-xl p-4 border border-surface-highlight">
                    <h4 className="text-meta text-text-secondary mb-2 flex items-center gap-2">
                      <Mic2 size={14} />
                      DJ Talk Cues
                    </h4>
                    {aiDjNarration.intro && (
                      <p className="text-body text-text-main italic mb-2">"{aiDjNarration.intro}"</p>
                    )}
                    {aiDjNarration.phaseIntros && aiDjNarration.phaseIntros.length > 0 && (
                      <div className="text-meta text-text-secondary space-y-1">
                        {aiDjNarration.phaseIntros.map((intro, i) => (
                          <p key={i}>Phase {i + 1}: "{intro}"</p>
                        ))}
                      </div>
                    )}
                    {aiDjNarration.outro && (
                      <p className="text-body text-text-main italic mt-2">"{aiDjNarration.outro}"</p>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between mb-6">
              <div>
                <h2 className="text-section text-text-main mb-1 flex items-center gap-2">
                  {aiDjMode ? 'DJ Set Queue' : (aiDjFilter?.description || 'Generated Playlist')}
                  {!aiDjMode && aiDjFilter?.fromCache && (
                    <span className="text-xs bg-surface-highlight text-text-subtle px-2 py-0.5 rounded-full font-normal">
                      cached
                    </span>
                  )}
                </h2>
                {aiDjFilter?.source && (
                  <span className="inline-flex items-center gap-1 text-meta text-text-secondary mb-2">
                    <Server size={12} />
                    {aiDjFilter.source === 'all' ? 'All available sources' : aiDjFilter.source === 'plex' ? 'Plex music' : 'Local music'}
                  </span>
                )}
                {retrievalDiagnostics?.mode === 'semantic' && (
                  <details className="mb-2 max-w-xl rounded-lg border border-surface-highlight bg-surface-2 px-3 py-2 text-meta text-text-secondary">
                    <summary className="cursor-pointer select-none font-medium text-text-main">
                      Semantic retrieval details
                      <span className="ml-2 font-normal text-text-subtle">
                        {retrievalDiagnostics.candidateCount} candidates considered
                      </span>
                    </summary>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-text-secondary sm:grid-cols-3">
                      {retrievalDiagnostics.returnedCount !== undefined && (
                        <div><dt className="text-text-subtle">Returned</dt><dd>{retrievalDiagnostics.returnedCount}</dd></div>
                      )}
                      {retrievalDiagnostics.trackMatches !== undefined && (
                        <div><dt className="text-text-subtle">Track matches</dt><dd>{retrievalDiagnostics.trackMatches}</dd></div>
                      )}
                      {retrievalDiagnostics.albumMatches !== undefined && (
                        <div><dt className="text-text-subtle">Album matches</dt><dd>{retrievalDiagnostics.albumMatches}</dd></div>
                      )}
                      {retrievalDiagnostics.artistMatches !== undefined && (
                        <div><dt className="text-text-subtle">Artist matches</dt><dd>{retrievalDiagnostics.artistMatches}</dd></div>
                      )}
                      {retrievalDiagnostics.phaseCandidateCounts && (
                        <div><dt className="text-text-subtle">Phase pools</dt><dd>{retrievalDiagnostics.phaseCandidateCounts.join(' / ')}</dd></div>
                      )}
                      {retrievalDiagnostics.negativeQueryApplied && (
                        <div><dt className="text-text-subtle">Negative intent</dt><dd>Applied</dd></div>
                      )}
                    </dl>
                  </details>
                )}
                {aiDjMode && (aiDjFilter?.minYear || aiDjFilter?.genres?.length) && (
                  <div className="flex flex-wrap gap-2 text-meta text-text-secondary mb-2" aria-label="Applied DJ set filters">
                    {aiDjFilter?.genres?.map(genre => (
                      <span key={genre} className="bg-surface-highlight px-2 py-1 rounded-lg">{genre}</span>
                    ))}
                    {aiDjFilter?.minYear && aiDjFilter.minYear > 0 && (
                      <span className="bg-brand/20 text-brand px-2 py-1 rounded-lg">
                        Matched era: {aiDjFilter.minYear}-{aiDjFilter.maxYear}
                      </span>
                    )}
                  </div>
                )}
                {/* Genre tags with proportions for multi-genre blend (playlist mode only) */}
                {!aiDjMode && (
                  <>
                    <div className="flex flex-wrap gap-2 text-meta text-text-secondary mb-2">
                      {aiDjFilter?.matchedGenres && aiDjFilter.matchedGenres.length > 0 ? (
                        aiDjFilter.matchedGenres.map(g => (
                          <span 
                            key={g.name} 
                            className="bg-surface-highlight px-2 py-1 rounded-lg flex items-center gap-1"
                            title={`Score: ${g.score}, Songs: ${g.songCount}`}
                          >
                            {g.name}
                            {aiDjFilter.blendMode === 'mixed' && (
                              <span className="text-brand text-meta font-medium">
                                {Math.round(g.proportion * 100)}%
                              </span>
                            )}
                          </span>
                        ))
                      ) : (
                        aiDjFilter?.genres?.map(g => (
                          <span key={g} className="bg-surface-highlight px-2 py-1 rounded-lg">{g}</span>
                        ))
                      )}
                      {aiDjFilter?.minYear && aiDjFilter.minYear > 0 && (
                        <span className="bg-surface-highlight px-2 py-1 rounded-lg">{aiDjFilter.minYear}-{aiDjFilter.maxYear}</span>
                      )}
                      {aiDjFilter?.blendMode === 'mixed' && (
                        <span className="bg-brand/20 text-brand px-2 py-1 rounded-lg flex items-center gap-1">
                          <Shuffle size={12} />
                          Blended
                        </span>
                      )}
                    </div>
                    {/* Mood/Energy/Occasion indicators */}
                    {(aiDjFilter?.mood || aiDjFilter?.energy || aiDjFilter?.tempo || aiDjFilter?.occasion) && (
                      <div className="flex flex-wrap gap-2 text-meta">
                        {aiDjFilter?.mood && (
                          <span className="flex items-center gap-1 bg-brand/20 text-brand px-2 py-1 rounded-lg">
                            <Heart size={12} />
                            {aiDjFilter.mood}
                          </span>
                        )}
                        {aiDjFilter?.energy && (
                          <span className="flex items-center gap-1 bg-brand/15 text-brand px-2 py-1 rounded-lg">
                            <Zap size={12} />
                            {aiDjFilter.energy} energy
                          </span>
                        )}
                        {aiDjFilter?.tempo && (
                          <span className="flex items-center gap-1 bg-brand/15 text-brand px-2 py-1 rounded-lg">
                            <Clock size={12} />
                            {aiDjFilter.tempo} tempo
                          </span>
                        )}
                        {aiDjFilter?.occasion && (
                          <span className="bg-brand/20 text-brand px-2 py-1 rounded-lg">
                            {aiDjFilter.occasion}
                          </span>
                        )}
                        {aiDjFilter?.instrumental && (
                          <span className="bg-brand/15 text-brand px-2 py-1 rounded-lg">
                            Instrumental
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
              
              <div className="flex gap-3">
                <Button
                  onClick={handlePlay}
                  variant="primary"
                  accent="brand"
                  leftIcon={<Play size={18} fill="currentColor" />}
                  className="rounded-full px-6 py-2 font-semibold"
                >
                  {aiDjMode ? 'Play Set' : 'Play All'}
                </Button>
                <Button
                  onClick={handleSave}
                  variant="secondary"
                  leftIcon={<Save size={18} />}
                  className="rounded-full px-6 py-2 font-semibold"
                >
                  Save Playlist
                </Button>
              </div>
            </div>

            <div className="bg-surface-1 rounded-xl border border-surface-highlight overflow-hidden">
              <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="bg-surface-2 text-text-subtle text-xs uppercase tracking-wider font-medium">
                  <tr>
                    <th className="px-6 py-3 w-12">#</th>
                    <th className="px-6 py-3">Title</th>
                    <th className="px-6 py-3">Artist</th>
                    <th className="px-6 py-3">Album</th>
                    {aiDjMode && <th className="px-6 py-3 text-right">BPM</th>}
                    <th className="px-6 py-3 text-right">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-highlight">
                  {aiDjGeneratedSongs.map((song, index) => (
                    <tr key={song.id} className="group hover:bg-surface-highlight/50 transition-colors cursor-pointer" onClick={() => playSong(song, aiDjGeneratedSongs)}>
                      <td className="px-6 py-3 text-text-subtle text-center">{index + 1}</td>
                      <td className="px-6 py-3 font-medium text-text-main">
                        <span className="inline-flex items-center gap-2">
                          {song.title}
                          {song.source === 'plex' && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-brand/15 px-2 py-0.5 text-xs font-medium text-brand"
                              title={song.sourceName ? `Plex Media Server: ${song.sourceName}` : 'Plex Media Server'}
                            >
                              <Server size={11} /> Plex
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="px-6 py-3 text-text-secondary">{song.artist}</td>
                      <td className="px-6 py-3 text-text-secondary">{song.album}</td>
                      {aiDjMode && <td className="px-6 py-3 text-right text-text-secondary" title="Tempo and source used when this DJ set was generated">
                        {(() => {
                          const feature = queueAnalysis?.session === spotifySessionGeneration ? queueAnalysis.byId[song.id] : undefined;
                          return feature?.bpm == null ? 'Unknown' : `${feature.bpm} · ${feature.bpmSource === 'spotify' ? 'Spotify' : feature.bpmSource === 'manual' ? 'Manual' : 'Measured'}`;
                        })()}
                      </td>}
                      <td className="px-6 py-3 text-text-subtle text-right font-mono text-xs">
                        {formatTime(song.duration)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          </div>
        )}

        {/* Loading State */}
        {aiDjIsLoading && (
          <div className="flex flex-col items-center justify-center h-64 text-text-subtle animate-pulse">
            <RefreshCw size={48} className="mb-4 text-brand animate-spin" />
            <p className="text-body text-text-main mb-2">
              {aiDjMode ? 'Building your DJ set...' : 'Generating playlist...'}
            </p>
            <p className="text-meta text-text-subtle">
              {aiDjMode 
                ? 'Analyzing your library and crafting the perfect energy arc' 
                : 'Finding the best matches in your library'
              }
            </p>
          </div>
        )}

        {aiDjGeneratedSongs.length === 0 && !aiDjIsLoading && (
          <div className="flex flex-col items-center pt-8 pb-4">
            <div className="mb-6 text-center">
              {aiDjMode ? <Radio size={36} className="mx-auto mb-3 opacity-30" /> : <Music size={36} className="mx-auto mb-3 opacity-30" />}
              <p className="text-text-subtle">{aiDjMode ? 'Enter a prompt above to start your DJ set.' : 'Enter a prompt above to generate a playlist.'}</p>
            </div>
            <div className="w-full max-w-3xl">
              <p className="text-meta text-text-secondary mb-3">Try a starter prompt:</p>
              <div className="flex flex-wrap gap-2">
                {(aiDjMode ? [
                  'High energy festival peak time',
                  'Late night deep house session',
                  'Sunset rooftop lounge',
                  'Underground techno journey',
                  'Warm summer pool vibes',
                ] : [
                  'Upbeat morning workout',
                  'Late night chill vibes',
                  '90s alternative rock',
                  'Jazz for studying',
                  'Electronic dance energy',
                  'Happy Sunday morning',
                  'Focus and flow',
                ]).map(prompt => (
                  <button
                    key={prompt}
                    onClick={() => setAIDJPrompt(prompt)}
                    className="px-3 py-1.5 rounded-full bg-surface-1 hover:bg-surface-2 text-text-secondary hover:text-text-main text-sm border border-surface-3 hover:border-brand/30 transition-all duration-150"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
