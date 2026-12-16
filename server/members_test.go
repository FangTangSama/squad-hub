package main

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestMemberManagement(t *testing.T) {
	x := setupChannels(t)
	const rotate = `{"action":"rotate","target":"West","confirm":true}`
	const add = `{"action":"add","target":"Nova","confirm":true}`
	const remove = `{"action":"remove","target":"West","confirm":true}`
	x.call(403, "West", "POST", "members", add)
	x.call(400, "North", "POST", "members", strings.Replace(add, "true", "false", 1))
	x.call(409, "North", "POST", "members", strings.Replace(add, "Nova", "west", 1))
	x.call(409, "North", "POST", "members", strings.Replace(remove, "West", "North", 1))
	newKey := field[string](t, x.call(200, "North", "POST", "members", add), "key")
	if newKey != x.Members["Nova"] {
		t.Fatal("new member not registered")
	}
	if strings.Contains(string(x.call(200, "West", "GET", "channels", "")), newKey) {
		t.Fatal("credential leaked")
	}
	oldKey := x.Members["West"]
	until := strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
	media := httptest.NewRequest("GET", "/media/file?by=West&until="+until+"&sig="+x.mediaSignature("file", until, oldKey), nil)
	validMedia := httptest.NewRecorder()
	x.handler.ServeHTTP(validMedia, media)
	if validMedia.Code != 404 {
		t.Fatal("valid signature rejected")
	}

	oldJWT := field[string](t, x.call(200, "West", "POST", "join", ""), "token")
	ready, stopped := make(chan struct{}), make(chan struct{})
	guard := x.guardRTC(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(ready)
		<-r.Context().Done()
		close(stopped)
	}))
	go guard(httptest.NewRecorder(), httptest.NewRequest("GET", "/rtc?access_token="+oldJWT, nil))
	select {
	case <-ready:
	case <-time.After(time.Second):
		t.Fatal("session did not start")
	}
	key := field[string](t, x.call(200, "North", "POST", "members", rotate), "key")
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("session not cancelled")
	}
	oldMedia := httptest.NewRecorder()
	x.handler.ServeHTTP(oldMedia, media)
	if oldMedia.Code != 403 {
		t.Fatal("old media link accepted")
	}
	req := httptest.NewRequest("POST", "/api/join", nil)
	req.Header.Set("Authorization", "Bearer "+oldKey)
	for range 2 {
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, req)
		if w.Code != 401 {
			t.Fatal("old member key accepted")
		}
		w = httptest.NewRecorder()
		guard(w, httptest.NewRequest("GET", "/rtc?access_token="+oldJWT, nil))
		if w.Code != 401 {
			t.Fatal("old RTC credential accepted")
		}
		if x.Members["West"] != key || x.Members["Nova"] != newKey {
			t.Fatal("member edits did not survive restart")
		}
		x.restart()
	}
	x.call(204, "North", "POST", "members", remove)
	x.call(409, "North", "POST", "members", strings.Replace(add, "Nova", "WEST", 1))
	x.restart()
	if x.Members["West"] != "" {
		t.Fatal("retired identity restored")
	}
	x.call(204, "North", "POST", "roles", `{"action":"bind","target":"Nova","confirm":true,"code":"SH1-`+strings.Repeat("a", 64)+`"}`)
	x.call(204, "Nova", "POST", "roles", `{"action":"transfer","target":"East","confirm":true}`)
	x.call(409, "East", "POST", "members", strings.Replace(remove, "West", "Nova", 1))
	x.call(204, "East", "POST", "members", strings.Replace(remove, "West", "North", 1))
	x.restart()
	if x.Owner != "East" || x.Members["North"] != "" {
		t.Fatal("member revocation or owner handover did not survive restart")
	}
}
