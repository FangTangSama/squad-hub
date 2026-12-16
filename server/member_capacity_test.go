package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMemberCapacity(t *testing.T) {
	eight := "North,West,East,Four,Five,Six,Seven,Eight"
	for _, n := range []int{7, 17} {
		d := t.TempDir()
		if err := initHubWithLimit(d, d, eight, "127.0.0.1", n); err == nil {
			t.Fatal("out-of-bound limit accepted")
		}
		if _, err := os.Stat(filepath.Join(d, "hub.json")); !os.IsNotExist(err) {
			t.Fatal("invalid init wrote config")
		}
	}
	d := t.TempDir()
	if err := initHub(d, d, eight+",Nine", "127.0.0.1"); err == nil {
		t.Fatal("default limit exceeded")
	}
	if err := initHub(d, d, eight, "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	x := &channelTester{T: t, dir: d}
	x.restart()
	t.Cleanup(func() { x.db.Close() })
	x.call(409, "North", "POST", "members", `{"action":"add","target":"Nine","confirm":true}`)
	changeLimit := func(limit int) {
		t.Helper()
		cfgPath := filepath.Join(d, "hub.json")
		bytes, err := os.ReadFile(cfgPath)
		if err != nil {
			t.Fatal(err)
		}
		var cfg config
		if json.Unmarshal(bytes, &cfg) != nil {
			t.Fatal("invalid fixture config")
		}
		cfg.MemberLimit = limit
		bytes, _ = json.Marshal(cfg)
		if err = os.WriteFile(cfgPath, bytes, 0600); err != nil {
			t.Fatal(err)
		}
	}
	changeLimit(9)
	x.restart()
	newKey := field[string](t, x.call(200, "North", "POST", "members", `{"action":"add","target":"Nine","confirm":true}`), "key")
	if newKey == "" {
		t.Fatal("ninth member not registered")
	}
	x.call(409, "North", "POST", "members", `{"action":"add","target":"Ten","confirm":true}`)
	x.restart()
	login := x.call(200, "Nine", "POST", "join", "")
	if len(field[[]string](t, login, "members")) != 9 {
		t.Fatal("ninth session roster missing")
	}
	roles := field[map[string]any](t, x.call(200, "North", "GET", "channels", ""), "roles")
	if roles["memberLimit"] != float64(9) {
		t.Fatal("registration limit not sent to owner")
	}

	changeLimit(8)
	if h, err := loadHub(d); err == nil {
		h.db.Close()
		t.Fatal("startup silently truncated or exceeded the roster")
	} else if !strings.Contains(err.Error(), "MemberLimit") {
		t.Fatal("missing capacity explanation")
	}
	changeLimit(9)
	x.restart()
	x.call(200, "Nine", "POST", "join", "")
}

func TestInitializeNine(t *testing.T) {
	d := t.TempDir()
	if err := initHubWithLimit(d, d, "One,Two,Three,Four,Five,Six,Seven,Eight,Nine", "127.0.0.1", 9); err != nil {
		t.Fatal(err)
	}
	h, err := loadHub(d)
	if err != nil {
		t.Fatal(err)
	}
	defer h.db.Close()
	if h.Owner != "One" || len(h.Members) != 9 || h.MemberLimit != 9 {
		t.Fatal("wrong initial state")
	}
}
