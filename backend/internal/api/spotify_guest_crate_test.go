package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func TestSpotifyGuestCratePlaylist(t *testing.T) {
	const id = "37i9dQZF1DXcBWIGoYBM5M"
	const trackID = "11dFghVXANMlKmJXsNCbNl"
	const artist = `{"items":[{"uri":"spotify:artist:6sFIWsNpZYqfjUpaCgueju","profile":{"name":"Artist"}}]}`
	const album = `{"__typename":"Album","uri":"spotify:album:0tGPJ0bkWOUmH7MEOR77qc","name":"Album","type":"ALBUM","artists":` + artist + `}`
	const track = `{"itemV2":{"data":{"__typename":"Track","uri":"spotify:track:` + trackID + `","name":"Track","duration":{"totalMilliseconds":180000},"artists":` + artist + `,"albumOfTrack":` + album + `}}}`
	const missing = `{"itemV2":{"data":{"__typename":"NotFound"}}}`
	for _, tc := range []struct {
		name    string
		status  int
		offsets []int
	}{
		{"ordered", http.StatusOK, []int{0, 2}},
		{"playlist changed", http.StatusConflict, []int{0, 2}},
		{"private playlist", http.StatusNotFound, []int{0}},
		{"large playlist", http.StatusOK, []int{0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900, 950}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var offsets []int
			client := &http.Client{Transport: sessionTransport(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Cookie") != "" {
					t.Fatal("unexpected account cookie")
				}
				var body string
				switch r.URL.Path {
				case "/api/server-time":
					body = fmt.Sprintf(`{"serverTime":%d}`, time.Now().Unix())
				case "/api/token":
					body = fmt.Sprintf(`{"isAnonymous":true,"accessToken":"guest-fixture","clientId":"fixture","accessTokenExpirationTimestampMs":%d}`, time.Now().Add(time.Hour).UnixMilli())
				case "/v1/clienttoken":
					body = `{"granted_token":{"token":"fixture","expires_after_seconds":600}}`
				case "/pathfinder/v2/query":
					if r.Header.Get("Authorization") != "Bearer guest-fixture" {
						t.Fatal("unexpected catalog token")
					}
					var request struct {
						OperationName string
						Variables     struct {
							Offset, Limit int
							URI           string
						}
					}
					if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
						t.Fatal(err)
					}
					if request.OperationName != "fetchPlaylist" || request.Variables.URI != "spotify:playlist:"+id || request.Variables.Limit != 50 {
						t.Fatalf("invalid playlist query: %+v", request)
					}
					offset := request.Variables.Offset
					offsets = append(offsets, offset)
					revision := "one"
					items := track + "," + missing
					total := 4
					if tc.name == "large playlist" {
						total = 1050
						items = strings.TrimSuffix(strings.Repeat(track+",", 50), ",")
					} else if offset == 2 {
						items = track + "," + track
						if tc.name == "playlist changed" {
							revision = "two"
						}
					} else if offset != 0 {
						t.Fatalf("unexpected offset %d", offset)
					}
					body = fmt.Sprintf(`{"data":{"playlistV2":{"__typename":"Playlist","uri":"spotify:playlist:%s","name":"Fixture playlist","public":%t,"revisionId":"%s","content":{"totalCount":%d,"items":[%s]}}}}`, id, tc.name != "private playlist", revision, total, items)
				default:
					t.Fatalf("unexpected upstream path: %s", r.URL.Path)
				}
				return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			guest := newGuestSpotifyCatalog(client)
			t.Cleanup(guest.catalog.Close)
			router := chi.NewRouter()
			guest.register(router, nil)
			invalid := httptest.NewRecorder()
			router.ServeHTTP(invalid, httptest.NewRequest(http.MethodGet, "/spotify/guest/playlist/bad/crate", nil))
			if invalid.Code != http.StatusBadRequest {
				t.Fatalf("invalid ID status %d", invalid.Code)
			}
			response := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/spotify/guest/playlist/"+id+"/crate", nil)
			req.Header.Set("Cookie", "sp_dc=private")
			router.ServeHTTP(response, req)
			if response.Code != tc.status || !reflect.DeepEqual(offsets, tc.offsets) {
				t.Fatalf("status=%d offsets=%v body=%s", response.Code, offsets, response.Body)
			}
			if tc.status != http.StatusOK {
				return
			}
			var detail guestSpotifyMetadata
			if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
				t.Fatal(err)
			}
			if tc.name == "large playlist" {
				if detail.Collection == nil || detail.Collection.Total != 1050 || len(detail.Collection.Tracks) != guestCrateTrackLimit {
					t.Fatal("large playlist did not expose the bounded prefix and full count")
				}
				return
			}
			if detail.Collection == nil || detail.Collection.Total != 4 {
				t.Fatal("missing playlist collection")
			}
			tracks := detail.Collection.Tracks
			if len(tracks) != 4 || tracks[0] == nil || tracks[0].ID != trackID || tracks[1] != nil || tracks[2] == nil || tracks[2].ID != trackID || tracks[3] == nil || tracks[3].ID != trackID {
				t.Fatalf("crate reordered or dropped occurrences: %s", response.Body)
			}
		})
	}
}
