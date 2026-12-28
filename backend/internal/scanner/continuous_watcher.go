// continuous_watcher.go provides polling fallback monitoring for configured folders.
package scanner

import (
	"fmt"
	"sync"
	"time"

	"github.com/ajbergh/viib-mediahub/internal/logger"
)

// ContinuousWatchStatus describes the current polling watcher and its latest check.
type ContinuousWatchStatus struct {
	Running     bool   `json:"running"`
	IntervalMS  int64  `json:"intervalMs"`
	LastCheckAt int64  `json:"lastCheckAt,omitempty"`
	LastChanges int    `json:"lastChanges"`
	LastError   string `json:"lastError,omitempty"`
	Checks      int64  `json:"checks"`
}

type continuousWatcher struct {
	mu     sync.RWMutex
	status ContinuousWatchStatus
	stop   chan struct{}
	done   chan struct{}
}

var (
	continuousWatchersMu sync.Mutex
	continuousWatchers   = make(map[*Scanner]*continuousWatcher)
)

// StartContinuousWatcher starts one polling watcher per Scanner. It clamps a
// direct caller's interval to the supported 2-second to 1-hour range.
func (s *Scanner) StartContinuousWatcher(interval time.Duration) (ContinuousWatchStatus, error) {
	if interval < 2*time.Second {
		interval = 2 * time.Second
	}
	if interval > time.Hour {
		interval = time.Hour
	}
	continuousWatchersMu.Lock()
	if watcher, ok := continuousWatchers[s]; ok {
		watcher.mu.RLock()
		status := watcher.status
		watcher.mu.RUnlock()
		if status.Running {
			continuousWatchersMu.Unlock()
			return status, nil
		}
		delete(continuousWatchers, s)
	}
	watcher := &continuousWatcher{
		status: ContinuousWatchStatus{Running: true, IntervalMS: interval.Milliseconds()},
		stop:   make(chan struct{}), done: make(chan struct{}),
	}
	continuousWatchers[s] = watcher
	continuousWatchersMu.Unlock()
	go s.runContinuousWatcher(watcher, interval)
	return watcher.status, nil
}

func (s *Scanner) removeContinuousWatcher(watcher *continuousWatcher) {
	continuousWatchersMu.Lock()
	if current, ok := continuousWatchers[s]; ok && current == watcher {
		delete(continuousWatchers, s)
	}
	continuousWatchersMu.Unlock()
}

func (s *Scanner) runContinuousWatcher(watcher *continuousWatcher, interval time.Duration) {
	defer close(watcher.done)
	defer s.removeContinuousWatcher(watcher)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-watcher.stop:
			watcher.mu.Lock()
			watcher.status.Running = false
			watcher.mu.Unlock()
			return
		case <-s.ctx.Done():
			watcher.mu.Lock()
			watcher.status.Running = false
			watcher.mu.Unlock()
			return
		case <-ticker.C:
			if s.IsScanning() {
				continue
			}
			quick, err := s.QuickStartup()
			changes := 0
			lastError := ""
			if err != nil {
				lastError = err.Error()
				logger.Scanner("Continuous watcher check failed: %v", err)
			} else {
				deleted, deleteErr := s.DetectDeletedFiles()
				if deleteErr != nil {
					lastError = deleteErr.Error()
				} else {
					quick.ChangedFiles = append(quick.ChangedFiles, deleted...)
				}
				quick.ChangedFiles = coalesceFileChanges(quick.ChangedFiles)
				changes = len(quick.ChangedFiles)
				if changes > 0 {
					s.QueueChangesForBackground(quick.ChangedFiles)
				}
			}
			watcher.mu.Lock()
			watcher.status.LastCheckAt = time.Now().UnixMilli()
			watcher.status.LastChanges = changes
			watcher.status.LastError = lastError
			watcher.status.Checks++
			watcher.mu.Unlock()
		}
	}
}

// StopContinuousWatcher waits for the watcher goroutine to stop and returns its final status.
func (s *Scanner) StopContinuousWatcher() ContinuousWatchStatus {
	continuousWatchersMu.Lock()
	watcher, ok := continuousWatchers[s]
	if ok {
		delete(continuousWatchers, s)
	}
	continuousWatchersMu.Unlock()
	if !ok {
		return ContinuousWatchStatus{}
	}
	close(watcher.stop)
	<-watcher.done
	watcher.mu.RLock()
	status := watcher.status
	watcher.mu.RUnlock()
	return status
}

// ContinuousWatcherStatus returns an empty status when no watcher is running.
func (s *Scanner) ContinuousWatcherStatus() ContinuousWatchStatus {
	continuousWatchersMu.Lock()
	watcher, ok := continuousWatchers[s]
	continuousWatchersMu.Unlock()
	if !ok {
		return ContinuousWatchStatus{}
	}
	watcher.mu.RLock()
	defer watcher.mu.RUnlock()
	return watcher.status
}

// ParseWatchInterval validates the API interval range without silently clamping it.
func ParseWatchInterval(milliseconds int64) (time.Duration, error) {
	if milliseconds < 2000 || milliseconds > int64(time.Hour/time.Millisecond) {
		return 0, fmt.Errorf("intervalMs must be between 2000 and %d", int64(time.Hour/time.Millisecond))
	}
	return time.Duration(milliseconds) * time.Millisecond, nil
}
