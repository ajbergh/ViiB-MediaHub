package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ajbergh/viib-mediahub/internal/db"
	"github.com/ajbergh/viib-mediahub/internal/logger"
	"github.com/ajbergh/viib-mediahub/internal/spotify/auth"
	"github.com/ajbergh/viib-mediahub/internal/spotify/catalog"
	"github.com/go-chi/chi/v5"
)

var spotifyGuestID = regexp.MustCompile(`^[a-zA-Z0-9]{22}$`)

var spotifyGuestClient = &http.Client{
	Timeout: 8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

type guestSpotifyCatalog struct {
	tokens   *auth.WebPlayerProvider
	catalog  *catalog.Client
	embeds   *http.Client
	gate     chan struct{}
	cooldown time.Time // guarded by gate
}

func newGuestSpotifyCatalog(upstream *http.Client) *guestSpotifyCatalog {
	provider, _ := auth.NewAnonymousWebPlayerProvider(auth.PinnedWebPlayerContract(), auth.WebPlayerOptions{Client: upstream})
	return &guestSpotifyCatalog{tokens: provider, catalog: catalog.New(catalog.Options{Client: upstream}), embeds: upstream, gate: make(chan struct{}, 1)}
}

var spotifyGuest = newGuestSpotifyCatalog(spotifyGuestClient)

func (g *guestSpotifyCatalog) register(r chi.Router, database *db.DB) {
	r.Get("/spotify/guest/search", g.search)
	r.Get("/spotify/guest/playlist/{id}/crate", g.cratePlaylist)
	r.Get("/spotify/guest/{kind}/{id}", func(w http.ResponseWriter, r *http.Request) { g.metadata(database, w, r) })
}

func (g *guestSpotifyCatalog) run(ctx context.Context, read func(context.Context, auth.Token) error) error {
	return g.runWithTimeout(ctx, 10*time.Second, read)
}

func (g *guestSpotifyCatalog) runWithTimeout(ctx context.Context, timeout time.Duration, read func(context.Context, auth.Token) error) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	select {
	case g.gate <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-g.gate }()
	if retry := time.Until(g.cooldown); retry > 0 {
		return &auth.WebPlayerHTTPError{Status: http.StatusTooManyRequests, RetryAfter: retry}
	}
	if g.tokens == nil {
		return auth.ErrDisabled
	}
	token, err := g.tokens.Token(ctx)
	if err == nil {
		err = read(ctx, token)
		var upstream *catalog.HTTPError
		if errors.As(err, &upstream) && upstream.Status == http.StatusUnauthorized {
			token, err = g.tokens.Refresh(ctx, token)
			if err == nil {
				err = read(ctx, token)
			}
		}
	}
	if status, retry := guestSpotifyStatus(err); status == http.StatusTooManyRequests {
		g.cooldown = time.Now().Add(guestRetryDelay(retry))
	}
	return err
}

func guestSpotifyStatus(err error) (int, time.Duration) {
	var catalogError *catalog.HTTPError
	var tokenError *auth.WebPlayerHTTPError
	switch {
	case errors.As(err, &catalogError):
		return catalogError.Status, catalogError.RetryAfter
	case errors.As(err, &tokenError):
		return tokenError.Status, tokenError.RetryAfter
	default:
		return 0, 0
	}
}

func guestRetryDelay(retry time.Duration) time.Duration {
	if retry <= 0 {
		return time.Minute
	}
	return retry
}

func (g *guestSpotifyCatalog) search(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" || len(query) > 200 {
		respondError(w, http.StatusBadRequest, "Enter a search term of up to 200 bytes")
		return
	}
	var search catalog.SearchResult
	params := url.Values{"q": {query}, "type": {r.URL.Query().Get("type")}, "limit": {"10"}, "offset": {r.URL.Query().Get("offset")}}
	if params.Get("type") == "" {
		params.Set("type", "track")
	}
	searchQuery, err := catalog.ParseSearchQuery(params)
	if err != nil || searchQuery.Offset > 1000 {
		respondError(w, http.StatusBadRequest, "Invalid guest search parameters")
		return
	}
	err = g.run(r.Context(), func(ctx context.Context, token auth.Token) error {
		var err error
		search, err = g.catalog.Search(ctx, token, searchQuery)
		return err
	})
	if err != nil {
		if status, retry := guestSpotifyStatus(err); status == http.StatusTooManyRequests {
			seconds := (guestRetryDelay(retry) + time.Second - 1) / time.Second
			w.Header().Set("Retry-After", strconv.FormatInt(int64(seconds), 10))
			respondError(w, status, "Spotify is temporarily rate limiting guest search")
			return
		}
		respondError(w, http.StatusBadGateway, "Spotify guest search unavailable")
		return
	}
	result := map[string]any{}
	next := map[string]int{}
	addGuestSearchPage(result, next, "tracks", search.Tracks, guestTrackMetadata)
	addGuestSearchPage(result, next, "albums", search.Albums, guestAlbumMetadata)
	addGuestSearchPage(result, next, "artists", search.Artists, guestArtistMetadata)
	addGuestSearchPage(result, next, "playlists", search.Playlists, guestPlaylistMetadata)
	if len(next) > 0 {
		result["next"] = next
	}
	respondJSON(w, result)
}

func addGuestSearchPage[T any](result map[string]any, next map[string]int, key string, page *catalog.Page[T], project func(*T) guestSpotifyMetadata) {
	if page == nil {
		return
	}
	items := make([]guestSpotifyMetadata, 0, len(page.Items))
	for _, item := range page.Items {
		if item != nil {
			items = append(items, project(item))
		}
	}
	result[key] = items
	if page.Next != nil && page.Offset+page.Limit <= 1000 {
		next[key] = page.Offset + page.Limit
	}
}

func (g *guestSpotifyCatalog) metadata(database *db.DB, w http.ResponseWriter, r *http.Request) {
	kind, id := chi.URLParam(r, "kind"), chi.URLParam(r, "id")
	if (kind == "track" || kind == "album" || kind == "artist" || kind == "playlist") && spotifyGuestID.MatchString(id) {
		w.Header().Set("Cache-Control", "no-store")
		var cached *guestSpotifyMetadata
		var refreshAfter time.Time
		if database != nil && (kind == "album" || kind == "artist") {
			cached, refreshAfter = readGuestSpotifyDetails(r.Context(), database, kind, id)
		}
		if cached != nil && (time.Now().Before(refreshAfter) || r.URL.Query().Get("cache") == "prefer") {
			respondCachedSpotifyDetails(w, cached, refreshAfter)
			return
		}

		var data guestSpotifyMetadata
		var retrievedAt time.Time
		err := g.run(r.Context(), func(ctx context.Context, token auth.Token) error {
			var err error
			retrievedAt = time.Now()
			data, err = g.detail(ctx, token, kind, id)
			return err
		})
		if err != nil && cached != nil {
			respondCachedSpotifyDetails(w, cached, refreshAfter)
			return
		}
		if err == nil || data.ID != "" {
			if database != nil && (kind == "artist" || kind == "album") {
				writeGuestSpotifyDetails(r.Context(), database, data, retrievedAt, err == nil)
			}
			respondJSON(w, data)
			return
		}
	}
	serveSpotifyGuestMetadata(g.embeds, w, r)
}

func readGuestSpotifyDetails(ctx context.Context, database *db.DB, kind, id string) (*guestSpotifyMetadata, time.Time) {
	payload, refreshAfter, err := database.ReadSpotifyGuestDetails(ctx, kind, id)
	if err != nil || len(payload) == 0 {
		return nil, time.Time{}
	}
	var stored guestSpotifyMetadata
	if json.Unmarshal(payload, &stored) != nil || stored.ID != id || stored.Kind != kind || stored.Title == "" {
		return nil, time.Time{}
	}
	return &stored, refreshAfter
}

func writeGuestSpotifyDetails(ctx context.Context, database *db.DB, details guestSpotifyMetadata, retrievedAt time.Time, complete bool) {
	freshFor := 7 * 24 * time.Hour
	if !complete {
		freshFor = time.Hour
	}
	payload, err := json.Marshal(details)
	if err != nil {
		return
	}
	if err := database.WriteSpotifyGuestDetails(ctx, details.Kind, details.ID, payload, retrievedAt, retrievedAt.Add(freshFor), complete); err != nil && ctx.Err() == nil {
		logger.API("Could not save public Spotify details in the local cache: %v", err)
	}
}

func respondCachedSpotifyDetails(w http.ResponseWriter, data *guestSpotifyMetadata, refreshAfter time.Time) {
	if !time.Now().Before(refreshAfter) {
		w.Header().Set("X-ViiB-Spotify-Cache", "stale")
	}
	respondJSON(w, data)
}

func (g *guestSpotifyCatalog) detail(ctx context.Context, token auth.Token, kind, id string) (guestSpotifyMetadata, error) {
	const previewLimit = 20
	switch kind {
	case "track":
		track, err := g.catalog.Track(ctx, token, id)
		if err == nil {
			return guestTrackMetadata(track), nil
		}
		return guestSpotifyMetadata{}, err
	case "artist":
		artist, top, err := g.catalog.ArtistOverview(ctx, token, id, true)
		if artist.ID == "" {
			return guestSpotifyMetadata{}, err
		}
		data := guestArtistMetadata(&artist.ArtistSummary)
		data.Biography, data.MonthlyListeners = artist.Biography, artist.MonthlyListeners
		for _, track := range top.Tracks {
			data.TopTracks = append(data.TopTracks, guestTrackMetadata(track))
		}
		return data, err
	case "album":
		album, err := g.catalog.Album(ctx, token, catalog.AlbumQuery{ID: id, Limit: previewLimit})
		if err != nil {
			return guestSpotifyMetadata{}, err
		}
		data := guestAlbumMetadata(&album.AlbumSummary)
		if album.Label != nil {
			data.Label = *album.Label
		}
		tracks := make([]*guestSpotifyMetadata, len(album.Tracks.Items))
		for index, item := range album.Tracks.Items {
			if item != nil {
				track := guestTrackMetadata(&item.Track)
				track.DiscNumber, track.TrackNumber = item.DiscNumber, item.TrackNumber
				tracks[index] = &track
			}
		}
		data.Collection = &guestSpotifyCollection{Tracks: tracks, Total: album.Tracks.Total}
		return data, nil
	case "playlist":
		playlist, err := g.catalog.Playlist(ctx, token, catalog.PlaylistQuery{ID: id, Limit: previewLimit})
		if err != nil {
			return guestSpotifyMetadata{}, err
		}
		if playlist.Public != nil && !*playlist.Public {
			return guestSpotifyMetadata{}, auth.ErrAuthenticationRequired
		}
		data := guestPlaylistMetadata(&playlist.PlaylistSummary)
		data.Collection = &guestSpotifyCollection{Tracks: guestPlaylistTracks(playlist.Tracks.Items), Total: playlist.Tracks.Total}
		return data, nil
	default:
		return guestSpotifyMetadata{}, catalog.ErrInvalidQuery
	}
}

type guestSpotifyMetadata struct {
	Kind             string                  `json:"kind"`
	ID               string                  `json:"id"`
	URL              string                  `json:"url"`
	Title            string                  `json:"title"`
	Artwork          string                  `json:"artwork,omitempty"`
	Artists          []string                `json:"artists,omitempty"`
	Album            string                  `json:"album,omitempty"`
	DurationMS       int                     `json:"durationMs,omitempty"`
	ReleaseDate      string                  `json:"releaseDate,omitempty"`
	Owner            string                  `json:"owner,omitempty"`
	Biography        string                  `json:"biography,omitempty"`
	MonthlyListeners *int                    `json:"monthlyListeners,omitempty"`
	TopTracks        []guestSpotifyMetadata  `json:"topTracks,omitempty"`
	Label            string                  `json:"label,omitempty"`
	DiscNumber       int                     `json:"discNumber,omitempty"`
	TrackNumber      int                     `json:"trackNumber,omitempty"`
	Explicit         *bool                   `json:"explicit,omitempty"`
	Collection       *guestSpotifyCollection `json:"collection,omitempty"`
}

type guestSpotifyCollection struct {
	Tracks []*guestSpotifyMetadata `json:"tracks"`
	Total  int                     `json:"total"`
}

func guestSpotifyItem(kind, id, name string, images []catalog.Image) guestSpotifyMetadata {
	metadata := guestSpotifyMetadata{Kind: kind, ID: id, URL: "https://open.spotify.com/" + kind + "/" + id, Title: name}
	for _, image := range images {
		if artwork := guestSpotifyArtwork(image.URL); artwork != "" {
			metadata.Artwork = artwork
			break
		}
	}
	return metadata
}

func (m *guestSpotifyMetadata) setArtists(artists []catalog.SimpleArtist) {
	for _, artist := range artists {
		m.Artists = append(m.Artists, artist.Name)
	}
}

func guestTrackMetadata(track *catalog.Track) guestSpotifyMetadata {
	metadata := guestSpotifyItem("track", track.ID, track.Name, track.Album.Images)
	metadata.Album, metadata.DurationMS = track.Album.Name, track.DurationMS
	metadata.Explicit = track.Explicit
	metadata.setArtists(track.Artists)
	if track.Album.ReleaseDate != nil {
		metadata.ReleaseDate = *track.Album.ReleaseDate
	}
	return metadata
}

func guestAlbumMetadata(album *catalog.AlbumSummary) guestSpotifyMetadata {
	metadata := guestSpotifyItem("album", album.ID, album.Name, album.Images)
	metadata.setArtists(album.Artists)
	if album.ReleaseDate != nil {
		metadata.ReleaseDate = *album.ReleaseDate
	}
	return metadata
}

func guestArtistMetadata(artist *catalog.ArtistSummary) guestSpotifyMetadata {
	return guestSpotifyItem("artist", artist.ID, artist.Name, artist.Images)
}

func guestPlaylistMetadata(playlist *catalog.PlaylistSummary) guestSpotifyMetadata {
	metadata := guestSpotifyItem("playlist", playlist.ID, playlist.Name, playlist.Images)
	metadata.Owner = playlist.Owner.DisplayName
	return metadata
}

func serveSpotifyGuestMetadata(client *http.Client, w http.ResponseWriter, r *http.Request) {
	kind, id := chi.URLParam(r, "kind"), chi.URLParam(r, "id")
	switch kind {
	case "track", "album", "artist", "playlist":
	default:
		respondError(w, http.StatusBadRequest, "Unsupported Spotify link type")
		return
	}
	if !spotifyGuestID.MatchString(id) {
		respondError(w, http.StatusBadRequest, "Invalid Spotify ID")
		return
	}

	spotifyURL := "https://open.spotify.com/" + kind + "/" + id
	query := url.Values{"url": {spotifyURL}}
	request, err := http.NewRequestWithContext(r.Context(), http.MethodGet, "https://open.spotify.com/oembed?"+query.Encode(), nil)
	if err != nil {
		respondError(w, http.StatusBadGateway, "Could not build Spotify oEmbed request")
		return
	}
	request.Header.Set("Accept", "application/json")
	response, err := client.Do(request)
	if err != nil {
		respondError(w, http.StatusBadGateway, "Spotify oEmbed request failed")
		return
	}
	defer response.Body.Close()

	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusForbidden, http.StatusNotFound:
		respondError(w, http.StatusNotFound, "Public Spotify metadata is unavailable for this link")
		return
	case http.StatusTooManyRequests:
		if retry := response.Header.Get("Retry-After"); retry != "" {
			w.Header().Set("Retry-After", retry)
		}
		respondError(w, http.StatusTooManyRequests, "Spotify is temporarily rate limiting guest lookups")
		return
	default:
		respondError(w, http.StatusBadGateway, "Unexpected Spotify oEmbed status")
		return
	}

	var metadata struct {
		Title     string `json:"title"`
		Thumbnail string `json:"thumbnail_url"`
	}
	const maxBody = 64 * 1024
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBody+1))
	if err != nil || len(body) > maxBody || json.Unmarshal(body, &metadata) != nil || metadata.Title == "" {
		respondError(w, http.StatusBadGateway, "Invalid Spotify oEmbed response")
		return
	}
	respondJSON(w, guestSpotifyMetadata{Kind: kind, ID: id, URL: spotifyURL, Title: metadata.Title, Artwork: guestSpotifyArtwork(metadata.Thumbnail)})
}

func guestSpotifyArtwork(raw string) string {
	if imageURL, err := url.Parse(raw); err == nil && imageURL.Scheme == "https" && imageURL.User == nil {
		switch imageURL.Host {
		case "i.scdn.co", "mosaic.scdn.co", "image-cdn-ak.spotifycdn.com", "image-cdn-fa.spotifycdn.com":
			return raw
		}
	}
	return ""
}
