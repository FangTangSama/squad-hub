package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type channelTester struct {
	*testing.T
	*hub
	handler http.Handler
	dir     string
}

func setupChannels(t *testing.T) *channelTester {
	d := t.TempDir()
	if e := initHub(d, d, "North,West,East", "127.0.0.1"); e != nil {
		t.Fatal(e)
	}
	x := &channelTester{T: t, dir: d}
	x.restart()
	t.Cleanup(func() { x.db.Close() })
	return x
}
func (x *channelTester) restart() {
	if x.hub != nil {
		x.db.Close()
	}
	h, e := loadHub(x.dir)
	if e != nil {
		x.Fatal(e)
	}
	x.hub = h
	x.handler = h.routes()
}
func (x *channelTester) call(code int, name, method, path, body string) []byte {
	x.Helper()
	r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+x.Members[name])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, r)
	if w.Code != code {
		x.Fatalf("%s %s %s returned %d, expected %d", name, method, path, w.Code, code)
	}
	return w.Body.Bytes()
}
func field[T any](t *testing.T, data []byte, key string) T {
	t.Helper()
	var raw map[string]json.RawMessage
	var v T
	if json.Unmarshal(data, &raw) != nil || json.Unmarshal(raw[key], &v) != nil {
		t.Fatalf("bad JSON field %s", key)
	}
	return v
}

func TestServerVersion(t *testing.T) {
	x := setupChannels(t)
	login := x.call(200, "West", "POST", "join", "")
	r := httptest.NewRequest("GET", "/api/channels?since=old-revision", nil)
	r.Header.Set("Authorization", "Bearer "+x.Members["West"])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, r)
	if serverVersion == "" || field[string](t, login, "serverVersion") != serverVersion ||
		field[string](t, w.Body.Bytes(), "serverVersion") != serverVersion ||
		w.Header().Get("X-SquadHub-Version") != serverVersion {
		t.Fatal("inconsistent server version")
	}
}

func TestRoomGrants(t *testing.T) {
	x := setupChannels(t)
	if x.Owner != "North" {
		t.Fatal("owner order")
	}
	grant := func(data []byte, k string) map[string]any {
		jwt := field[string](t, data, k)
		parts := strings.Split(jwt, ".")
		if len(parts) != 3 || mac(x.Secret, parts[0]+"."+parts[1]) != parts[2] {
			t.Fatal("invalid grant")
		}
		payload, err := b64.DecodeString(parts[1])
		if err != nil {
			t.Fatal(err)
		}
		return field[map[string]any](t, payload, "video")
	}
	login := x.call(200, "West", "POST", "join", "")
	bus := grant(login, "busToken")
	if bus["canPublish"] != false || bus["canSubscribe"] != false || bus["canPublishData"] != true || bus["room"] != "squad-files" {
		t.Fatal("bus must only carry data")
	}
	if grant(login, "token")["room"] != "squad" {
		t.Fatal("default voice")
	}
	x.call(401, "nobody", "GET", "channels", "")
	x.call(403, "West", "POST", "channels", "{}")
	x.call(400, "North", "POST", "channels", `{"name":"X","kind":"voice","private":true,"members":["unknown"]}`)
	x.call(403, "North", "DELETE", "channels/lobby", "")
	create := `{"name":"双排","kind":"voice","private":true,"members":["West"]}`
	id := field[string](t, x.call(200, "North", "POST", "channels", create), "id")
	path := "channels/" + id
	x.call(409, "North", "POST", "channels", create)
	if strings.Contains(string(x.call(200, "East", "GET", "channels", "")), id) {
		t.Fatal("private room visible")
	}
	if strings.Contains(string(x.call(200, "West", "GET", "channels", "")), "members") {
		t.Fatal("allow list leaked")
	}
	x.call(404, "East", "POST", path+"/join", "")
	x.call(404, "West", "GET", path+"/messages", "")
	x.call(404, "North", "POST", "channels/general/join", "")
	a := grant(x.call(200, "North", "POST", path+"/join", ""), "token")
	b := grant(x.call(200, "West", "POST", path+"/join", ""), "token")
	if a["room"] != b["room"] || a["room"] == "squad" {
		t.Fatal("voice room mismatch")
	}
	change := `{"name":"双排","kind":"voice","private":true,"members":["East"],"listeners":["East"],"version":1}`
	x.call(403, "West", "PATCH", path, change)
	x.call(200, "North", "PATCH", path, change)
	x.call(409, "North", "PATCH", path, change)
	x.call(404, "West", "POST", path+"/join", "")
	listener := grant(x.call(200, "East", "POST", path+"/join", ""), "token")
	if listener["room"] == a["room"] {
		t.Fatal("old room reused")
	}
	if listener["canPublish"] != false || listener["canPublishData"] != false || listener["canSubscribe"] != true || listener["canPublishSources"] != nil {
		t.Fatal("audience received publishing rights")
	}
	if !strings.Contains(string(x.call(200, "East", "GET", "channels", "")), `"listenOnly":true`) {
		t.Fatal("audience badge missing")
	}
	x.call(400, "North", "POST", "channels", `{"name":"invalid","kind":"voice","private":true,"listeners":["West"]}`)
	x.call(403, "East", "DELETE", path, "")
	x.call(204, "North", "DELETE", path, "")
	x.call(404, "North", "POST", path+"/join", "")
	x.restart()
	x.Owner = ""
	x.call(403, "North", "POST", "channels", create)
	x.call(200, "East", "POST", "channels/lobby/join", "")
}

func TestChannelMessages(t *testing.T) {
	x := setupChannels(t)
	list := x.call(200, "North", "GET", "channels", "")
	rev := field[string](t, list, "revision")
	done := make(chan int, 1)
	go func() {
		r := httptest.NewRequest("GET", "/api/channels?since="+rev, nil)
		r.Header.Set("Authorization", "Bearer "+x.Members["West"])
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		done <- w.Code
	}()
	data := x.call(200, "North", "POST", "channels", `{"name":"内部","kind":"text","private":true,"members":["West"]}`)
	select {
	case code := <-done:
		if code != 200 {
			t.Fatalf("poll %d", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("directory failed to wake")
	}
	path := "channels/" + field[string](t, data, "id") + "/messages"
	x.call(404, "East", "GET", path, "")
	x.call(404, "East", "POST", path, `{"text":"x"}`)
	x.call(400, "West", "POST", path, `{"text":"hi","author":"North"}`)
	x.call(400, "West", "POST", path, `{"text":"   "}`)
	x.call(400, "West", "POST", path, `{"text":"`+strings.Repeat("中", 2001)+`"}`)
	id := field[int64](t, x.call(200, "West", "POST", path, `{"text":"hello"}`), "id")
	item := fmt.Sprintf("%s/%d", path, id)
	x.call(403, "North", "PATCH", item, `{"text":"fake"}`)
	x.call(200, "West", "PATCH", item, `{"text":"编辑过"}`)
	reply := fmt.Sprintf(`{"text":"收到","reply":%d}`, id)
	x.call(404, "West", "POST", "channels/general/messages", reply)
	other := field[int64](t, x.call(200, "North", "POST", path, reply), "id")
	x.call(403, "West", "DELETE", fmt.Sprintf("%s/%d", path, other), "")
	x.call(404, "East", "POST", item+"/react", `{"emoji":"👍"}`)
	x.call(400, "North", "POST", item+"/react", `{"emoji":"bad"}`)
	x.call(200, "North", "POST", item+"/react", `{"emoji":"👍"}`)
	x.restart()
	msgs := field[[]message](t, x.call(200, "West", "GET", path, ""), "messages")
	if len(msgs) != 2 || msgs[0].User != "West" || msgs[0].Edited == 0 || msgs[1].ParentText != "编辑过" || !strings.Contains(string(msgs[0].Reactions), "👍") {
		t.Fatal("history")
	}
	x.call(200, "North", "POST", item+"/react", `{"emoji":"👍"}`)
	x.call(200, "North", "DELETE", item, "")
	if strings.Contains(string(x.call(200, "West", "GET", path, "")), "编辑过") {
		t.Fatal("deleted parent leaked")
	}
	for i := 0; i < 52; i++ {
		x.call(200, "North", "POST", path, `{"text":"🪐"}`)
	}
	page := x.call(200, "West", "GET", path, "")
	msgs = field[[]message](t, page, "messages")
	if len(msgs) != 50 || !field[bool](t, page, "more") {
		t.Fatal("paging")
	}
	older := x.call(200, "West", "GET", fmt.Sprintf("%s?before=%d", path, msgs[0].ID), "")
	if len(field[[]message](t, older, "messages")) != 3 || field[bool](t, older, "more") {
		t.Fatal("history boundary")
	}
	x.call(400, "West", "GET", path+"?before=-1", "")
}
