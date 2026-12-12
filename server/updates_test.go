package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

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
