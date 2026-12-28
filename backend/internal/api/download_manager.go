// Package api provides the REST API handlers for ViiB MediaHub.
// This file implements the Spotify download management system.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ajbergh/viib-mediahub/internal/audio"
	"github.com/ajbergh/viib-mediahub/internal/db"
	"github.com/ajbergh/viib-mediahub/internal/logger"
	"github.com/ajbergh/viib-mediahub/internal/scanner"
	"github.com/ajbergh/viib-mediahub/internal/spotify"
	spotifyanalysis "github.com/ajbergh/viib-mediahub/internal/spotify/analysis"
	spotifyauth "github.com/ajbergh/viib-mediahub/internal/spotify/auth"
	"github.com/ajbergh/viib-mediahub/internal/validation"
	"github.com/google/uuid"
)

// Default and limits for concurrent downloads
const (
	DefaultConcurrentDownloads = 3
	MinConcurrentDownloads     = 1
	MaxConcurrentDownloads     = 10
	MinConversionWorkers       = 1
	MaxConversionWorkers       = 4
)

func defaultConversionWorkers() int {
	workers := runtime.GOMAXPROCS(0) - 1
	if workers < MinConversionWorkers {
		return MinConversionWorkers
	}
	if workers > MaxConversionWorkers {
		return MaxConversionWorkers
	}
	return workers
}

// dmLog is a helper for download manager logging
func dmLog(format string, v ...interface{}) {
	logger.DownloadManager(format, v...)
}

// dmLogDebug is a helper for verbose download manager logging (debug mode only)
func dmLogDebug(format string, v ...interface{}) {
	logger.DownloadManagerDebug(format, v...)
}

const (
	// StreamStallTimeout only measures a complete absence of audio bytes. Slow
	// but active transfers refresh the watchdog on every successful read.
	StreamStallTimeout = 2 * time.Minute
	// SetupStallTimeout allows concurrent workers to wait for serialized Spotify
	// login and asset setup without being mistaken for stalled transfers.
	SetupStallTimeout = 3 * time.Minute
	// FinalizationStallTimeout covers buffered writes, tagging, validation, and rename.
	FinalizationStallTimeout = 2 * time.Minute
	// MaxAutomaticStallRestarts recovers a transient stuck stream once without
	// allowing a permanently broken track to loop forever.
	MaxAutomaticStallRestarts = 1
)

// DownloadManager manages the Spotify download queue and processing.
// It maintains a persistent queue in SQLite and processes downloads concurrently.
// The manager uses librespot-go with bearer tokens from the configured auth provider
// and streams tracks directly from Spotify servers.
//
// Architecture:
//   - Downloads are queued in the spotify_downloads table
//   - A worker pool processes downloads concurrently (configurable 1-10 workers)
//   - Real-time progress updates are sent via SSE (Server-Sent Events)
//   - Purpose-scoped playback tokens come from the auth runtime (Web Player or legacy OAuth)
//   - Downloaded files are saved as Ogg/Vorbis and can be converted to MP3.
//
// Reliability Features:
//   - Rate limiting (1s delay between downloads) to prevent Spotify throttling
//   - Retry logic with exponential backoff (3 attempts) for transient errors
//   - Serialized audio-key requests and coalesced session recovery
//   - Phase-aware stall detection with one automatic recovery attempt
//   - Auth failure detection: notifies frontend when re-authentication is needed
type DownloadManager struct {
	tokenSource         spotifyTokenSource
	spotifyFeatures     func(context.Context, string) *spotifyanalysis.Observation
	spotifyReleaseDate  func(context.Context, string) string
	sessionPrepareMu    sync.Mutex
	db                  *db.DB                        // Database for persistent queue
	downloadDir         string                        // Root directory for downloaded files
	sessionManager      *spotify.SessionManager       // Manages librespot session lifecycle
	downloader          *spotify.Downloader           // Handles actual track downloads
	scanner             *scanner.Scanner              // Scanner for auto-rescan on download complete
	isRunning           bool                          // Whether the background processor is active
	activeDownloads     map[string]context.CancelFunc // Map of download ID -> cancel function
	activeConversions   map[string]context.CancelFunc // Post-processing jobs do not consume download slots
	restartRequests     map[string]bool               // Active downloads to requeue after their worker exits
	stallRestarts       map[string]int                // Automatic stall recoveries attempted per download
	downloadProgress    map[string]downloadTracker    // Tracks last progress update time for stall detection
	activeCount         int32                         // Atomic counter for active downloads
	maxConcurrent       int32                         // Maximum concurrent downloads (configurable)
	serialDownloads     atomic.Bool                   // One transfer at a time after a shared session stalls
	authRequired        bool                          // Whether Spotify re-authentication is needed
	authRequiredMu      sync.RWMutex                  // Protects authRequired
	mu                  sync.RWMutex                  // Protects activeDownloads and isRunning
	ctx                 context.Context               // Context for graceful shutdown
	cancel              context.CancelFunc            // Cancel function for context
	progressChan        chan DownloadProgress         // Internal progress event bus
	progressSubscribers map[chan DownloadProgress]struct{}
	progressSubsMu      sync.RWMutex
	workChan            chan downloadJob // Channel for dispatching work to workers
	oggToMP3Converter   func(context.Context, string, audio.MP3Metadata, audio.ActivityCallback) (string, error)
	conversionLimit     int
	conversionsRunning  int
	conversionChanged   chan struct{}
	conversionLimitMu   sync.Mutex
	workerWg            sync.WaitGroup // Wait group for worker goroutines
	conversionWg        sync.WaitGroup // Wait group for asynchronous audio conversions
	lastDownloadTime    time.Time      // For rate limiting between downloads
	rateLimitMu         sync.Mutex     // Protects lastDownloadTime
}

// downloadTracker tracks the progress of an active download for stall detection
type downloadTracker struct {
	lastProgress   int                   // Last reported progress percentage
	lastUpdateTime time.Time             // Last successful activity in the current phase
	phase          spotify.DownloadPhase // Current phase for phase-specific timeouts
	title          string                // Track title for logging
}

type downloadJob struct {
	download *db.SpotifyDownload
	ctx      context.Context
}

// DownloadProgress represents download progress for real-time updates via SSE.
// This struct is sent through the progressChan and serialized to JSON for
// Server-Sent Events streaming to the frontend.
//
// Status values:
//   - "queued": Download is waiting in queue
//   - "downloading": Download is in progress
//   - "converting": Download finished and Ogg-to-MP3 conversion is in progress
//   - "completed": Download finished successfully
//   - "failed": Download failed (see Error field)
//   - "auth_required": Spotify authentication required (token expired/revoked)
//   - "queue_changed": Queue membership changed and clients should refresh
type DownloadProgress struct {
	DownloadID string `json:"downloadId"`      // Unique download identifier
	Status     string `json:"status"`          // Download status or "queue_changed"
	Progress   int    `json:"progress"`        // 0-100 percentage
	Error      string `json:"error,omitempty"` // Error message if status is "failed"
}

// DownloadMetadata contains additional metadata for organizing downloaded files.
// This struct is serialized to JSON and stored in the SpotifyDownload.Metadata field.
//
// For album downloads:
//   - Files are saved to: {AlbumArtist}/{Album}/{TrackNumber}-{AlbumArtist}-{Title}.ogg
//
// For playlist downloads:
//   - Files are saved to: {PlaylistName}/{PlaylistOrder}-{Artist}-{Title}.ogg
type DownloadMetadata struct {
	TrackNumber   int    `json:"trackNumber,omitempty"`   // Track number within album (1-based)
	DiscNumber    int    `json:"discNumber,omitempty"`    // Disc number for multi-disc albums
	AlbumArtist   string `json:"albumArtist,omitempty"`   // Primary album artist
	ReleaseDate   string `json:"releaseDate,omitempty"`   // Album release date (YYYY-MM-DD)
	Genre         string `json:"genre,omitempty"`         // Genre classification
	PlaylistName  string `json:"playlistName,omitempty"`  // Playlist name (for playlist downloads)
	PlaylistOrder int    `json:"playlistOrder,omitempty"` // Position in playlist (1-based)
	ImageURL      string `json:"imageUrl,omitempty"`      // Album/playlist artwork URL for cover.jpg
}

type QueueDownloadRequest struct {
	Origins    []db.SpotifyDownloadOrigin
	SpotifyID  string
	SpotifyURI string
	Type       string
	Title      string
	Artist     string
	Album      string
	Metadata   *DownloadMetadata
}

// NewDownloadManager creates a new download manager.
// The manager is created in a stopped state and must be started with Start().
// It initializes a SessionManager and Downloader but does not authenticate
// with Spotify until the first download is processed.
//
// Parameters:
//   - database: Database connection for persistent queue and settings
//   - downloadDir: Root directory where downloaded files will be saved
//
// Returns:
//   - Initialized DownloadManager ready to be started
func NewDownloadManager(database *db.DB, downloadDir string, sources ...spotifyTokenSource) *DownloadManager {
	var source spotifyTokenSource = spotifyOAuthManager(database)
	if len(sources) > 0 && sources[0] != nil {
		source = sources[0]
	}
	ctx, cancel := context.WithCancel(context.Background())

	// Create session manager (will be initialized with access token when needed)
	cacheDir := downloadDir + "/.cache"
	sessionManager := spotify.NewSessionManager("", cacheDir)

	// Create downloader
	downloader := spotify.NewDownloader(sessionManager, downloadDir)

	// Load concurrent downloads setting from database, default to 3
	maxConcurrent := int32(DefaultConcurrentDownloads)
	if val, err := database.GetSetting("concurrent_downloads"); err == nil && val != "" {
		if n, err := strconv.Atoi(val); err == nil && n >= MinConcurrentDownloads && n <= MaxConcurrentDownloads {
			maxConcurrent = int32(n)
		}
	}
	dmLog("Max concurrent downloads: %d", maxConcurrent)
	conversionWorkers := defaultConversionWorkers()
	conversionSetting, conversionSettingErr := database.GetSetting("spotify_conversion_workers")
	if conversionSettingErr != nil {
		dmLog("Warning: failed to load conversion worker count: %v", conversionSettingErr)
	} else {
		validSetting := false
		if n, err := strconv.Atoi(conversionSetting); err == nil && n >= MinConversionWorkers && n <= MaxConversionWorkers {
			conversionWorkers = n
			validSetting = true
		}
		if !validSetting {
			if err := database.SetSetting("spotify_conversion_workers", strconv.Itoa(conversionWorkers)); err != nil {
				dmLog("Warning: failed to persist default conversion worker count: %v", err)
			}
		}
	}
	dmLog("MP3 conversion workers: %d", conversionWorkers)

	dm := &DownloadManager{
		db:                  database,
		downloadDir:         downloadDir,
		tokenSource:         source,
		sessionManager:      sessionManager,
		downloader:          downloader,
		isRunning:           false,
		activeDownloads:     make(map[string]context.CancelFunc),
		activeConversions:   make(map[string]context.CancelFunc),
		restartRequests:     make(map[string]bool),
		stallRestarts:       make(map[string]int),
		downloadProgress:    make(map[string]downloadTracker),
		activeCount:         0,
		maxConcurrent:       maxConcurrent,
		ctx:                 ctx,
		cancel:              cancel,
		progressChan:        make(chan DownloadProgress, 100),
		progressSubscribers: make(map[chan DownloadProgress]struct{}),
		workChan:            make(chan downloadJob, 50), // Buffer for queued work
		oggToMP3Converter:   audio.ConvertOggToMP3,
		conversionLimit:     conversionWorkers,
		conversionChanged:   make(chan struct{}),
	}

	return dm
}

// SetScanner sets the scanner reference for auto-rescan on download complete
func (dm *DownloadManager) SetScanner(sc *scanner.Scanner) {
	dm.scanner = sc
}

// Start begins processing the download queue with a pool of worker goroutines.
// This method is idempotent - calling it multiple times has no effect.
// The background processor runs with a 1-second ticker, dispatching queued
// downloads to available workers up to the configured concurrency limit.
//
// The goroutine will continue running until Stop() is called or the
// application context is cancelled.
func (dm *DownloadManager) Start() {
	dm.mu.Lock()
	if dm.isRunning {
		dm.mu.Unlock()
		dmLog("already running")
		return
	}
	dm.isRunning = true
	dm.mu.Unlock()

	// Reset any downloads that were stuck in 'downloading' status from a previous crash
	if count, err := dm.db.ResetStuckDownloads(); err != nil {
		dmLog("Warning: failed to reset stuck downloads: %v", err)
	} else if count > 0 {
		dmLog("Reset %d stuck downloads to queued status", count)
	}

	go dm.broadcastProgress()

	// Start worker goroutines
	workerCount := int(atomic.LoadInt32(&dm.maxConcurrent))
	for i := 0; i < workerCount; i++ {
		dm.workerWg.Add(1)
		go dm.downloadWorker(i)
	}
	dmLog("Started %d download workers", workerCount)

	go dm.processQueue()
	dmLog("started successfully")
}

// SetMaxConcurrent updates the maximum concurrent downloads.
// This takes effect on the next dispatch cycle. Existing downloads continue.
func (dm *DownloadManager) SetMaxConcurrent(n int) error {
	if n < MinConcurrentDownloads || n > MaxConcurrentDownloads {
		return fmt.Errorf("concurrent downloads must be between %d and %d", MinConcurrentDownloads, MaxConcurrentDownloads)
	}

	oldCount := atomic.LoadInt32(&dm.maxConcurrent)
	atomic.StoreInt32(&dm.maxConcurrent, int32(n))
	dmLog("Updated max concurrent downloads: %d -> %d", oldCount, n)

	// Persist to database
	if err := dm.db.SetSetting("concurrent_downloads", strconv.Itoa(n)); err != nil {
		dmLog("Warning: failed to persist concurrent_downloads setting: %v", err)
	}

	// If we need more workers, spawn them
	if int32(n) > oldCount {
		dm.mu.Lock()
		if dm.isRunning {
			for i := int(oldCount); i < n; i++ {
				dm.workerWg.Add(1)
				go dm.downloadWorker(i)
			}
			dmLog("Spawned %d additional workers", n-int(oldCount))
		}
		dm.mu.Unlock()
	}

	return nil
}

// GetMaxConcurrent returns the current max concurrent downloads setting.
func (dm *DownloadManager) GetMaxConcurrent() int {
	return int(atomic.LoadInt32(&dm.maxConcurrent))
}

// SetMaxConversionWorkers changes the independent Ogg-to-MP3 worker limit.
// Waiting conversions observe the new limit without interrupting active jobs.
func (dm *DownloadManager) SetMaxConversionWorkers(n int) error {
	if n < MinConversionWorkers || n > MaxConversionWorkers {
		return fmt.Errorf("conversion workers must be between %d and %d", MinConversionWorkers, MaxConversionWorkers)
	}

	dm.conversionLimitMu.Lock()
	dm.conversionLimit = n
	close(dm.conversionChanged)
	dm.conversionChanged = make(chan struct{})
	dm.conversionLimitMu.Unlock()

	if err := dm.db.SetSetting("spotify_conversion_workers", strconv.Itoa(n)); err != nil {
		return fmt.Errorf("persist conversion worker count: %w", err)
	}
	dmLog("Updated MP3 conversion workers: %d", n)
	return nil
}

func (dm *DownloadManager) GetMaxConversionWorkers() int {
	dm.conversionLimitMu.Lock()
	defer dm.conversionLimitMu.Unlock()
	return dm.conversionLimit
}

// SetDownloadDir updates the download directory for new downloads.
// Existing active downloads will continue to their original destination.
// The scanner is also updated if one is configured.
func (dm *DownloadManager) SetDownloadDir(dir string) error {
	dm.mu.Lock()
	defer dm.mu.Unlock()

	oldDir := dm.downloadDir
	dm.downloadDir = dir

	// Update the downloader with the new directory
	dm.downloader = spotify.NewDownloader(dm.sessionManager, dir)

	// Update the scanner if configured
	if dm.scanner != nil {
		dm.scanner.SetSpotifyDownloadDir(dir)
	}

	dmLog("Updated download directory: %s -> %s", oldDir, dir)
	return nil
}

// GetDownloadDir returns the current download directory
func (dm *DownloadManager) GetDownloadDir() string {
	dm.mu.RLock()
	defer dm.mu.RUnlock()
	return dm.downloadDir
}

// ensureSession prepares the librespot session using the manager context.
func (dm *DownloadManager) ensureSession() error { return dm.ensureSessionContext(dm.ctx) }

// ensureSessionContext obtains a playback token from the configured token source,
// falling back to the legacy OAuth manager only when no source was supplied.
// Token acquisition/renewal belongs to that source; session initialization is
// serialized, and authentication failures update the reconnect-required state.
func (dm *DownloadManager) ensureSessionContext(ctx context.Context) error {
	source := dm.tokenSource
	if source == nil {
		source = spotifyOAuthManager(dm.db)
	}
	prepare := func(ctx context.Context, token spotifyauth.Token) error {
		dm.sessionPrepareMu.Lock()
		defer dm.sessionPrepareMu.Unlock()
		if err := ctx.Err(); err != nil {
			return err
		}
		dm.sessionManager.UpdateAccessToken(token.Bearer())
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := dm.sessionManager.Initialize(); err != nil {
			return fmt.Errorf("failed to initialize session: %w", err)
		}
		return ctx.Err()
	}
	var err error
	if runtime, ok := source.(*spotifyAuthRuntime); ok {
		err = runtime.withPlayback(ctx, prepare)
	} else {
		var token spotifyauth.Token
		token, err = source.Token(ctx, spotifyauth.Playback)
		if err == nil {
			err = prepare(ctx, token)
		}
	}
	if err != nil {
		message := strings.ToLower(err.Error())
		if errors.Is(err, spotifyauth.ErrAuthenticationRequired) || errors.Is(err, spotifyauth.ErrDisabled) || strings.Contains(message, "credentials not configured") || strings.Contains(message, "re-authentication required") || strings.Contains(message, "login") || strings.Contains(message, "unauthorized") || strings.Contains(message, "invalid token") {
			dm.setAuthRequired(true, "Spotify session unavailable - please reconnect")
		}
		return err
	}
	dm.setAuthRequired(false, "")
	return nil
}

// setAuthRequired updates the authRequired flag and sends an SSE notification.
// This is called when the Spotify token is expired/revoked and re-authentication is needed.
func (dm *DownloadManager) setAuthRequired(required bool, message string) {
	dm.authRequiredMu.Lock()
	wasRequired := dm.authRequired
	dm.authRequired = required
	dm.authRequiredMu.Unlock()

	// Only send notification if state changed to required
	if required && !wasRequired {
		dmLog("AUTH REQUIRED: %s", message)
		// Send auth_required event via SSE
		select {
		case dm.progressChan <- DownloadProgress{
			DownloadID: "auth",
			Status:     "auth_required",
			Progress:   0,
			Error:      message,
		}:
		default: // Status polling remains authoritative when the event buffer is full.
		}
	} else if !required && wasRequired {
		dmLog("Auth requirement cleared")
	}
}

// IsAuthRequired returns whether Spotify re-authentication is needed.
// The frontend can poll this or listen for auth_required SSE events.
func (dm *DownloadManager) IsAuthRequired() bool {
	dm.authRequiredMu.RLock()
	defer dm.authRequiredMu.RUnlock()
	return dm.authRequired
}

// ClearAuthRequired clears the auth required flag.
// Called after successful re-authentication from the frontend.
func (dm *DownloadManager) ClearAuthRequired() {
	// A fresh authentication resets the shared-session serial fallback so
	// configured download concurrency is restored.
	dm.serialDownloads.Store(false)
	dm.setAuthRequired(false, "")
	// The next EnsureSession call observes the new token and safely rotates the
	// session after existing leases (downloads/playback) are released.
}

// EnsureSession is an exported wrapper for ensureSession.
// Used by the streaming API to initialize the session before streaming.
func (dm *DownloadManager) EnsureSession() error {
	return dm.ensureSession()
}

func (dm *DownloadManager) EnsureSessionContext(ctx context.Context) error {
	return dm.ensureSessionContext(ctx)
}

func (dm *DownloadManager) ensureSessionWithRetry(ctx context.Context) error {
	var lastErr error
	for attempt := 1; attempt <= 3; attempt++ {
		lastErr = dm.ensureSessionContext(ctx)
		if lastErr == nil || dm.IsAuthRequired() {
			return lastErr
		}
		if attempt == 3 {
			break
		}
		timer := time.NewTimer(time.Duration(1<<uint(attempt)) * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	return lastErr
}

// GetSessionManager returns the session manager for use by the streaming API.
// The session manager must be initialized via EnsureSession before use.
func (dm *DownloadManager) GetSessionManager() *spotify.SessionManager {
	return dm.sessionManager
}

// Stop halts download processing and waits for workers to finish
func (dm *DownloadManager) Stop() {
	dm.mu.Lock()
	if !dm.isRunning {
		dm.mu.Unlock()
		return
	}

	// Cancel all active downloads and conversions.
	for id, cancelFunc := range dm.activeDownloads {
		dmLog("Cancelling download: %s", id)
		cancelFunc()
	}
	for id, cancelFunc := range dm.activeConversions {
		dmLog("Cancelling conversion: %s", id)
		cancelFunc()
	}
	dm.mu.Unlock()

	// Cancel the context to stop the queue processor and workers
	dm.cancel()

	// Wait for download workers first. A worker can enqueue a conversion as it
	// exits, so conversionWg must not be waited until every worker is done.
	done := make(chan struct{})
	go func() {
		dm.workerWg.Wait()
		dm.conversionWg.Wait()
		close(done)
	}()

	select {
	case <-done:
		dmLog("All workers stopped gracefully")
	case <-time.After(10 * time.Second):
		dmLog("Warning: workers did not stop within timeout")
	}

	dm.mu.Lock()
	dm.activeDownloads = make(map[string]context.CancelFunc)
	dm.activeConversions = make(map[string]context.CancelFunc)
	dm.downloadProgress = make(map[string]downloadTracker)
	dm.restartRequests = make(map[string]bool)
	dm.stallRestarts = make(map[string]int)
	atomic.StoreInt32(&dm.activeCount, 0)
	dm.isRunning = false
	dm.mu.Unlock()

	dmLog("stopped")
}

// QueueDownload adds a new download to the persistent queue.
// The download is added with status "queued" and will be processed by the
// background worker. Downloads are processed in FIFO order based on added_at timestamp.
//
// Parameters:
//   - spotifyID: Spotify track ID (e.g., "3n3Ppam7vgaVa1iaRUc9Lp")
//   - spotifyURI: Spotify URI (e.g., "spotify:track:3n3Ppam7vgaVa1iaRUc9Lp")
//   - downloadType: "track", "album", or "playlist"
//   - title: Track title
//   - artist: Primary artist name
//   - album: Album name
//   - metadata: Optional additional metadata for file organization (can be nil)
//
// Returns:
//   - Download ID (UUID) for tracking
//   - error if database insertion fails
func (dm *DownloadManager) QueueDownload(spotifyID, spotifyURI, downloadType, title, artist, album string, metadata *DownloadMetadata) (string, error) {
	ids, err := dm.QueueDownloads([]QueueDownloadRequest{{
		SpotifyID: spotifyID, SpotifyURI: spotifyURI, Type: downloadType,
		Title: title, Artist: artist, Album: album, Metadata: metadata,
	}})
	if err != nil {
		return "", fmt.Errorf("failed to queue download: %w", err)
	}
	return ids[0], nil
}

var errNoDownloadableTracks = errors.New("download request contains no tracks")

// QueueDownloads atomically adds all tracks belonging to one logical request.
func (dm *DownloadManager) QueueDownloads(requests []QueueDownloadRequest) ([]string, error) {
	if len(requests) == 0 {
		return nil, errNoDownloadableTracks
	}
	downloads := make([]*db.SpotifyDownload, 0, len(requests))
	addedAt := time.Now().Unix()
	for _, request := range requests {
		if !validation.IsValidSpotifyID(request.SpotifyID) {
			return nil, fmt.Errorf("invalid Spotify track ID %q", request.SpotifyID)
		}
		metadataJSON := ""
		if request.Metadata != nil {
			encoded, err := json.Marshal(request.Metadata)
			if err != nil {
				return nil, fmt.Errorf("marshal download metadata: %w", err)
			}
			metadataJSON = string(encoded)
		}
		id := uuid.New().String()
		title := strings.TrimSpace(request.Title)
		if title == "" {
			title = "Unknown Track"
		}
		artist := strings.TrimSpace(request.Artist)
		if artist == "" {
			artist = "Unknown Artist"
		}
		downloads = append(downloads, &db.SpotifyDownload{
			ID: id, SpotifyID: request.SpotifyID, SpotifyURI: request.SpotifyURI,
			Type: request.Type, Title: title, Artist: artist, Album: request.Album,
			Status: "queued", Progress: 0, AddedAt: addedAt, Metadata: metadataJSON, Origins: request.Origins,
		})
	}
	queuedIDs, err := dm.db.AddDownloads(downloads)
	if err != nil {
		return nil, err
	}
	dm.progressChan <- DownloadProgress{Status: "queue_changed"}
	dmLog("Queued or reused %d Spotify tracks", len(queuedIDs))
	return queuedIDs, nil
}

// GetDownload retrieves a download by ID
func (dm *DownloadManager) GetDownload(id string) (*db.SpotifyDownload, error) {
	return dm.db.GetDownload(id)
}

// GetAllDownloads returns a limit/offset page of stored downloads across all statuses.
func (dm *DownloadManager) GetAllDownloads(limit, offset int) ([]db.SpotifyDownload, error) {
	return dm.db.GetAllDownloads(limit, offset)
}

// GetActiveQueueCount returns the exact queued plus in-progress count for UI.
func (dm *DownloadManager) GetActiveQueueCount() (int, error) {
	return dm.db.CountActiveDownloads()
}

// DeleteDownload removes a download from the queue
func (dm *DownloadManager) DeleteDownload(id string) error {
	// Cancel either phase before deleting the persistent row.
	dm.mu.Lock()
	if cancelFunc, exists := dm.activeDownloads[id]; exists {
		// Cancel the download
		cancelFunc()
		dmLog("Cancelled active download: %s", id)
	}
	if cancelFunc, exists := dm.activeConversions[id]; exists {
		cancelFunc()
		dmLog("Cancelled active conversion: %s", id)
	}
	delete(dm.restartRequests, id)
	delete(dm.stallRestarts, id)
	dm.mu.Unlock()

	if err := dm.db.DeleteDownload(id); err != nil {
		return err
	}
	dm.progressChan <- DownloadProgress{Status: "queue_changed"}
	return nil
}

// RetryDownload resets a failed download back to queued status for retry
func (dm *DownloadManager) RetryDownload(id string) error {
	if err := dm.db.ResetDownloadForRetry(id); err != nil {
		return fmt.Errorf("failed to reset download for retry: %w", err)
	}
	dmLog("Reset download for retry: %s", id)
	dm.mu.Lock()
	delete(dm.stallRestarts, id)
	dm.mu.Unlock()

	dm.progressChan <- DownloadProgress{
		DownloadID: id,
		Status:     "queued",
		Progress:   0,
	}

	return nil
}

// ForceRestartDownload forcefully cancels an active download (if running) and requeues it.
// This is useful for stuck downloads that are not making progress.
func (dm *DownloadManager) ForceRestartDownload(id string) error {
	// First, check if this download exists
	download, err := dm.db.GetDownload(id)
	if err != nil {
		return fmt.Errorf("download not found: %w", err)
	}

	// Cancel the transfer or conversion if it's active.
	dm.mu.Lock()
	delete(dm.stallRestarts, id)
	active := false
	if cancelFunc, exists := dm.activeDownloads[id]; exists {
		active = true
		dmLog("Force cancelling active download: %s - %s", download.Title, id)
		dm.restartRequests[id] = true
		cancelFunc()
		delete(dm.downloadProgress, id)
	}
	if cancelFunc, exists := dm.activeConversions[id]; exists {
		active = true
		dmLog("Force cancelling active conversion: %s - %s", download.Title, id)
		dm.restartRequests[id] = true
		cancelFunc()
	}
	dm.mu.Unlock()

	// An active worker owns the row until it exits; its deferred cleanup performs
	// the reset. Idle rows can be reset immediately.
	if !active {
		if err := dm.db.ResetDownloadForForceRestart(id); err != nil {
			return fmt.Errorf("failed to reset download for retry: %w", err)
		}
	}

	dmLog("Force restarted download: %s - %s", download.Title, id)

	if !active {
		dm.progressChan <- DownloadProgress{
			DownloadID: id,
			Status:     "queued",
			Progress:   0,
		}
	}

	return nil
}

// ClearCompletedDownloads removes all completed downloads from the queue
func (dm *DownloadManager) ClearCompletedDownloads() (int64, error) {
	count, err := dm.db.DeleteCompletedDownloads()
	if err != nil {
		return 0, fmt.Errorf("failed to clear completed downloads: %w", err)
	}
	dmLog("Cleared %d completed downloads", count)
	return count, nil
}

// SubscribeProgress registers an independent progress stream for one client.
func (dm *DownloadManager) SubscribeProgress() chan DownloadProgress {
	ch := make(chan DownloadProgress, 64)
	dm.progressSubsMu.Lock()
	dm.progressSubscribers[ch] = struct{}{}
	dm.progressSubsMu.Unlock()
	return ch
}

// UnsubscribeProgress removes and closes a client progress stream.
func (dm *DownloadManager) UnsubscribeProgress(ch chan DownloadProgress) {
	dm.progressSubsMu.Lock()
	if _, ok := dm.progressSubscribers[ch]; ok {
		delete(dm.progressSubscribers, ch)
		close(ch)
	}
	dm.progressSubsMu.Unlock()
}

func (dm *DownloadManager) sendProgressNonBlocking(progress DownloadProgress) {
	select {
	case dm.progressChan <- progress:
	case <-dm.ctx.Done():
	default:
	}
}

func (dm *DownloadManager) broadcastProgress() {
	for {
		select {
		case <-dm.ctx.Done():
			return
		case progress := <-dm.progressChan:
			dm.progressSubsMu.RLock()
			for subscriber := range dm.progressSubscribers {
				select {
				case subscriber <- progress:
				default:
					dmLogDebug("Dropping progress event for slow subscriber")
				}
			}
			dm.progressSubsMu.RUnlock()
		}
	}
}

// processQueue continuously dispatches queued downloads to worker goroutines.
// This is the main dispatcher loop that checks for new downloads every 1 second.
// The loop continues until the context is cancelled (via Stop() or application shutdown).
//
// Design notes:
//   - 5-second startup delay to allow application (systray, etc.) to fully initialize
//   - 1-second interval for responsive queue processing
//   - Dispatches up to maxConcurrent downloads in parallel
//   - Stall detection: uses phase-specific inactivity windows
//   - Graceful shutdown via context cancellation
func (dm *DownloadManager) processQueue() {
	dmLog("Queue processor starting...")

	// Wait for application to fully initialize before processing downloads.
	// This prevents crashes caused by librespot session initialization
	// racing with systray initialization on the main goroutine.
	select {
	case <-dm.ctx.Done():
		dmLog("Queue processor stopped during startup delay")
		return
	case <-time.After(5 * time.Second):
		dmLog("Startup delay complete, beginning queue processing")
	}

	ticker := time.NewTicker(1 * time.Second)            // Faster polling for better responsiveness
	stallCheckTicker := time.NewTicker(10 * time.Second) // Check for stalled downloads every 10 seconds
	statusTicker := time.NewTicker(30 * time.Second)     // Log status every 30 seconds for diagnostics
	defer ticker.Stop()
	defer stallCheckTicker.Stop()
	defer statusTicker.Stop()

	for {
		select {
		case <-dm.ctx.Done():
			dmLog("Queue processor stopped")
			// Workers select on dm.ctx.Done() too, so closing the channel here
			// would race with a worker draining a buffered job and panic on
			// "send on closed channel". Cancellation is the single stop signal.
			return
		case <-ticker.C:
			dm.dispatchDownloads()
		case <-stallCheckTicker.C:
			dm.checkForStalledDownloads()
		case <-statusTicker.C:
			// Periodic status logging for diagnostics
			activeCount := atomic.LoadInt32(&dm.activeCount)
			maxConcurrent := dm.effectiveDownloadConcurrency()
			dm.mu.RLock()
			activeMapLen := len(dm.activeDownloads)
			progressMapLen := len(dm.downloadProgress)
			dm.mu.RUnlock()
			dmLog("Queue status: activeCount=%d/%d, activeDownloads=%d, progressTrackers=%d",
				activeCount, maxConcurrent, activeMapLen, progressMapLen)
		}
	}
}

func downloadStallTimeout(phase spotify.DownloadPhase) time.Duration {
	switch phase {
	case spotify.DownloadPhaseStreaming:
		return StreamStallTimeout
	case spotify.DownloadPhaseFinalizing:
		return FinalizationStallTimeout
	default:
		return SetupStallTimeout
	}
}

func isDownloadStalled(tracker downloadTracker, now time.Time) bool {
	return now.Sub(tracker.lastUpdateTime) > downloadStallTimeout(tracker.phase)
}

func (dm *DownloadManager) recordDownloadActivity(id string, phase spotify.DownloadPhase) {
	dm.mu.Lock()
	if tracker, exists := dm.downloadProgress[id]; exists {
		tracker.phase = phase
		tracker.lastUpdateTime = time.Now()
		dm.downloadProgress[id] = tracker
	}
	dm.mu.Unlock()
}

// checkForStalledDownloads detects downloads with no successful activity in
// the timeout appropriate for their current phase.
func (dm *DownloadManager) checkForStalledDownloads() {
	dm.mu.Lock()
	activeCount := atomic.LoadInt32(&dm.activeCount)
	activeMapLen := len(dm.activeDownloads)
	progressMapLen := len(dm.downloadProgress)

	dmLogDebug("Stall check: activeCount=%d, activeDownloads=%d, downloadProgress=%d",
		activeCount, activeMapLen, progressMapLen)

	now := time.Now()
	type stalledDownload struct {
		id          string
		phase       spotify.DownloadPhase
		inactiveFor time.Duration
	}
	var stalled []stalledDownload
	for id, tracker := range dm.downloadProgress {
		if isDownloadStalled(tracker, now) {
			inactiveFor := now.Sub(tracker.lastUpdateTime)
			restartAttempt := dm.stallRestarts[id] + 1
			if cancelFunc, exists := dm.activeDownloads[id]; exists {
				if restartAttempt <= MaxAutomaticStallRestarts {
					dm.stallRestarts[id] = restartAttempt
					dm.restartRequests[id] = true
					dmLog("Download stalled during %s (no activity for %v); automatically restarting %s - %s",
						tracker.phase, inactiveFor.Round(time.Second), tracker.title, id)
					cancelFunc()
					delete(dm.downloadProgress, id)
					continue
				}
				dmLog("Download stalled again during %s (no activity for %v): %s - %s",
					tracker.phase, inactiveFor.Round(time.Second), tracker.title, id)
				cancelFunc()
			}
			delete(dm.downloadProgress, id)
			delete(dm.stallRestarts, id)
			stalled = append(stalled, stalledDownload{id: id, phase: tracker.phase, inactiveFor: inactiveFor})
		}
	}
	dm.mu.Unlock()

	for _, stalledDownload := range stalled {
		message := fmt.Sprintf("Download stalled during %s - no activity for %s",
			stalledDownload.phase, stalledDownload.inactiveFor.Round(time.Second))
		if changed, err := dm.db.MarkDownloadFailed(stalledDownload.id, message); err != nil {
			dmLog("Failed to mark stalled download %s: %v", stalledDownload.id, err)
		} else if changed {
			dm.progressChan <- DownloadProgress{
				DownloadID: stalledDownload.id,
				Status:     "failed",
				Progress:   0,
				Error:      message + ". Click retry to restart.",
			}
		}
	}
}

func (dm *DownloadManager) effectiveDownloadConcurrency() int32 {
	if dm.serialDownloads.Load() {
		return 1
	}
	return atomic.LoadInt32(&dm.maxConcurrent)
}

// dispatchDownloads fetches queued downloads and dispatches them to available workers.
func (dm *DownloadManager) dispatchDownloads() {
	if dm.IsAuthRequired() {
		return
	}
	// Check how many slots are available
	currentActive := atomic.LoadInt32(&dm.activeCount)
	maxConcurrent := dm.effectiveDownloadConcurrency()
	available := maxConcurrent - currentActive

	if available <= 0 {
		dmLogDebug("dispatchDownloads: no slots available (active=%d, max=%d)", currentActive, maxConcurrent)
		return // All workers are busy
	}

	// Get queued downloads
	queued, err := dm.db.GetQueuedDownloads(int(available))
	if err != nil {
		dmLog("Error fetching queued downloads: %v", err)
		return
	}

	if len(queued) == 0 {
		return // No downloads in queue
	}

	dmLogDebug("dispatchDownloads: %d queued, %d slots available", len(queued), available)

	// Filter out already-active downloads
	dm.mu.RLock()
	var toDispatch []db.SpotifyDownload
	for _, d := range queued {
		if _, active := dm.activeDownloads[d.ID]; !active {
			toDispatch = append(toDispatch, d)
		}
	}
	dm.mu.RUnlock()

	// Dispatch up to 'available' downloads
	dispatched := 0
	for _, download := range toDispatch {
		if int32(dispatched) >= available || atomic.LoadInt32(&dm.activeCount) >= dm.effectiveDownloadConcurrency() {
			break
		}

		// Mark as active before sending to worker
		dm.mu.Lock()
		if _, exists := dm.activeDownloads[download.ID]; exists {
			dm.mu.Unlock()
			continue // Already being processed
		}
		jobCtx, cancel := context.WithCancel(dm.ctx)
		if runtime, ok := dm.tokenSource.(*spotifyAuthRuntime); ok {
			cancel()
			jobCtx, cancel = runtime.requestContext(dm.ctx)
		}
		if jobCtx.Err() != nil || dm.IsAuthRequired() {
			cancel()
			dm.mu.Unlock()
			return
		}
		dm.activeDownloads[download.ID] = cancel
		dm.mu.Unlock()

		// Increment active count
		atomic.AddInt32(&dm.activeCount, 1)

		// Send to worker (non-blocking with buffer)
		select {
		case dm.workChan <- downloadJob{download: &db.SpotifyDownload{
			ID:         download.ID,
			SpotifyID:  download.SpotifyID,
			SpotifyURI: download.SpotifyURI,
			Type:       download.Type,
			Title:      download.Title,
			Artist:     download.Artist,
			Album:      download.Album,
			Status:     download.Status,
			Progress:   download.Progress,
			AddedAt:    download.AddedAt,
			Metadata:   download.Metadata,
		}, ctx: jobCtx}:
			dmLog("Dispatched download to worker: %s - %s", download.Title, download.ID)
			dispatched++
			// Store the context for this download
			dm.mu.Lock()
			dm.activeDownloads[download.ID] = cancel
			dm.mu.Unlock()
		default:
			// Work channel full, try again next tick
			dm.mu.Lock()
			delete(dm.activeDownloads, download.ID)
			dm.mu.Unlock()
			atomic.AddInt32(&dm.activeCount, -1)
			cancel() // Cancel context to avoid leak
		}
	}
}

// downloadWorker is a worker goroutine that processes downloads from the work channel.
func (dm *DownloadManager) downloadWorker(workerID int) {
	defer dm.workerWg.Done()
	dmLogDebug("Worker %d started", workerID)

	for {
		select {
		case <-dm.ctx.Done():
			dmLogDebug("Worker %d stopping (context cancelled)", workerID)
			return
		case job, ok := <-dm.workChan:
			if !ok {
				dmLogDebug("Worker %d stopping (channel closed)", workerID)
				return
			}
			dm.processDownload(workerID, job)
		}
	}
}

// resetForceRestartIfNotCompleted requeues a force-restarted row unless the
// worker managed to finish it before cleanup ran.
func (dm *DownloadManager) resetForceRestartIfNotCompleted(id, kind string) error {
	current, err := dm.db.GetDownload(id)
	if err == nil && current.Status == "completed" {
		dmLog("Skipping force-restart reset for already completed %s %s", kind, id)
		return fmt.Errorf("download already completed")
	}
	if err := dm.db.ResetDownloadForForceRestart(id); err != nil {
		dmLog("Failed to requeue force-restarted %s %s: %v", kind, id, err)
		return err
	}
	return nil
}

// processDownload handles a single download in a worker goroutine.
// This method:
//  1. Ensures the Spotify session is authenticated with a current provider bearer token
//  2. Downloads the track using librespot-go
//  3. Updates database with completion status
//  4. Sends progress updates via SSE channel
//  5. Tracks progress for stall detection
//
// Error handling:
//   - Panics: Recovered and logged, download marked as failed
//   - Session errors: Marks download as failed with session error message
//   - Download errors: Marks download as failed with download error message
//   - All errors are logged and sent via SSE for frontend display
func (dm *DownloadManager) processDownload(workerID int, job downloadJob) {
	download := job.download
	// Recover from any panics in the download process to prevent worker crash
	defer func() {
		if r := recover(); r != nil {
			dmLog("Worker %d PANIC processing %s: %v", workerID, download.ID, r)
			changed, _ := dm.db.MarkDownloadFailed(download.ID, fmt.Sprintf("Internal error: %v", r))
			if changed {
				dm.progressChan <- DownloadProgress{
					DownloadID: download.ID,
					Status:     "failed",
					Progress:   0,
					Error:      fmt.Sprintf("Internal error: %v", r),
				}
			}
		}

		// Cleanup: remove from active downloads, progress tracker, and decrement counter
		dm.mu.Lock()
		if cancel := dm.activeDownloads[download.ID]; cancel != nil {
			cancel()
		}
		restart := dm.restartRequests[download.ID]
		delete(dm.restartRequests, download.ID)
		delete(dm.activeDownloads, download.ID)
		delete(dm.downloadProgress, download.ID)
		if !restart {
			delete(dm.stallRestarts, download.ID)
		}
		dm.mu.Unlock()
		var newCount int32
		for {
			current := atomic.LoadInt32(&dm.activeCount)
			if current <= 0 {
				if atomic.CompareAndSwapInt32(&dm.activeCount, current, 0) {
					newCount = 0
					break
				}
				continue
			}
			if atomic.CompareAndSwapInt32(&dm.activeCount, current, current-1) {
				newCount = current - 1
				break
			}
		}
		dmLogDebug("Worker %d: finished processing %s, activeCount now %d", workerID, download.ID, newCount)
		if errors.Is(context.Cause(job.ctx), errSpotifyAccountChanged) {
			_, _ = dm.db.RequeueDownloading(download.ID)
		}
		if restart {
			if err := dm.resetForceRestartIfNotCompleted(download.ID, "download"); err == nil {
				dm.sendProgressNonBlocking(DownloadProgress{DownloadID: download.ID, Status: "queued", Progress: 0})
			}
		}
	}()

	// Get the cancel context for this download
	dm.mu.RLock()
	_, exists := dm.activeDownloads[download.ID]
	dm.mu.RUnlock()
	if !exists {
		dmLog("Worker %d: download %s was cancelled before processing", workerID, download.ID)
		return
	}
	select {
	case <-job.ctx.Done():
		return
	default:
	}

	// Initialize progress tracker for stall detection
	dm.mu.Lock()
	dm.downloadProgress[download.ID] = downloadTracker{
		lastProgress:   0,
		lastUpdateTime: time.Now(),
		phase:          spotify.DownloadPhaseSession,
		title:          download.Title,
	}
	dm.mu.Unlock()

	// Mark as started
	claimed, err := dm.db.MarkDownloadStarted(download.ID)
	if err != nil {
		dmLog("Worker %d: error marking download as started: %v", workerID, err)
		return
	}
	select {
	case <-job.ctx.Done():
		return
	default:
	}
	if !claimed {
		dmLogDebug("Worker %d: download %s was no longer queued", workerID, download.ID)
		return
	}

	// Send progress update
	dm.progressChan <- DownloadProgress{
		DownloadID: download.ID,
		Status:     "downloading",
		Progress:   0,
	}

	// Apply rate limiting to avoid Spotify throttling
	if err := dm.applyRateLimit(job.ctx); err != nil {
		return
	}

	// Process the download
	dmLog("Worker %d: starting download: %s - %s (SpotifyID: %s)", workerID, download.Title, download.Type, download.SpotifyID)

	// Ensure session is initialized with current access token
	dm.recordDownloadActivity(download.ID, spotify.DownloadPhaseSession)
	if err := dm.ensureSessionWithRetry(job.ctx); err != nil {
		dmLog("Worker %d: failed to initialize Spotify session: %v", workerID, err)
		if job.ctx.Err() != nil {
			return
		}
		if dm.IsAuthRequired() {
			_, _ = dm.db.RequeueDownloading(download.ID)
			return
		}
		changed, _ := dm.db.MarkDownloadFailed(download.ID, fmt.Sprintf("Session error: %v", err))
		if changed {
			dm.progressChan <- DownloadProgress{
				DownloadID: download.ID,
				Status:     "failed",
				Progress:   0,
				Error:      err.Error(),
			}
		}
		return
	}
	select {
	case <-job.ctx.Done():
		return
	default:
	}
	dm.recordDownloadActivity(download.ID, spotify.DownloadPhasePreparing)

	ctx := job.ctx

	// Download with retry logic for transient errors
	const maxRetries = 3
	var lastErr error
	attempts := 0
	audioKeySessionResetAttempted := false
	startedBeforeSerialFallback := !dm.serialDownloads.Load()
retryLoop:
	for attempt := 1; attempt <= maxRetries; attempt++ {
		if attempt > 1 && startedBeforeSerialFallback && dm.serialDownloads.Load() &&
			dm.requeueDownload(ctx, download.ID) {
			return
		}
		attempts = attempt
		dm.recordDownloadActivity(download.ID, spotify.DownloadPhasePreparing)
		sessionGeneration := dm.sessionManager.Generation()
		lastErr = dm.downloadTrack(ctx, download)
		if lastErr == nil {
			// Success - exit retry loop
			break
		}

		transferTimedOut := errors.Is(lastErr, spotify.ErrDownloadAudioTimeout)
		if transferTimedOut && startedBeforeSerialFallback &&
			dm.requeueAfterParallelTimeout(ctx, download.ID, sessionGeneration) {
			return
		}

		isRetriable := isRetriableDownloadError(lastErr)

		if !isRetriable || attempt == maxRetries {
			// Non-retriable error or final attempt - give up
			break
		}

		dmLog("Worker %d: download failed for '%s' (attempt %d/%d): %v - retrying...",
			workerID, download.Title, attempt, maxRetries, lastErr)
		dm.reportDownloadRetry(download.ID, attempt+1, maxRetries)

		audioKeyRejected := spotify.IsAudioKeyRejected(lastErr)
		resetForAudioKey := audioKeyRejected && !audioKeySessionResetAttempted
		resetForRepeatedFailure := !audioKeyRejected && attempt >= 2
		if resetForAudioKey || transferTimedOut || resetForRepeatedFailure {
			if resetForAudioKey {
				audioKeySessionResetAttempted = true
			}
			dm.recordDownloadActivity(download.ID, spotify.DownloadPhaseSession)
			if dm.sessionManager.ResetSessionIfGeneration(sessionGeneration) {
				dmLog("Worker %d: refreshed Spotify session after %v", workerID, lastErr)
			} else {
				dmLog("Worker %d: Spotify session was already refreshed by another worker", workerID)
			}
			if err := dm.ensureSessionWithRetry(ctx); err != nil {
				dmLog("Worker %d: failed to re-initialize session: %v", workerID, err)
			}
		}

		// Audio-key rejections receive a longer cooldown to avoid immediately
		// repeating a Spotify-side rejection. Other transient failures retain
		// the normal exponential backoff.
		backoff := time.Duration(1<<uint(attempt)) * time.Second
		if audioKeyRejected {
			backoff = time.Duration(attempt) * 5 * time.Second
		}
		dmLog("Worker %d: waiting %v before retry", workerID, backoff)
		dm.recordDownloadActivity(download.ID, spotify.DownloadPhaseRetryWait)
		select {
		case <-ctx.Done():
			lastErr = ctx.Err()
			break retryLoop
		case <-time.After(backoff):
			// Continue to next attempt
			dm.recordDownloadActivity(download.ID, spotify.DownloadPhasePreparing)
		}
	}

	if lastErr == nil {
		// A successful transfer proves the session is healthy again; restore
		// configured parallel download concurrency after a serial fallback.
		dm.serialDownloads.Store(false)
	}
	if lastErr != nil {
		if ctx.Err() != nil {
			return
		}
		dmLog("Worker %d: download failed for '%s' after %d attempts: %v", workerID, download.Title, attempts, lastErr)
		changed, _ := dm.db.MarkDownloadFailed(download.ID, lastErr.Error())
		if changed {
			dm.progressChan <- DownloadProgress{
				DownloadID: download.ID,
				Status:     "failed",
				Progress:   0,
				Error:      lastErr.Error(),
			}
		}
	}
}

// The download workers share one Spotify connection. When transfers stall
// together, retrying in the same parallel arrangement can stall the replacement
// connection too. Let healthy transfers drain and put stalled workers back in
// the queue so the dispatcher can retry them one at a time.
func (dm *DownloadManager) requeueAfterParallelTimeout(ctx context.Context, id string, generation uint64) bool {
	if ctx.Err() != nil {
		return false
	}
	if !dm.serialDownloads.Load() && atomic.LoadInt32(&dm.activeCount) <= 1 {
		return false
	}
	if dm.serialDownloads.CompareAndSwap(false, true) {
		dmLog("Spotify downloads stalled on a shared session. Retrying one download at a time.")
	}
	dm.recordDownloadActivity(id, spotify.DownloadPhaseSession)
	dm.sessionManager.ResetSessionIfGeneration(generation)
	return dm.requeueDownload(ctx, id)
}

func (dm *DownloadManager) requeueDownload(ctx context.Context, id string) bool {
	if ctx.Err() != nil {
		return true
	}
	requeued, err := dm.db.RequeueDownloading(id)
	if err != nil {
		dmLog("Failed to requeue download %s after transfer timeout: %v", id, err)
		return false
	}
	if requeued {
		dm.progressChan <- DownloadProgress{DownloadID: id, Status: "queued", Progress: 0}
	}
	return true
}

// Keep ownership/status unchanged while making a new transfer attempt explicit.
func (dm *DownloadManager) reportDownloadRetry(id string, attempt, maximum int) {
	dm.db.UpdateDownloadProgress(id, 0)
	dm.progressChan <- DownloadProgress{
		DownloadID: id,
		Status:     "downloading",
		Progress:   0,
		Error:      fmt.Sprintf("Retrying download (attempt %d/%d) after a transfer or validation failure", attempt, maximum),
	}
}

func downloadTransferProgress(bytesRead, totalBytes int64) int {
	if totalBytes <= 0 {
		totalBytes = 7 * 1024 * 1024 // Legacy unknown-length readers only.
	}
	return max(0, min(99, int(float64(bytesRead)/float64(totalBytes)*100)))
}

func shouldReportDownloadProgress(progress, last int) bool {
	return progress >= last+5 || (progress == 99 && last < 99)
}

func isRetriableDownloadError(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	if errors.Is(err, spotify.ErrDownloadAudioTimeout) || spotify.IsAudioKeyRejected(err) || spotify.IsOggIntegrityError(err) {
		return true
	}
	message := strings.ToLower(err.Error())
	for _, marker := range []string{
		"session", "unexpected eof", "timeout",
		"timed out", "connection reset", "connection refused", "broken pipe",
		"temporarily unavailable", "temporary failure", "network is unreachable",
		"no such host", "server closed", "stream error",
	} {
		if strings.Contains(message, marker) {
			return true
		}
	}
	return false
}

// downloadTrack downloads a track using librespot-go and reports progress.
// This method wraps the Downloader.DownloadTrack call with progress tracking
// and database updates.
//
// Progress Tracking:
//   - Uses the asset's declared size, with a legacy unknown-length fallback
//   - Progress updates sent every 5% to reduce database writes
//   - Always emits 99%, reserving 100% for validated completion
//   - Updates stall detection tracker on each progress update
//
// Parameters:
//   - download: Database record for the download being processed
//
// Returns:
//   - error if download fails, nil if successful
func (dm *DownloadManager) downloadTrack(ctx context.Context, download *db.SpotifyDownload) error {
	// Progress callback to update database and send SSE updates
	// Captures lastProgress to implement throttling (updates every 5%)
	var lastProgress int
	progressCallback := func(bytesRead int64, totalBytes int64) {
		progress := downloadTransferProgress(bytesRead, totalBytes)

		// Update stall detection tracker on ANY bytes read, even if the UI
		// percentage has not crossed its throttling threshold.
		dm.mu.Lock()
		if tracker, exists := dm.downloadProgress[download.ID]; exists {
			tracker.lastProgress = progress
			tracker.lastUpdateTime = time.Now()
			tracker.phase = spotify.DownloadPhaseStreaming
			dm.downloadProgress[download.ID] = tracker
		}
		dm.mu.Unlock()

		// Only update UI if progress changed by at least 5%
		if shouldReportDownloadProgress(progress, lastProgress) {
			lastProgress = progress
			dm.db.UpdateDownloadProgress(download.ID, progress)
			dm.progressChan <- DownloadProgress{
				DownloadID: download.ID,
				Status:     "downloading",
				Progress:   progress,
			}
		}
	}

	// Parse metadata from database record if present
	var metadata *spotify.DownloadMetadata
	if download.Metadata != "" {
		var m spotify.DownloadMetadata
		if err := json.Unmarshal([]byte(download.Metadata), &m); err != nil {
			dmLog("Warning: failed to parse metadata for download %s: %v", download.ID, err)
		} else {
			metadata = &m
			dmLog("Parsed metadata for download: TrackNumber=%d, AlbumArtist=%s, PlaylistName=%s",
				m.TrackNumber, m.AlbumArtist, m.PlaylistName)
		}
	}

	if dm.spotifyReleaseDate != nil && (metadata == nil || metadata.ReleaseDate == "") {
		if date := dm.spotifyReleaseDate(ctx, download.SpotifyID); date != "" {
			if metadata == nil {
				metadata = &spotify.DownloadMetadata{}
			}
			metadata.ReleaseDate = date
		}
	}
	if dm.spotifyFeatures != nil {
		if observation := dm.spotifyFeatures(ctx, download.SpotifyID); observation != nil {
			if metadata == nil {
				metadata = &spotify.DownloadMetadata{}
			}
			metadata.BPM = observation.BPM
			metadata.InitialKey = observation.InitialKey()
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	// Download the track
	dm.mu.RLock()
	downloader := dm.downloader
	dm.mu.RUnlock()
	filePath, err := downloader.DownloadTrack(
		ctx,
		download.SpotifyID,
		download.Artist,
		download.Title,
		download.Album,
		metadata,
		progressCallback,
		func(phase spotify.DownloadPhase) {
			dm.recordDownloadActivity(download.ID, phase)
		},
	)
	if err != nil {
		return fmt.Errorf("failed to download track: %w", err)
	}

	shouldConvert, err := dm.shouldConvertDownloadedOgg(filePath)
	if err != nil {
		return err
	}
	if shouldConvert {
		return dm.startOggConversion(ctx, download, metadata, filePath)
	}
	return dm.completeDownload(ctx, download, filePath)
}

func (dm *DownloadManager) completeDownload(ctx context.Context, download *db.SpotifyDownload, filePath string) error {
	var changed bool
	commit := func() error {
		var err error
		changed, err = dm.db.MarkDownloadCompletedWithEvidence(ctx, download.ID, filePath)
		return err
	}
	var err error
	if runtime, ok := dm.tokenSource.(*spotifyAuthRuntime); ok {
		err = runtime.withAccount(ctx, commit)
	} else {
		err = commit()
	}
	if err != nil {
		dmLog("Error marking download as completed: %v", err)
		return err
	}
	if !changed {
		return fmt.Errorf("download state changed before completion")
	}
	dm.progressChan <- DownloadProgress{
		DownloadID: download.ID,
		Status:     "completed",
		Progress:   100,
	}

	dmLog("Download completed: %s -> %s", download.Title, filePath)

	// Notify scanner of completed download for auto-rescan feature
	if dm.scanner != nil {
		dm.scanner.NotifyDownloadComplete()
	}

	return nil
}

func (dm *DownloadManager) shouldConvertDownloadedOgg(filePath string) (bool, error) {
	if !strings.EqualFold(filepath.Ext(filePath), ".ogg") {
		return false, nil
	}

	setting, err := dm.db.GetSetting("spotify_auto_convert_ogg_to_mp3")
	if err != nil {
		return false, fmt.Errorf("read automatic Ogg conversion setting: %w", err)
	}
	return strings.EqualFold(strings.TrimSpace(setting), "true"), nil
}

func (dm *DownloadManager) convertDownloadedOggIfEnabled(ctx context.Context, download *db.SpotifyDownload, metadata *spotify.DownloadMetadata, filePath string) (string, error) {
	shouldConvert, err := dm.shouldConvertDownloadedOgg(filePath)
	if err != nil {
		return "", err
	}
	if !shouldConvert {
		return filePath, nil
	}
	return dm.convertDownloadedOgg(ctx, download, metadata, filePath)
}

func (dm *DownloadManager) convertDownloadedOgg(ctx context.Context, download *db.SpotifyDownload, metadata *spotify.DownloadMetadata, filePath string) (string, error) {
	tags := audio.MP3Metadata{
		Title:  download.Title,
		Artist: download.Artist,
		Album:  download.Album,
	}
	if metadata != nil {
		tags.AlbumArtist = metadata.AlbumArtist
		tags.TrackNumber = metadata.TrackNumber
		tags.DiscNumber = metadata.DiscNumber
		tags.Date = metadata.ReleaseDate
		tags.Genre = metadata.Genre
		tags.BPM = metadata.BPM
		tags.InitialKey = metadata.InitialKey
		if metadata.PlaylistName != "" {
			tags.Album = metadata.PlaylistName
			tags.AlbumArtist = metadata.PlaylistName
			tags.TrackNumber = metadata.PlaylistOrder
			tags.DiscNumber = 1
		}
	}

	dmLog("Converting downloaded Ogg to MP3: %s", filePath)
	convertedPath, err := dm.oggToMP3Converter(ctx, filePath, tags, func() {
		dm.recordDownloadActivity(download.ID, spotify.DownloadPhaseFinalizing)
	})
	if err != nil {
		return "", fmt.Errorf("convert downloaded Ogg to MP3: %w", err)
	}
	return convertedPath, nil
}

// startOggConversion transfers ownership from a download worker to an
// independent post-processing goroutine. Once this method returns, the worker's
// deferred cleanup releases its download slot, allowing the dispatcher to start
// the next queued transfer while conversion continues.
func (dm *DownloadManager) startOggConversion(ctx context.Context, download *db.SpotifyDownload, metadata *spotify.DownloadMetadata, filePath string) error {
	changed, err := dm.db.MarkDownloadConverting(download.ID, filePath)
	if err != nil {
		return fmt.Errorf("mark download as converting: %w", err)
	}
	if !changed {
		return fmt.Errorf("download state changed before conversion")
	}

	conversionCtx, cancel := dm.conversionContext(ctx)
	if conversionCtx.Err() != nil {
		cancel()
		_, _ = dm.db.RequeueConverting(download.ID)
		return conversionCtx.Err()
	}
	dm.mu.Lock()
	dm.activeConversions[download.ID] = cancel
	dm.mu.Unlock()
	dm.conversionWg.Add(1)
	dm.progressChan <- DownloadProgress{
		DownloadID: download.ID,
		Status:     "converting",
		Progress:   100,
	}

	go dm.runOggConversion(conversionCtx, download, metadata, filePath)
	return nil
}

func (dm *DownloadManager) conversionContext(job context.Context) (context.Context, context.CancelFunc) {
	if runtime, ok := dm.tokenSource.(*spotifyAuthRuntime); ok {
		// Preserve the original account, but detach from the finishing worker.
		parent := dm.ctx
		if lifetime, ok := job.Value(spotifyAccountContextKey{}).(context.Context); ok {
			parent = context.WithValue(parent, spotifyAccountContextKey{}, lifetime)
		}
		return runtime.requestContext(parent)
	}
	return context.WithCancel(dm.ctx)
}

func (dm *DownloadManager) runOggConversion(ctx context.Context, download *db.SpotifyDownload, metadata *spotify.DownloadMetadata, filePath string) {
	defer dm.conversionWg.Done()
	defer func() {
		if recovered := recover(); recovered != nil {
			message := fmt.Sprintf("Internal conversion error: %v", recovered)
			dmLog("PANIC converting %s: %v", download.ID, recovered)
			if changed, _ := dm.db.MarkDownloadFailed(download.ID, message); changed {
				dm.progressChan <- DownloadProgress{DownloadID: download.ID, Status: "failed", Progress: 100, Error: message}
			}
		}

		dm.mu.Lock()
		restart := dm.restartRequests[download.ID]
		delete(dm.restartRequests, download.ID)
		if cancel := dm.activeConversions[download.ID]; cancel != nil {
			cancel()
		}
		delete(dm.activeConversions, download.ID)
		dm.mu.Unlock()
		if errors.Is(context.Cause(ctx), errSpotifyAccountChanged) {
			_, _ = dm.db.RequeueConverting(download.ID)
		} else if !restart && ctx.Err() != nil {
			// Do not leave the row stuck in "converting" when conversion is
			// interrupted by shutdown or slot cancellation.
			if changed, _ := dm.db.MarkDownloadFailed(download.ID, "Conversion interrupted"); changed {
				dm.sendProgressNonBlocking(DownloadProgress{DownloadID: download.ID, Status: "failed", Progress: 100, Error: "Conversion interrupted"})
			}
		}
		if restart {
			if err := dm.resetForceRestartIfNotCompleted(download.ID, "conversion"); err == nil {
				dm.sendProgressNonBlocking(DownloadProgress{DownloadID: download.ID, Status: "queued", Progress: 0})
			}
		}
	}()
	if err := dm.acquireConversionWorker(ctx); err != nil {
		return
	}
	defer dm.releaseConversionWorker()

	convertedPath, err := dm.convertDownloadedOgg(ctx, download, metadata, filePath)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		message := err.Error()
		dmLog("Conversion failed for '%s': %v", download.Title, err)
		if changed, markErr := dm.db.MarkDownloadFailed(download.ID, message); markErr != nil {
			dmLog("Failed to mark conversion %s as failed: %v", download.ID, markErr)
		} else if changed {
			dm.progressChan <- DownloadProgress{DownloadID: download.ID, Status: "failed", Progress: 100, Error: message}
		}
		return
	}

	if err := dm.completeDownload(ctx, download, convertedPath); err != nil {
		dmLog("Failed to complete converted download %s: %v", download.ID, err)
	}
}

func (dm *DownloadManager) acquireConversionWorker(ctx context.Context) error {
	for {
		dm.conversionLimitMu.Lock()
		if dm.conversionsRunning < dm.conversionLimit {
			dm.conversionsRunning++
			dm.conversionLimitMu.Unlock()
			return nil
		}
		changed := dm.conversionChanged
		dm.conversionLimitMu.Unlock()

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-changed:
		}
	}
}

func (dm *DownloadManager) releaseConversionWorker() {
	dm.conversionLimitMu.Lock()
	if dm.conversionsRunning > 0 {
		dm.conversionsRunning--
	}
	close(dm.conversionChanged)
	dm.conversionChanged = make(chan struct{})
	dm.conversionLimitMu.Unlock()
}

// GetActiveDownloadCount returns the number of currently active downloads
func (dm *DownloadManager) GetActiveDownloadCount() int {
	return int(atomic.LoadInt32(&dm.activeCount))
}

// GetActiveDownloads returns the IDs of currently active downloads
func (dm *DownloadManager) GetActiveDownloads() []string {
	dm.mu.RLock()
	defer dm.mu.RUnlock()

	ids := make([]string, 0, len(dm.activeDownloads))
	for id := range dm.activeDownloads {
		ids = append(ids, id)
	}
	return ids
}

// applyRateLimit ensures minimum delay between downloads to avoid Spotify throttling.
// This helps prevent "invalid key size 0" errors that occur when requests are made too rapidly.
func (dm *DownloadManager) applyRateLimit(ctx context.Context) error {
	const minDelay = 1000 * time.Millisecond // 1 second between downloads

	dm.rateLimitMu.Lock()
	defer dm.rateLimitMu.Unlock()

	if !dm.lastDownloadTime.IsZero() {
		elapsed := time.Since(dm.lastDownloadTime)
		if elapsed < minDelay {
			sleepTime := minDelay - elapsed
			dmLog("Rate limiting: waiting %v before next download", sleepTime)
			timer := time.NewTimer(sleepTime)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
			}
		}
	}

	dm.lastDownloadTime = time.Now()
	return nil
}
