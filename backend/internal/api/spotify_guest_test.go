package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestSpotifyGuestMetadata(t *testing.T) {
	const id = "11dFghVXANMlKmJXsNCbNl"
	const publicURL = "https://open.spotify.com/track/" + id
	const artwork = "https://i.scdn.co/image/cover"
	for _, tc := range []struct {
		name, path, body     string
		upstream, wantStatus int
		wantArtwork          string
	}{
		{"metadata", "track/" + id, `{"title":"Guest track","thumbnail_url":"` + artwork + `","html":"<iframe>"}`, 200, 200, artwork},
		{"no artwork", "track/" + id, `{"title":"Guest track","thumbnail_url":null}`, 200, 200, ""},
		{"unapproved artwork", "track/" + id, `{"title":"Guest track","thumbnail_url":"https://example.com/image"}`, 200, 200, ""},
		{"invalid kind", "user/" + id, "", 0, 400, ""},
		{"invalid ID", "track/not-a-spotify-id", "", 0, 400, ""},
		{"unavailable", "track/" + id, "", 403, 404, ""},
		{"throttled", "track/" + id, "", 429, 429, ""},
		{"oversized", "track/" + id, `{"title":"Guest track"}` + strings.Repeat(" ", 64*1024), 200, 502, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			client := &http.Client{Transport: sessionTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.URL.Host != "open.spotify.com" || r.URL.Path != "/oembed" || r.URL.Query().Get("url") != publicURL {
					t.Fatalf("unexpected Spotify request: %s", r.URL)
				}
				if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
					t.Fatal("guest request contained credentials")
				}
				return &http.Response{StatusCode: tc.upstream, Header: http.Header{"Retry-After": {"30"}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			router := chi.NewRouter()
			router.Get("/guest/{kind}/{id}", func(w http.ResponseWriter, r *http.Request) {
				serveSpotifyGuestMetadata(client, w, r)
			})
			request := httptest.NewRequest(http.MethodGet, "/guest/"+tc.path, nil)
			request.Header.Set("Cookie", "session=fixture")
			request.Header.Set("Authorization", "Bearer fixture")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != tc.wantStatus || (calls == 0) != (tc.upstream == 0) {
				t.Fatalf("status %d, upstream calls %d, body %s", response.Code, calls, response.Body)
			}
			if response.Code == http.StatusTooManyRequests && response.Header().Get("Retry-After") != "30" {
				t.Fatal("missing upstream retry delay")
			}
			if response.Code != http.StatusOK {
				return
			}
			var got map[string]string
			if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got["title"] != "Guest track" || got["kind"] != "track" || got["url"] != publicURL || got["artwork"] != tc.wantArtwork || strings.Contains(response.Body.String(), "iframe") {
				t.Fatalf("unexpected guest metadata: %s", response.Body)
			}
		})
	}
}
