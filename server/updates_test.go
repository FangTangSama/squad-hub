package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"squadhub/internal/release"
	"strings"
	"testing"
	"time"
)

func TestOwnerUpload(t *testing.T) {
	old := serverVersion
	serverVersion = "0.4.0"
	t.Cleanup(func() { serverVersion = old })
	x := setupChannels(t)
	x.release = t.TempDir()
	pack := func(extra string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for name, content := range map[string]string{"version.txt": "0.4.1", "squadhub": "hub", "livekit-server": "lk", installer: "win", extra: "sig"} {
			f, err := z.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			fmt.Fprint(f, content)
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	key := strings.Repeat("a", 64)
	sum := sha256.Sum256([]byte(key))
	bind, _ := json.Marshal(map[string]any{"action": "bind", "target": "North", "confirm": true, "code": "SH1-" + hex.EncodeToString(sum[:])})
	x.call(204, "North", "POST", "roles", string(bind))
	post := func(user, path string, data []byte, broken bool, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "https://mac.test.ts.net/api/admin/updates/"+path, bytes.NewReader(data))
		credential := x.Members[user]
		if user == "Publisher" {
			credential = key
		}
		r.Header.Set("Authorization", "Bearer "+credential)
		if !broken {
			r.Header.Set("X-SHA256", fmt.Sprintf("%x", sha256.Sum256(data)))
		}
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d", user, path, w.Code)
		}
	}
	bundle := pack(installer + ".sig")
	post("West", "0.4.1", bundle, false, 403)
	post("North", "0.4.1", bundle, false, 403)
	post("Publisher", "0.4.0", bundle, false, 409)
	post("Publisher", "0.4.1", bundle, true, 400)
	post("Publisher", "0.4.1", pack("../launcher"), false, 400)
	post("Publisher", "0.4.2", bundle, false, 400)
	post("Publisher", "0.4.1", bundle, false, 202)
	if left := time.Until(deadline(filepath.Join(x.dir, "queued"))); left < 24*time.Hour-time.Minute || left > 24*time.Hour {
		t.Fatal("expected a 24 hour deadline after the upload")
	}
	post("Publisher", "0.4.1", bundle, false, 409)
	post("West", "0.4.1/now", nil, false, 403)
	post("North", "0.4.2/now", nil, false, 409)
	post("North", "0.4.1/now", nil, false, 202)
	pending := filepath.Join(x.dir, "pending")
	if release.Text(pending, "force") != "0.4.1" || release.Text(pending, "trigger") != "owner" {
		t.Fatal("missing override")
	}
	if err := release.Extract(pending, t.TempDir(), "0.4.1"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pending, "release.zip"), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if release.Extract(pending, t.TempDir(), "0.4.1") == nil {
		t.Fatal("staging corruption")
	}
}

func TestWindowsFeed(t *testing.T) {
	x := setupChannels(t)
	if field[string](t, x.call(200, "North", "POST", "join", ""), "minClient") != minClient {
		t.Fatal("minimum client")
	}
	get := func(host, path string, want int) string {
		r := httptest.NewRequest("GET", "https://"+host+"/updates/"+path, nil)
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("status %d want %d", w.Code, want)
		}
		return w.Body.String()
	}
	host := "mac.test.ts.net"
	get(host, "latest.json", 204)
	x.release = t.TempDir()
	get(host, "latest.json", 503)
	for k, v := range map[string]string{installer: "demo", installer + ".sig": "mock-signature\n"} {
		if err := os.WriteFile(filepath.Join(x.release, k), []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	feed := get(host, "latest.json", 200)
	if !strings.Contains(feed, "https://"+host+"/updates/"+serverVersion+"/"+installer) || !strings.Contains(feed, "windows-x86_64") || !strings.Contains(feed, `"signature":"mock-signature"`) {
		t.Fatal("bad manifest")
	}
	if get(host, serverVersion+"/"+installer, 200) != "demo" {
		t.Fatal("artifact")
	}
	get("wrong.invalid", "latest.json", 400)
	get(host, "9.9.9/"+installer, 404)
	get(host, serverVersion+"/squadhub", 404)
}
