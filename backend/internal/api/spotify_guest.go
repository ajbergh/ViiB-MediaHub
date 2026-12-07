package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"github.com/go-chi/chi/v5"
)

var spotifyGuestID = regexp.MustCompile(`^[a-zA-Z0-9]{22}$`)

var spotifyGuestClient = &http.Client{
	Timeout: 8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func spotifyGuestMetadata(w http.ResponseWriter, r *http.Request) {
	serveSpotifyGuestMetadata(spotifyGuestClient, w, r)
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
	artwork := ""
	if imageURL, err := url.Parse(metadata.Thumbnail); err == nil && imageURL.Scheme == "https" && imageURL.User == nil {
		switch imageURL.Host {
		case "i.scdn.co", "mosaic.scdn.co", "image-cdn-ak.spotifycdn.com", "image-cdn-fa.spotifycdn.com":
			artwork = metadata.Thumbnail
		}
	}
	respondJSON(w, struct {
		Kind    string `json:"kind"`
		URL     string `json:"url"`
		Title   string `json:"title"`
		Artwork string `json:"artwork,omitempty"`
	}{Kind: kind, URL: spotifyURL, Title: metadata.Title, Artwork: artwork})
}
