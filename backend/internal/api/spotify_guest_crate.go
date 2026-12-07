package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/ajbergh/viib-mediahub/internal/spotify/auth"
	"github.com/ajbergh/viib-mediahub/internal/spotify/catalog"
	"github.com/go-chi/chi/v5"
)

const guestCrateTrackLimit = 1000

var errGuestPlaylistChanged = errors.New("Spotify playlist changed while loading")

func (g *guestSpotifyCatalog) cratePlaylist(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !spotifyGuestID.MatchString(id) {
		respondError(w, http.StatusBadRequest, "Invalid Spotify playlist ID")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	result, err := g.readCratePlaylist(ctx, id)
	if err == nil {
		respondJSON(w, result)
		return
	}
	status, retry := guestSpotifyStatus(err)
	switch {
	case status == http.StatusTooManyRequests:
		seconds := (guestRetryDelay(retry) + time.Second - 1) / time.Second
		w.Header().Set("Retry-After", strconv.FormatInt(int64(seconds), 10))
		respondError(w, http.StatusTooManyRequests, "Spotify is temporarily rate limiting public playlist requests")
	case errors.Is(err, errGuestPlaylistChanged):
		respondError(w, http.StatusConflict, "The Spotify playlist changed while loading. Try again.")
	case errors.Is(err, context.DeadlineExceeded):
		respondError(w, http.StatusGatewayTimeout, "Spotify took too long to load this playlist. Try again.")
	case errors.Is(err, auth.ErrAuthenticationRequired), status == http.StatusForbidden, status == http.StatusNotFound:
		respondError(w, http.StatusNotFound, "This playlist is unavailable in Spotify's public catalog")
	default:
		respondError(w, http.StatusBadGateway, "Public Spotify playlist unavailable")
	}
}

func (g *guestSpotifyCatalog) readCratePlaylist(ctx context.Context, id string) (guestSpotifyMetadata, error) {
	const pageSize = 50
	const maxPages = 25
	var result guestSpotifyMetadata
	var revision string
	for page := 0; page < maxPages; page++ {
		offset := 0
		if result.Collection != nil {
			offset = len(result.Collection.Tracks)
		}
		var playlist catalog.Playlist
		// Release the guest request gate between pages so browsing can proceed during a long import.
		err := g.run(ctx, func(pageCtx context.Context, token auth.Token) error {
			var err error
			playlist, err = g.catalog.Playlist(pageCtx, token, catalog.PlaylistQuery{ID: id, Limit: min(pageSize, guestCrateTrackLimit-offset), Offset: offset})
			return err
		})
		if err != nil {
			return guestSpotifyMetadata{}, err
		}
		if playlist.Public != nil && !*playlist.Public {
			return guestSpotifyMetadata{}, auth.ErrAuthenticationRequired
		}
		fetchedRevision := ""
		if playlist.SnapshotID != nil {
			fetchedRevision = *playlist.SnapshotID
		}
		if page == 0 {
			result = guestPlaylistMetadata(&playlist.PlaylistSummary)
			result.Collection = &guestSpotifyCollection{Tracks: []*guestSpotifyMetadata{}, Total: playlist.Tracks.Total}
			revision = fetchedRevision
		} else if revision != fetchedRevision || playlist.Tracks.Total != result.Collection.Total {
			return guestSpotifyMetadata{}, errGuestPlaylistChanged
		}
		result.Collection.Tracks = append(result.Collection.Tracks, guestPlaylistTracks(playlist.Tracks.Items)...)
		if len(result.Collection.Tracks) >= min(result.Collection.Total, guestCrateTrackLimit) {
			return result, nil
		}
	}
	return guestSpotifyMetadata{}, catalog.ErrSchema
}

func guestPlaylistTracks(items []*catalog.PlaylistItem) []*guestSpotifyMetadata {
	tracks := make([]*guestSpotifyMetadata, len(items))
	for index, item := range items {
		if item != nil && item.Track != nil {
			track := guestTrackMetadata(item.Track)
			tracks[index] = &track
		}
	}
	return tracks
}
