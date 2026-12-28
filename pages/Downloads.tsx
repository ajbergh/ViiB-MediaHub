import { SpotifyAccountNotice } from '../components/SpotifyAccountNotice';
/**
 * ViiB MediaHub - Downloads Page
 * 
 * Manages and displays Spotify download queue with real-time progress.
 * 
 * Features:
 * - Real-time progress updates via SSE (Server-Sent Events)
 * - Filter by status (all, active, completed, failed)
 * - Retry failed downloads
 * - Clear completed downloads
 * - Direct URL download dialog
 * - Status indicators with progress bars
 * - Auth expiry detection with notification to reconnect
 * 
 * Download statuses: queued, downloading, converting, completed, failed, auth_required
 * 
 * @module Downloads
 */

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Download, Loader2, CheckCircle, XCircle, Clock, Trash2, Music, RefreshCw, RotateCcw, Link2, AlertTriangle } from 'lucide-react';
import { useNavigate } from 'react-router';
import api, { ApiSpotifyDownload } from '../services/api';
import ConfirmDialog from '../components/ConfirmDialog';
import DirectDownloadDialog from '../components/DirectDownloadDialog';
import { useStore } from '../store';
import { Page, PageHeader } from '../components/ui/Page';
import { Button } from '../components/ui/Button';
import { getEventStreamURL } from '../services/eventStreamURL';

export const Downloads: React.FC = () => {
  const mediaDisabled = useStore(s => !s.spotifyConnected || s.spotifyAccountProduct !== 'premium');
  const [downloads, setDownloads] = useState<ApiSpotifyDownload[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [sseHealthy, setSseHealthy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'active' | 'completed' | 'failed'>('all');
  const [confirmDialog, setConfirmDialog] = useState<{
    type: 'clearQueue' | 'clearCompleted' | null;
  }>({ type: null });
  const [showDirectDownload, setShowDirectDownload] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const queueRefreshTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const showToast = useStore(state => state.showToast);
  const navigate = useNavigate();

  // Fetch downloads function - memoized for reuse
  const fetchDownloads = useCallback(async () => {
    try {
      const data = await api.getDownloads();
      setDownloads(data || []);
      setHasError(false);
    } catch (error) {
      console.error('Failed to fetch downloads:', error);
      setHasError(true);
    }
  }, []);

  const scheduleDownloadsRefresh = useCallback(() => {
    if (queueRefreshTimeoutRef.current) return;
    queueRefreshTimeoutRef.current = setTimeout(() => {
      queueRefreshTimeoutRef.current = null;
      void fetchDownloads();
    }, 100);
  }, [fetchDownloads]);

  // Fetch initial downloads
  useEffect(() => {
    const initialFetch = async () => {
      await fetchDownloads();
      setIsLoading(false);
    };
    initialFetch();
  }, [fetchDownloads]);

  // Polling fallback for SSE - ensures UI stays updated even if SSE fails
  useEffect(() => {
    // Poll every 3 seconds when there are active downloads
    const hasActiveDownloads = downloads.some(d => d.status === 'downloading' || d.status === 'converting' || d.status === 'queued');
    
    if (hasActiveDownloads && !isLoading && !sseHealthy) {
      pollIntervalRef.current = setInterval(fetchDownloads, 3000);
    }

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, [downloads, isLoading, sseHealthy, fetchDownloads]);

  // Connect to SSE for real-time updates
  useEffect(() => {
    // Don't connect if still loading or if we had an error
    if (isLoading || hasError) return;

    let eventSource: EventSource | null = null;
    let reconnectTimeout: NodeJS.Timeout | null = null;
    
    const connect = async () => {
      try {
        const source = new EventSource(await getEventStreamURL('/api/spotify/downloads/events'));
        if (disposed) {
          source.close();
          return;
        }
        eventSource = source;
        eventSourceRef.current = eventSource;
        eventSource.onopen = () => setSseHealthy(true);

        eventSource.onmessage = (event) => {
          try {
            const progress: { downloadId: string; progress: number; status: string; error?: string } = JSON.parse(event.data);

            if (progress.status === 'queue_changed') {
              scheduleDownloadsRefresh();
              return;
            }
            
            // Handle auth_required event - Spotify session expired
            if (progress.status === 'auth_required') {
              setAuthRequired(true);
              showToast({
                type: 'error',
                message: progress.error || 'Spotify session expired. Please reconnect to Spotify.',
              });
              return;
            }
            
            // Update the matching download
            setDownloads(prev => {
              const existing = prev.find(d => d.id === progress.downloadId);
              if (existing) {
                return prev.map(d => 
                  d.id === progress.downloadId 
                    ? { ...d, progress: progress.progress, status: progress.status as any, errorMessage: progress.error }
                    : d
                );
              } else {
                // If download doesn't exist yet, refetch all downloads
                fetchDownloads();
                return prev;
              }
            });
          } catch (error) {
            console.error('Failed to parse SSE message:', error);
          }
        };

        eventSource.onerror = () => {
          console.warn('SSE connection error, will reconnect...');
          setSseHealthy(false);
          if (eventSource) {
            eventSource.close();
          }
          // Reconnect after 5 seconds
          reconnectTimeout = setTimeout(() => { void connect(); }, 5000);
        };
      } catch (error) {
        console.error('Failed to create SSE connection:', error);
      }
    };

    let disposed = false;
    void connect();

    return () => {
      disposed = true;
      if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
      }
      if (eventSource) {
        eventSource.close();
      }
      if (queueRefreshTimeoutRef.current) {
        clearTimeout(queueRefreshTimeoutRef.current);
        queueRefreshTimeoutRef.current = null;
      }
    };
  }, [isLoading, hasError, fetchDownloads, scheduleDownloadsRefresh, showToast]);

  const handleDelete = async (id: string) => {
    try {
      await api.deleteDownload(id);
      setDownloads(prev => prev.filter(d => d.id !== id));
    } catch (error) {
      console.error('Failed to delete download:', error);
      showToast({ type: 'error', message: 'Failed to delete download' });
    }
  };

  const handleRetry = async (id: string) => {
    try {
      await api.retryDownload(id);
      // Update local state immediately
      setDownloads(prev => prev.map(d => 
        d.id === id ? { ...d, status: 'queued' as const, progress: 0, errorMessage: undefined } : d
      ));
    } catch (error) {
      console.error('Failed to retry download:', error);
      showToast({ type: 'error', message: 'Failed to retry download' });
    }
  };

  const handleForceRestart = async (id: string) => {
    try {
      await api.forceRestartDownload(id);
      // Update local state immediately
      setDownloads(prev => prev.map(d => 
        d.id === id ? { ...d, status: 'queued' as const, progress: 0, errorMessage: undefined } : d
      ));
    } catch (error) {
      console.error('Failed to force restart download:', error);
      showToast({ type: 'error', message: 'Failed to restart download' });
    }
  };

  const handleClearQueue = async () => {
    const queued = downloads.filter(d => d.status === 'queued');
    // Delete in parallel
    await Promise.all(queued.map(d => handleDelete(d.id)));
    setConfirmDialog({ type: null });
  };

  const handleClearCompleted = async () => {
    try {
      await api.clearCompletedDownloads();
      setDownloads(prev => prev.filter(d => d.status !== 'completed'));
    } catch (error) {
      console.error('Failed to clear completed downloads:', error);
      showToast({ type: 'error', message: 'Failed to clear completed downloads' });
    } finally {
      setConfirmDialog({ type: null });
    }
  };

  const handleRetryAllFailed = async () => {
    const failed = downloads.filter(d => d.status === 'failed');
    // Retry in parallel
    await Promise.all(failed.map(d => handleRetry(d.id)));
  };

  // Sort: downloading first, then converting, queued, failed, and completed
  // Within each group, sort by addedAt (oldest first for active, newest first for completed)
  const filteredDownloads = downloads.filter(d => {
    if (filter === 'all') return true;
    if (filter === 'active') return d.status === 'downloading' || d.status === 'converting' || d.status === 'queued';
    if (filter === 'completed') return d.status === 'completed';
    if (filter === 'failed') return d.status === 'failed';
    return true;
  }).sort((a, b) => {
    // Status priority: downloading > converting > queued > failed > completed
    const statusOrder = { downloading: 0, converting: 1, queued: 2, failed: 3, completed: 4 };
    const statusDiff = statusOrder[a.status] - statusOrder[b.status];
    if (statusDiff !== 0) return statusDiff;
    
    // For active work, oldest first (FIFO)
    if (a.status === 'downloading' || a.status === 'converting' || a.status === 'queued') {
      return a.addedAt - b.addedAt;
    }
    // For completed/failed, newest first
    return b.addedAt - a.addedAt;
  });

  const stats = {
    active: downloads.filter(d => d.status === 'downloading' || d.status === 'converting' || d.status === 'queued').length,
    completed: downloads.filter(d => d.status === 'completed').length,
    failed: downloads.filter(d => d.status === 'failed').length,
  };

  if (isLoading) {
    return (
      <div className="p-4 md:p-8 pb-32 flex flex-col items-center justify-center min-h-[60vh]">
        <Loader2 className="animate-spin text-brand mb-4" size={48} />
        <p className="text-text-secondary">Loading downloads...</p>
      </div>
    );
  }

  if (hasError) {
    return (
      <div className="p-4 md:p-8 pb-32 flex flex-col items-center justify-center min-h-[60vh]">
        <div className="mb-6 opacity-20">
          <XCircle size={80} className="text-error" />
        </div>
        <h1 className="text-2xl font-bold mb-2">Unable to Load Downloads</h1>
        <p className="text-text-subtle text-center max-w-sm mb-6">
          Could not connect to the backend. Make sure the server is running.
        </p>
        <Button
          variant="primary"
          accent="brand"
          leftIcon={<RotateCcw size={16} />}
          onClick={() => {
            setIsLoading(true);
            void fetchDownloads().finally(() => setIsLoading(false));
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (downloads.length === 0) {
    return (
      <Page>
        <PageHeader
          heading={
            <span className="flex items-center gap-3">
              <Download className="text-brand" size={32} />
              Downloads
            </span>
          }
          subtitle="Manage your Spotify downloads"
          actions={
            <Button
              variant="primary"
              accent="brand"
              disabled={mediaDisabled}
              title={mediaDisabled ? 'Connect a Spotify Premium account to download' : 'Queue a direct Spotify download URL'}
              onClick={() => setShowDirectDownload(true)}
              leftIcon={<Link2 size={18} />}
            >
              Direct Download
            </Button>
          }
        />
        <SpotifyAccountNotice />
        {mediaDisabled && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-text-secondary">
            <span>Downloads require a connected Spotify Premium account. You can still browse the public catalog in Spotify.</span>
            <Button size="sm" variant="secondary" onClick={() => navigate('/spotify')}>Open Spotify</Button>
          </div>
        )}
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-surface-border bg-surface-1 px-6 py-16 text-center">
          <div className="w-16 h-16 rounded-full bg-surface-2 flex items-center justify-center mb-4 text-text-subtle">
            <Download size={32} />
          </div>
          <h2 className="text-xl font-bold text-text-main mb-2">No downloads yet</h2>
          <p className="text-text-secondary text-sm max-w-md mb-6">
            Download songs, albums, or playlists from Spotify to listen offline. Look for the download button on any track, or download directly from a Spotify URL.
          </p>
          {!mediaDisabled && (
            <Button
              variant="primary"
              accent="brand"
              onClick={() => setShowDirectDownload(true)}
              leftIcon={<Link2 size={18} />}
            >
              Download from URL
            </Button>
          )}
        </div>
        <DirectDownloadDialog
          isOpen={showDirectDownload}
          onClose={() => setShowDirectDownload(false)}
          onQueued={fetchDownloads}
        />
      </Page>
    );
  }

  // Return to Spotify and refresh the current authentication state.
  const handleReconnectSpotify = async () => {
    navigate('/spotify');
    // Clear the auth required flag since user is re-authenticating
    try {
      await api.refreshSpotifyAuth();
      setAuthRequired(false);
    } catch (error) {
      console.error('Failed to clear auth required flag:', error);
    }
  };

  return (
    <Page>
      {/* Auth Required Banner */}
      {authRequired && (
        <div className="mb-6 bg-warning/20 border border-warning/50 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <AlertTriangle className="text-warning shrink-0" size={24} />
            <div>
              <p className="font-semibold text-warning">Spotify Session Expired</p>
              <p className="text-sm text-text-secondary">Please reconnect to Spotify to continue downloading.</p>
            </div>
          </div>
          <Button
            variant="primary"
            accent="discovery"
            onClick={handleReconnectSpotify}
          >
            Reconnect to Spotify
          </Button>
        </div>
      )}

      <SpotifyAccountNotice />
      <PageHeader
        heading={
          <span className="flex items-center gap-3">
            <Download className="text-brand" size={32} />
            Downloads
          </span>
        }
        subtitle="Manage your Spotify downloads"
        actions={
          <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            accent="brand"
            disabled={mediaDisabled}
            title={mediaDisabled ? 'Connect a Spotify Premium account to download' : 'Queue a direct Spotify download URL'}
            onClick={() => setShowDirectDownload(true)}
            leftIcon={<Link2 size={18} />}
          >
            Direct Download
          </Button>
          {stats.failed > 0 && (
            <Button
              variant="secondary"
              disabled={mediaDisabled}
              onClick={handleRetryAllFailed}
              leftIcon={<RotateCcw size={18} />}
            >
              Retry All Failed
            </Button>
          )}
          {downloads.some(d => d.status === 'completed') && (
            <Button
              variant="secondary"
              onClick={() => setConfirmDialog({ type: 'clearCompleted' })}
              leftIcon={<CheckCircle size={18} />}
            >
              Clear Completed
            </Button>
          )}
          {downloads.some(d => d.status === 'queued') && (
            <Button
              variant="secondary"
              onClick={() => setConfirmDialog({ type: 'clearQueue' })}
              leftIcon={<Trash2 size={18} />}
              className="hover:text-error"
            >
              Clear Queue
            </Button>
          )}
          </div>
        }
      />

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="bg-surface-1 p-4 rounded-lg">
          <div className="flex items-center gap-2 text-brand mb-1">
            <Loader2 size={18} className="animate-spin" />
            <span className="text-sm font-semibold">Active</span>
          </div>
          <p className="text-2xl font-bold">{stats.active}</p>
        </div>
        <div className="bg-surface-1 p-4 rounded-lg">
          <div className="flex items-center gap-2 text-success mb-1">
            <CheckCircle size={18} />
            <span className="text-sm font-semibold">Completed</span>
          </div>
          <p className="text-2xl font-bold">{stats.completed}</p>
        </div>
        <div className="bg-surface-1 p-4 rounded-lg">
          <div className="flex items-center gap-2 text-error mb-1">
            <XCircle size={18} />
            <span className="text-sm font-semibold">Failed</span>
          </div>
          <p className="text-2xl font-bold">{stats.failed}</p>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2 mb-6 border-b border-surface-border">
        <button
          onClick={() => setFilter('all')}
          className={`px-4 py-2 font-semibold transition-all border-b-2 ${
            filter === 'all'
              ? 'border-brand text-brand'
              : 'border-transparent text-text-secondary hover:text-text-main'
          }`}
        >
          All ({downloads.length})
        </button>
        <button
          onClick={() => setFilter('active')}
          className={`px-4 py-2 font-semibold transition-all border-b-2 ${
            filter === 'active'
              ? 'border-brand text-brand'
              : 'border-transparent text-text-secondary hover:text-text-main'
          }`}
        >
          Active ({stats.active})
        </button>
        <button
          onClick={() => setFilter('completed')}
          className={`px-4 py-2 font-semibold transition-all border-b-2 ${
            filter === 'completed'
              ? 'border-brand text-brand'
              : 'border-transparent text-text-secondary hover:text-text-main'
          }`}
        >
          Completed ({stats.completed})
        </button>
        <button
          onClick={() => setFilter('failed')}
          className={`px-4 py-2 font-semibold transition-all border-b-2 ${
            filter === 'failed'
              ? 'border-brand text-brand'
              : 'border-transparent text-text-secondary hover:text-text-main'
          }`}
        >
          Failed ({stats.failed})
        </button>
      </div>

      {/* Downloads List */}
      <div className="space-y-3">
        {filteredDownloads.map(download => (
          <DownloadCard key={download.id} download={download} onDelete={handleDelete} onRetry={handleRetry} onForceRestart={handleForceRestart} />
        ))}
      </div>

      {/* Clear Queue Button - Shown only if there are queued downloads */}
      {downloads.some(d => d.status === 'queued') && (
        <div className="mt-6">
          <button
            onClick={() => setConfirmDialog({ type: 'clearQueue' })}
            className="w-full bg-error hover:bg-error/90 text-white font-semibold py-2 rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            <Trash2 size={18} />
            Clear Queue
          </button>
        </div>
      )}

      {/* Confirm Dialogs */}
      <ConfirmDialog
        isOpen={confirmDialog.type === 'clearQueue'}
        title="Clear Download Queue?"
        message="Are you sure you want to clear all queued downloads?"
        confirmLabel="Clear Queue"
        variant="danger"
        onConfirm={handleClearQueue}
        onCancel={() => setConfirmDialog({ type: null })}
      />
      <ConfirmDialog
        isOpen={confirmDialog.type === 'clearCompleted'}
        title="Clear Completed Downloads?"
        message="Are you sure you want to clear all completed downloads? (Files will not be deleted)"
        confirmLabel="Clear Completed"
        variant="default"
        onConfirm={handleClearCompleted}
        onCancel={() => setConfirmDialog({ type: null })}
      />

      {/* Direct Download Dialog */}
      <DirectDownloadDialog
        isOpen={showDirectDownload}
        onClose={() => setShowDirectDownload(false)}
        onQueued={fetchDownloads}
      />
    </Page>
  );
};

interface DownloadCardProps {
  download: ApiSpotifyDownload;
  onDelete: (id: string) => void;
  onRetry: (id: string) => void;
  onForceRestart: (id: string) => void;
}

const DownloadCard: React.FC<DownloadCardProps> = ({ download, onDelete, onRetry, onForceRestart }) => {
  const mediaDisabled = useStore(s => !s.spotifyConnected || s.spotifyAccountProduct !== 'premium');
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [download.artworkUrl]);

  const getStatusIcon = () => {
    switch (download.status) {
      case 'queued':
        return <Clock className="text-text-muted" size={20} />;
      case 'downloading':
        return <Loader2 className="text-brand animate-spin" size={20} />;
      case 'converting':
        return <RefreshCw className="text-accent-blue animate-spin" size={20} />;
      case 'completed':
        return <CheckCircle className="text-success" size={20} />;
      case 'failed':
        return <XCircle className="text-error" size={20} />;
    }
  };

  const getStatusText = () => {
    switch (download.status) {
      case 'queued':
        return 'Queued';
      case 'downloading':
        return `Downloading... ${download.progress.toFixed(0)}%`;
      case 'converting':
        return 'Converting to MP3...';
      case 'completed':
        return 'Completed';
      case 'failed':
        return 'Failed';
    }
  };

  const formatDate = (timestamp: number) => {
    const date = new Date(timestamp * 1000);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  };

  return (
    <div className="bg-surface-1 hover:bg-surface-2 p-4 rounded-lg transition-colors">
      <div className="flex items-start gap-3 sm:gap-4">
        {/* Album Artwork */}
        <div className="w-12 h-12 bg-surface-3 rounded flex items-center justify-center flex-shrink-0 overflow-hidden">
          {download.artworkUrl && !imgError ? (
            <img 
              src={download.artworkUrl} 
              alt={download.album || download.title}
              className="w-full h-full object-cover"
              onError={() => setImgError(true)}
            />
          ) : (
            <Music className="text-text-muted" size={20} />
          )}
        </div>

        {/* Info */}
        <div className="flex-1 min-w-0">
          <h3 className="font-semibold text-text-main truncate mb-1">{download.title}</h3>
          <p className="text-sm text-text-secondary truncate mb-1">{download.artist}</p>
          {download.album && (
            <p className="text-xs text-text-muted truncate mb-2">{download.album}</p>
          )}
          
          {/* Status */}
          <div className="flex flex-wrap items-center gap-2 mb-2">
            {getStatusIcon()}
            <span className="text-sm font-medium">{getStatusText()}</span>
            <span className="text-xs text-text-muted">• {formatDate(download.addedAt)}</span>
          </div>

          {/* Progress Bar */}
          {download.status === 'downloading' && (
            <div className="h-2 bg-surface-3 rounded-full overflow-hidden">
              <div 
                className="h-full bg-brand transition-all duration-300"
                style={{ width: `${download.progress}%` }}
              />
            </div>
          )}

          {download.status === 'converting' && (
            <div className="h-2 bg-surface-3 rounded-full overflow-hidden" aria-label="Converting to MP3">
              <div className="h-full w-full bg-accent-blue animate-pulse" />
            </div>
          )}

          {/* Error Message */}
          {download.status === 'downloading' && download.errorMessage && (
            <p className="text-xs text-text-muted mt-2" role="status">{download.errorMessage}</p>
          )}
          {download.status === 'failed' && download.errorMessage && (
            <div className="bg-error/10 border border-error/30 rounded p-2 mt-2">
              <p className="text-xs text-error">{download.errorMessage}</p>
            </div>
          )}

          {/* File Path */}
          {download.status === 'completed' && download.filePath && (
            <p className="text-xs text-text-muted mt-2 font-mono truncate" title={download.filePath}>
              {download.filePath}
            </p>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Force Restart Button - for stuck transfers or conversions */}
          {(download.status === 'downloading' || download.status === 'converting') && (
            <button
              disabled={mediaDisabled}
              onClick={() => onForceRestart(download.id)}
              className="p-2 hover:bg-surface-3 rounded-lg transition-colors group disabled:opacity-50 disabled:cursor-not-allowed"
              title={`Force restart ${download.status === 'converting' ? 'conversion' : 'download'} (if stuck)`}
              aria-label={`Force restart ${download.status === 'converting' ? 'conversion' : 'download'} for ${download.title}`}
            >
              <RefreshCw className="text-text-muted group-hover:text-brand" size={18} />
            </button>
          )}

          {/* Retry Button - only for failed downloads */}
          {download.status === 'failed' && (
            <button
              disabled={mediaDisabled}
              onClick={() => onRetry(download.id)}
              className="p-2 hover:bg-surface-3 rounded-lg transition-colors group disabled:opacity-50 disabled:cursor-not-allowed"
              title="Retry download"
              aria-label={`Retry download for ${download.title}`}
            >
              <RotateCcw className="text-text-muted group-hover:text-brand" size={18} />
            </button>
          )}
          
          {/* Delete Button */}
          <button
            onClick={() => onDelete(download.id)}
            className="p-2 hover:bg-surface-3 rounded-lg transition-colors group"
            title={download.status === 'downloading' || download.status === 'converting' ? "Cancel processing" : "Remove from list"}
            aria-label={`${download.status === 'downloading' || download.status === 'converting' ? 'Cancel processing' : 'Remove from list'}: ${download.title}`}
          >
            <Trash2 className={`text-text-muted group-hover:text-error ${download.status === 'downloading' || download.status === 'converting' ? 'text-error' : ''}`} size={18} />
          </button>
        </div>
      </div>
    </div>
  );
};
