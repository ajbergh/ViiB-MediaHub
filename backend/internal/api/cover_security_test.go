package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestServeCoverRejectsEncodedPathTraversal(t *testing.T) {
	root := t.TempDir()
	coverDir := filepath.Join(root, "covers")
	if err := os.MkdirAll(coverDir, 0o755); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(root, "secret.jpg")
	if err := os.WriteFile(secret, []byte("secret-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}

	api := &API{coverDir: coverDir, dataDir: root}
	request := httptest.NewRequest(http.MethodGet, "/api/cover/%252e%252e%252fsecret", nil)
	recorder := httptest.NewRecorder()
	api.serveCover(recorder, request)

	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNotFound)
	}
	if recorder.Body.String() == "secret-bytes" {
		t.Fatal("cover handler served a file outside the cover directory")
	}

	// A normal cover file in the cover directory still resolves.
	if err := os.WriteFile(filepath.Join(coverDir, "song-1.jpg"), []byte("cover-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	request = httptest.NewRequest(http.MethodGet, "/api/cover/song-1", nil)
	recorder = httptest.NewRecorder()
	api.serveCover(recorder, request)
	if recorder.Code != http.StatusOK || recorder.Body.String() != "cover-bytes" {
		t.Fatalf("valid cover request: status=%d body=%q", recorder.Code, recorder.Body.String())
	}
}

func TestServeCoverRejectsPercentEncodedBackslashTraversal(t *testing.T) {
	root := t.TempDir()
	coverDir := filepath.Join(root, "covers")
	if err := os.MkdirAll(coverDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "escape.jpg"), []byte("escape-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}

	api := &API{coverDir: coverDir, dataDir: root}
	for _, target := range []string{
		"/api/cover/..%252fescape",
		"/api/cover/%252e%252e%255cescape",
	} {
		request := httptest.NewRequest(http.MethodGet, target, nil)
		recorder := httptest.NewRecorder()
		api.serveCover(recorder, request)
		if recorder.Code == http.StatusOK && recorder.Body.String() == "escape-bytes" {
			t.Fatalf("%s served a file outside the cover directory", target)
		}
	}
}

func TestServeCoverRejectsSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	coverDir := filepath.Join(root, "covers")
	if err := os.MkdirAll(coverDir, 0o755); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(root, "secret.jpg")
	if err := os.WriteFile(secret, []byte("symlink-secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(coverDir, "link.jpg")
	if err := os.Symlink(secret, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	api := &API{coverDir: coverDir, dataDir: root}
	request := httptest.NewRequest(http.MethodGet, "/api/cover/link", nil)
	recorder := httptest.NewRecorder()
	api.serveCover(recorder, request)
	if recorder.Code == http.StatusOK && recorder.Body.String() == "symlink-secret" {
		t.Fatal("cover handler followed a symlink outside the cover directory")
	}
}
