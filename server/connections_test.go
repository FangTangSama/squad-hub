package main

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestConnectionPaths(t *testing.T) {
	data := []byte(`{"BackendState":"Running","Peer":{
		"one":{"Active":true,"Online":true,"TailscaleIPs":["100.64.0.1","fd7a:115c:a1e0::1"],"CurAddr":"private","Relay":"sea"},
		"two":{"Active":true,"Online":true,"TailscaleIPs":["100.64.0.2"],"Relay":"sea"},
		"three":{"Active":true,"Online":true,"TailscaleIPs":["100.64.0.3"],"PeerRelay":"private"},
		"four":{"Active":false,"Online":true,"TailscaleIPs":["100.64.0.4"],"Relay":"sea"}
	}}`)
	n := 0
	clock := time.Now()
	h := connectionPaths(func() []byte { n++; return data }, func() time.Time { return clock })
	check := func(user, ip, want string) {
		t.Helper()
		req := httptest.NewRequest("GET", "/api/connections", nil)
		req.Header.Set("X-Forwarded-Host", "test.squad.ts.net")
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-Forwarded-For", ip)
		w := httptest.NewRecorder()
		h(w, req, user)
		if got := w.Body.String(); got != want+"\n" {
			t.Fatalf("unexpected response %s", got)
		}
	}
	check("A", "", "{}")
	check("A", "100.64.0.1, 100.64.0.2", "{}")
	if n != 0 {
		t.Fatal("unexpected lookup for ambiguous address")
	}
	check("A", "100.64.0.1", `{"A":"direct"}`)
	check("B", "100.64.0.2", `{"A":"direct","B":"relay"}`)
	check("B", "100.64.0.3", `{"A":"direct","B":"relay"}`)
	check("A", "100.64.0.4", `{"B":"relay"}`)
	if n != 1 {
		t.Fatal("status must be shared across clients")
	}
	clock = clock.Add(45 * time.Second)
	check("A", "fd7a:115c:a1e0::1", `{"A":"direct"}`)
	clock = clock.Add(10 * time.Second)
	data = []byte("broken status")
	check("B", "100.64.0.2", "{}")
}

func TestConnectionAuth(t *testing.T) {
	x := setupChannels(t)
	x.call(401, "Nobody", "GET", "connections", "")
	x.call(200, "North", "GET", "connections", "")
}
