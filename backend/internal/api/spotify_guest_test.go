package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ajbergh/viib-mediahub/internal/db"
	"github.com/go-chi/chi/v5"
)

func TestSpotifyGuestDetailsCache(t *testing.T) {
	const artistID = "13ubrt8QOOCPljQ2FL1Kca"
	const albumID = "2noRn2Aes5aoNVsU6iWThc"
	const artistPath = "/spotify/guest/artist/" + artistID
	const albumPath = "/spotify/guest/album/" + albumID
	const staleAlbumPath = "/spotify/guest/album/0tGPJ0bkWOUmH7MEOR77qc"
	const staleAlbumID = "0tGPJ0bkWOUmH7MEOR77qc"
	path := filepath.Join(t.TempDir(), "library.db")
	database, err := db.New(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if database != nil {
			_ = database.Close()
		}
	})

	upstreamCalls := 0
	offline := false
	client := &http.Client{Transport: sessionTransport(func(r *http.Request) (*http.Response, error) {
		upstreamCalls++
		if offline {
			return nil, errors.New("offline fixture")
		}
		var body string
		switch r.URL.Path {
		case "/api/server-time":
			body = fmt.Sprintf(`{"serverTime":%d}`, time.Now().Unix())
		case "/api/token":
			body = fmt.Sprintf(`{"isAnonymous":true,"accessToken":"fixture","clientId":"fixture","accessTokenExpirationTimestampMs":%d}`, time.Now().Add(time.Hour).UnixMilli())
		case "/v1/clienttoken":
			body = `{"granted_token":{"token":"fixture","expires_after_seconds":600}}`
		case "/pathfinder/v2/query":
			var query struct{ Variables struct{ URI string } }
			if err := json.NewDecoder(r.Body).Decode(&query); err != nil {
				t.Fatal(err)
			}
			switch query.Variables.URI {
			case "spotify:artist:" + artistID:
				body = `{"data":{"artistUnion":{"__typename":"Artist","uri":"spotify:artist:` + artistID + `","profile":{"name":"Fixture artist","biography":{"text":"<p>Public bio from Spotify.</p>"}},"stats":{"monthlyListeners":42},"discography":{"topTracks":{"items":[]}}}}}`
			case "spotify:album:" + albumID, "spotify:album:" + staleAlbumID:
				body = `{"data":{"albumUnion":{"__typename":"Album","uri":"` + query.Variables.URI + `","name":"Fixture album","type":"ALBUM","label":"New Records","artists":{"items":[{"uri":"spotify:artist:` + artistID + `","profile":{"name":"Fixture artist"}}]},"tracksV2":{"totalCount":0,"items":[]}}}}`
			default:
				t.Fatalf("unexpected catalog query: %s", query.Variables.URI)
			}
		default:
			t.Fatalf("unexpected upstream request: %s", r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	newRouter := func() chi.Router {
		guest := newGuestSpotifyCatalog(client)
		t.Cleanup(guest.catalog.Close)
		router := chi.NewRouter()
		guest.register(router, database)
		return router
	}
	router := newRouter()
	get := func(path string) (guestSpotifyMetadata, bool) {
		t.Helper()
		res := httptest.NewRecorder()
		router.ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
		var data guestSpotifyMetadata
		if res.Code != http.StatusOK || json.Unmarshal(res.Body.Bytes(), &data) != nil {
			t.Fatalf("GET %s: %d %s", path, res.Code, res.Body)
		}
		return data, res.Header().Get("X-ViiB-Spotify-Cache") == "stale"
	}
	artist, stale := get(artistPath)
	if stale || artist.Biography != "Public bio from Spotify." || artist.MonthlyListeners == nil || *artist.MonthlyListeners != 42 {
		t.Fatalf("invalid artist details: %+v", artist)
	}
	album, stale := get(albumPath)
	if stale || album.Label != "New Records" {
		t.Fatalf("invalid album details: %+v", album)
	}
	if err := database.PurgeSpotifyMetadata(); err != nil {
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	database, err = db.New(path)
	if err != nil {
		t.Fatal(err)
	}
	router = newRouter()
	offline = true
	before := upstreamCalls
	if local, _ := get(artistPath + "?cache=prefer"); local.Biography != artist.Biography {
		t.Fatal("artist bio was lost after reopening SQLite")
	}
	if local, _ := get(albumPath); local.Label != album.Label {
		t.Fatal("album label was lost after reopening SQLite")
	}
	if upstreamCalls != before {
		t.Fatal("fresh cache reads reached Spotify")
	}

	old := time.Now().Add(-8 * 24 * time.Hour)
	stalePayload := []byte(`{"kind":"album","id":"` + staleAlbumID + `","title":"Saved album","label":"Old Records"}`)
	if err := database.WriteSpotifyGuestDetails(context.Background(), "album", staleAlbumID, stalePayload, old, old.Add(time.Hour), true); err != nil {
		t.Fatal(err)
	}
	if local, stale := get(staleAlbumPath + "?cache=prefer"); !stale || local.Label != "Old Records" || upstreamCalls != before {
		t.Fatal("stale local-first read attempted to contact Spotify")
	}
	if local, stale := get(staleAlbumPath); !stale || local.Label != "Old Records" || upstreamCalls == before {
		t.Fatal("failed refresh did not return the existing copy")
	}
	offline = false
	if refreshed, stale := get(staleAlbumPath); stale || refreshed.Label != "New Records" {
		t.Fatal("successful refresh did not replace stale details")
	}
	before = upstreamCalls
	if local, stale := get(staleAlbumPath); stale || local.Label != "New Records" || upstreamCalls != before {
		t.Fatal("refreshed details were not saved")
	}
}

func TestSpotifyGuestCatalogRoutes(t *testing.T) {
	const id = "11dFghVXANMlKmJXsNCbNl"
	const albumID = "0tGPJ0bkWOUmH7MEOR77qc"
	const playlistID = "37i9dQZF1DXcBWIGoYBM5M"
	const artistID = "6sFIWsNpZYqfjUpaCgueju"
	const partialArtistID = "4tZwfgrHOc3mvqYlEYSvVi"
	const artists = `{"items":[{"uri":"spotify:artist:6sFIWsNpZYqfjUpaCgueju","profile":{"name":"Guest artist"}}]}`
	const album = `{"__typename":"Album","uri":"spotify:album:` + albumID + `","name":"Guest album","type":"ALBUM","artists":` + artists + `,"coverArt":{"sources":[{"url":"https://i.scdn.co/image/cover"}]},"date":{"isoString":"2017-05-26T00:00:00Z"},"tracksV2":{"totalCount":0,"items":[]}}`
	const track = `{"__typename":"Track","uri":"spotify:track:` + id + `","name":"Guest track","artists":` + artists + `,"duration":{"totalMilliseconds":183000},"albumOfTrack":` + album + `}`
	const playlist = `{"__typename":"Playlist","uri":"spotify:playlist:` + playlistID + `","name":"Guest playlist","public":true,"content":{"totalCount":30,"items":[{"itemV2":{"data":` + track + `}},{"itemV2":{"data":{"__typename":"NotFound"}}},{"itemV2":{"data":` + track + `}}]}}`
	const artistAbout = `","profile":{"name":"Guest artist","biography":{"text":"<p>Artist &amp; <a href='https://open.spotify.com'>producer</a>.</p><script>hidden()</script><p>Second paragraph.</p>"}},"stats":{"monthlyListeners":1234}`

	for _, scenario := range []string{"success", "authenticated token rejected", "throttled", "empty", "fallback"} {
		t.Run(scenario, func(t *testing.T) {
			calls := map[string]int{}
			client := &http.Client{Transport: sessionTransport(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Cookie") != "" {
					t.Fatal("guest route forwarded a cookie")
				}
				var body string
				status := http.StatusOK
				headers := make(http.Header)
				switch r.URL.Host + r.URL.Path {
				case "open.spotify.com/api/server-time":
					body = fmt.Sprintf(`{"serverTime":%d}`, time.Now().Unix())
				case "open.spotify.com/api/token":
					calls["token"]++
					body = fmt.Sprintf(`{"isAnonymous":%t,"accessToken":"guest-token","clientId":"public-client","accessTokenExpirationTimestampMs":%d}`, scenario != "authenticated token rejected", time.Now().Add(time.Hour).UnixMilli())
				case "clienttoken.spotify.com/v1/clienttoken":
					calls["client token"]++
					body = `{"granted_token":{"token":"client-token","expires_after_seconds":600}}`
				case "api-partner.spotify.com/pathfinder/v2/query":
					if r.Header.Get("Authorization") != "Bearer guest-token" || r.Header.Get("Client-Token") != "client-token" {
						t.Fatal("request did not use isolated guest tokens")
					}
					var payload struct {
						Operation string `json:"operationName"`
						Variables struct {
							URI        string
							SearchTerm string
							Limit      int
						}
					}
					if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
						t.Fatal(err)
					}
					calls[payload.Operation]++
					switch payload.Operation {
					case "searchDesktop":
						if payload.Variables.SearchTerm != "Daft Punk" || payload.Variables.Limit != 10 {
							t.Fatalf("unexpected search: %+v", payload)
						}
						body = `{"data":{"searchV2":{"tracksV2":{"totalCount":2,"items":[{"item":{"data":` + track + `}},{"item":{"data":{"__typename":"NotFound"}}}]},"albumsV2":{"totalCount":30,"items":[{"data":` + album + `}]},"playlists":{"totalCount":1,"items":[{"data":` + playlist + `}]}}}}`
						if scenario == "empty" {
							body = `{"data":{"searchV2":{"tracksV2":{"totalCount":0,"items":[]}}}}`
						}
						if scenario == "throttled" {
							status = http.StatusTooManyRequests
							headers.Set("Retry-After", "30")
						}
					case "getTrack":
						if payload.Variables.URI != "spotify:track:"+id {
							t.Fatal("track identity changed")
						}
						body = `{"data":{"trackUnion":` + track + `}}`
						if scenario == "fallback" {
							status = http.StatusServiceUnavailable
						}
					case "getAlbum":
						if payload.Variables.URI != "spotify:album:"+albumID {
							t.Fatal("album identity changed")
						}
						body = `{"data":{"albumUnion":` + album + `}}`
					case "queryArtistOverview":
						switch payload.Variables.URI {
						case "spotify:artist:" + artistID:
							body = `{"data":{"artistUnion":{"__typename":"Artist","uri":"spotify:artist:` + artistID + artistAbout + `,"discography":{"topTracks":{"items":[{"track":` + track + `}]}}}}}`
						case "spotify:artist:" + partialArtistID:
							body = `{"data":{"artistUnion":{"__typename":"Artist","uri":"spotify:artist:` + partialArtistID + artistAbout + `}}}`
						default:
							t.Fatalf("unexpected artist URI: %s", payload.Variables.URI)
						}
					case "fetchPlaylist":
						if payload.Variables.URI != "spotify:playlist:"+playlistID || payload.Variables.Limit != 20 {
							t.Fatalf("unexpected playlist preview: %+v", payload)
						}
						body = `{"data":{"playlistV2":` + playlist + `}}`
					default:
						t.Fatalf("unexpected operation: %s", payload.Operation)
					}
				case "open.spotify.com/oembed":
					calls["oembed"]++
					body = `{"title":"Embed track","html":"<iframe>"}`
				default:
					t.Fatalf("unexpected upstream: %s%s", r.URL.Host, r.URL.Path)
				}
				if r.URL.Host != "api-partner.spotify.com" && r.Header.Get("Authorization") != "" {
					t.Fatal("authorization escaped the catalog request")
				}
				return &http.Response{StatusCode: status, Header: headers, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			guest := newGuestSpotifyCatalog(client)
			t.Cleanup(guest.catalog.Close)
			router := chi.NewRouter()
			guest.register(router, nil)
			get := func(path string) *httptest.ResponseRecorder {
				res := httptest.NewRecorder()
				req := httptest.NewRequest(http.MethodGet, "/spotify/guest/"+path, nil)
				req.Header.Set("Cookie", "sp_dc=private-fixture")
				req.Header.Set("Authorization", "Bearer account-fixture")
				router.ServeHTTP(res, req)
				return res
			}
			if invalid := get("search?q=+"); invalid.Code != 400 || len(calls) != 0 {
				t.Fatalf("invalid query reached Spotify: %d %v", invalid.Code, calls)
			}
			if invalid := get("search?q=Daft+Punk&type=account"); invalid.Code != 400 || len(calls) != 0 {
				t.Fatalf("invalid category reached Spotify: %d %v", invalid.Code, calls)
			}
			search := get("search?q=+Daft+Punk+")
			switch scenario {
			case "authenticated token rejected":
				if search.Code != 502 || calls["token"] != 1 || calls["client token"] != 0 || calls["searchDesktop"] != 0 {
					t.Fatalf("account identity accepted: %d %v", search.Code, calls)
				}
				return
			case "throttled":
				repeat := get("search?q=Daft+Punk")
				if search.Code != 429 || repeat.Code != 429 || search.Header().Get("Retry-After") != "30" || calls["searchDesktop"] != 1 {
					t.Fatalf("guest cooldown failed: %d, %d, %v", search.Code, repeat.Code, calls)
				}
				return
			case "empty":
				if search.Code != 200 || strings.TrimSpace(search.Body.String()) != `{"tracks":[]}` {
					t.Fatalf("empty search: %d %s", search.Code, search.Body)
				}
				return
			}
			var results struct{ Tracks []guestSpotifyMetadata }
			if search.Code != 200 || json.Unmarshal(search.Body.Bytes(), &results) != nil || len(results.Tracks) != 1 || results.Tracks[0].ID != id {
				t.Fatalf("unexpected search results: %d %s", search.Code, search.Body)
			}
			response := get("track/" + id)
			var detail guestSpotifyMetadata
			if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &detail) != nil || detail.ID != id || calls["token"] != 1 || calls["client token"] != 1 {
				t.Fatalf("unexpected track details: %d %s %v", response.Code, response.Body, calls)
			}
			if scenario == "fallback" {
				if detail.Title != "Embed track" || detail.Album != "" || calls["oembed"] != 1 || strings.Contains(response.Body.String(), "iframe") {
					t.Fatalf("invalid fallback: %s", response.Body)
				}
			} else if detail.Title != "Guest track" || detail.Album != "Guest album" || detail.DurationMS != 183000 || detail.ReleaseDate != "2017-05-26" || len(detail.Artists) != 1 || calls["oembed"] != 0 {
				t.Fatalf("invalid track details: %s", response.Body)
			}
			if scenario == "success" {
				for _, artist := range []struct {
					id        string
					topTracks int
				}{{artistID, 1}, {partialArtistID, 0}} {
					response := get("artist/" + artist.id)
					var about guestSpotifyMetadata
					if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &about) != nil || about.ID != artist.id || len(about.TopTracks) != artist.topTracks || about.MonthlyListeners == nil || *about.MonthlyListeners != 1234 || about.Biography != "Artist & producer. Second paragraph." {
						t.Fatalf("unexpected artist overview: %d %s", response.Code, response.Body)
					}
				}
				page := get("search?q=Daft+Punk&type=album,playlist")
				var collectionHits struct {
					Albums, Playlists []guestSpotifyMetadata
					Next              map[string]int
				}
				if page.Code != 200 || json.Unmarshal(page.Body.Bytes(), &collectionHits) != nil || len(collectionHits.Albums) != 1 || len(collectionHits.Playlists) != 1 || collectionHits.Next["albums"] != 10 {
					t.Fatalf("invalid collection search: %d %s", page.Code, page.Body)
				}
				second := get("search?q=Daft+Punk&type=album&offset=10")
				if second.Code != 200 || strings.Contains(second.Body.String(), `"playlists"`) || !strings.Contains(second.Body.String(), `"next":{"albums":20}`) {
					t.Fatalf("invalid album paging: %d %s", second.Code, second.Body)
				}
				preview := get("playlist/" + playlistID)
				var playlistDetail guestSpotifyMetadata
				if preview.Code != 200 || json.Unmarshal(preview.Body.Bytes(), &playlistDetail) != nil || playlistDetail.Collection == nil {
					t.Fatalf("invalid playlist preview: %d %s", preview.Code, preview.Body)
				}
				items := playlistDetail.Collection.Tracks
				if playlistDetail.Collection.Total != 30 || len(items) != 3 || items[0] == nil || items[0].ID != id || items[1] != nil || items[2] == nil || items[2].ID != id {
					t.Fatalf("playlist preview lost positions: %s", preview.Body)
				}
			}
		})
	}
}

func TestSpotifyGuestCatalogLive(t *testing.T) {
	if os.Getenv("VIIB_TEST_SPOTIFY_GUEST_LIVE") != "1" {
		t.Skip("set VIIB_TEST_SPOTIFY_GUEST_LIVE=1 to check the live Spotify API")
	}
	guest := newGuestSpotifyCatalog(spotifyGuestClient)
	t.Cleanup(guest.catalog.Close)
	router := chi.NewRouter()
	guest.register(router, nil)
	search := httptest.NewRecorder()
	router.ServeHTTP(search, httptest.NewRequest(http.MethodGet, "/spotify/guest/search?q=Daft+Punk", nil))
	var results struct{ Tracks []guestSpotifyMetadata }
	if search.Code != http.StatusOK || json.Unmarshal(search.Body.Bytes(), &results) != nil || len(results.Tracks) == 0 {
		t.Fatalf("live guest search returned %d: %s", search.Code, search.Body)
	}
	hit := results.Tracks[0]
	if !spotifyGuestID.MatchString(hit.ID) || hit.Title == "" || len(hit.Artists) == 0 || hit.DurationMS <= 0 {
		t.Fatalf("live guest search returned incomplete metadata: %+v", hit)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/spotify/guest/track/"+hit.ID, nil))
	var detail guestSpotifyMetadata
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &detail) != nil || detail.ID != hit.ID || len(detail.Artists) == 0 || detail.Album == "" || detail.DurationMS <= 0 || detail.ReleaseDate == "" {
		t.Fatalf("live guest detail returned %d without rich track metadata: %s", response.Code, response.Body)
	}
	for _, tc := range []struct{ path, kind string }{
		{"search?type=track,album,artist,playlist&q=Daft+Punk", ""},
		{"artist/4tZwfgrHOc3mvqYlEYSvVi", "artist"},
		{"artist/13ubrt8QOOCPljQ2FL1Kca", "artist"},
		{"album/2noRn2Aes5aoNVsU6iWThc", "album"},
		{"playlist/37i9dQZF1DXcBWIGoYBM5M", "playlist"},
		{"playlist/37i9dQZF1DXcBWIGoYBM5M/crate", "playlist"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			res := httptest.NewRecorder()
			router.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/spotify/guest/"+tc.path, nil))
			if res.Code != http.StatusOK {
				t.Fatalf("live catalog status %d: %s", res.Code, res.Body)
			}
			if tc.kind == "" {
				var pages map[string]json.RawMessage
				if err := json.Unmarshal(res.Body.Bytes(), &pages); err != nil {
					t.Fatal(err)
				}
				for _, category := range []string{"tracks", "albums", "artists", "playlists"} {
					var items []guestSpotifyMetadata
					if json.Unmarshal(pages[category], &items) != nil || len(items) == 0 || items[0].Title == "" || items[0].ID == "" {
						t.Fatalf("no live %s results", category)
					}
				}
				return
			}
			var preview guestSpotifyMetadata
			if json.Unmarshal(res.Body.Bytes(), &preview) != nil || preview.Kind != tc.kind {
				t.Fatalf("invalid live %s preview", tc.kind)
			}
			if tc.kind == "artist" {
				if preview.Biography == "" || preview.MonthlyListeners == nil || len(preview.TopTracks) == 0 {
					t.Fatalf("missing live artist bio, listeners, or top tracks: bio=%t listeners=%t top tracks=%d", preview.Biography != "", preview.MonthlyListeners != nil, len(preview.TopTracks))
				}
				return
			}
			if preview.Collection == nil || len(preview.Collection.Tracks) == 0 || preview.Collection.Total < len(preview.Collection.Tracks) {
				t.Fatalf("missing live %s preview: %s", tc.kind, res.Body)
			}
			if strings.HasSuffix(tc.path, "/crate") && (len(preview.Collection.Tracks) <= 20 || len(preview.Collection.Tracks) != min(preview.Collection.Total, guestCrateTrackLimit)) {
				t.Fatalf("crate did not read beyond the preview: %+v", preview.Collection)
			}
			if tc.kind == "album" && (preview.Label == "" || preview.Collection.Tracks[0] == nil || preview.Collection.Tracks[0].TrackNumber != 1 || preview.Collection.Tracks[0].DiscNumber != 1) {
				t.Fatal("missing live album label or disc/track numbering")
			}
		})
	}
}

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
