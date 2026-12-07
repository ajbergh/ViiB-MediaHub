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

func (g *guestSpotifyCatalog) register(r chi.Router) {
	r.Get("/spotify/guest/search", g.search)
	r.Get("/spotify/guest/{kind}/{id}", g.metadata)
}

func (g *guestSpotifyCatalog) run(ctx context.Context, read func(context.Context, auth.Token) error) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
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
	err := g.run(r.Context(), func(ctx context.Context, token auth.Token) error {
		var err error
		search, err = g.catalog.Search(ctx, token, catalog.SearchQuery{Term: query, Types: []string{"track"}, Limit: 10})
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
	tracks := make([]guestSpotifyMetadata, 0, len(search.Tracks.Items))
	for _, track := range search.Tracks.Items {
		if track != nil {
			tracks = append(tracks, guestTrackMetadata(track))
		}
	}
	respondJSON(w, struct {
		Tracks []guestSpotifyMetadata `json:"tracks"`
	}{Tracks: tracks})
}

func (g *guestSpotifyCatalog) metadata(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if chi.URLParam(r, "kind") == "track" && spotifyGuestID.MatchString(id) {
		var track *catalog.Track
		err := g.run(r.Context(), func(ctx context.Context, token auth.Token) error {
			var err error
			track, err = g.catalog.Track(ctx, token, id)
			return err
		})
		if err == nil {
			respondJSON(w, guestTrackMetadata(track))
			return
		}
	}
	serveSpotifyGuestMetadata(g.embeds, w, r)
}

type guestSpotifyMetadata struct {
	Kind        string   `json:"kind"`
	ID          string   `json:"id"`
	URL         string   `json:"url"`
	Title       string   `json:"title"`
	Artwork     string   `json:"artwork,omitempty"`
	Artists     []string `json:"artists,omitempty"`
	Album       string   `json:"album,omitempty"`
	DurationMS  int      `json:"durationMs,omitempty"`
	ReleaseDate string   `json:"releaseDate,omitempty"`
}

func guestTrackMetadata(track *catalog.Track) guestSpotifyMetadata {
	metadata := guestSpotifyMetadata{Kind: "track", ID: track.ID, URL: "https://open.spotify.com/track/" + track.ID, Title: track.Name, Album: track.Album.Name, DurationMS: track.DurationMS}
	for _, artist := range track.Artists {
		metadata.Artists = append(metadata.Artists, artist.Name)
	}
	for _, image := range track.Album.Images {
		if artwork := guestSpotifyArtwork(image.URL); artwork != "" {
			metadata.Artwork = artwork
			break
		}
	}
	if track.Album.ReleaseDate != nil {
		metadata.ReleaseDate = *track.Album.ReleaseDate
	}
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
