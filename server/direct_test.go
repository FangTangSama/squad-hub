package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
)

func TestDirectPrivacy(t *testing.T) {
	x := setupChannels(t)
	get := func(user string) []byte { return x.call(200, user, "GET", "channels", "") }
	revision := func(user string) string { return field[string](t, get(user), "revision") }
	open := func(user, peer string) string {
		return field[string](t, x.call(200, user, "POST", "direct", fmt.Sprintf(`{"member":%q}`, peer)), "id")
	}
	ownerRev := revision("North")
	westRev := revision("West")
	x.call(404, "West", "POST", "direct", `{"member":"West"}`)
	id := open("West", "East")
	if reverse := open("East", "West"); reverse != id {
		t.Fatal("duplicate unordered pair")
	}
	if revision("North") != ownerRev || revision("West") == westRev || strings.Contains(string(get("North")), id) {
		t.Fatal("conversation existence leaked or participant not notified")
	}
	path := "channels/" + id + "/messages"
	msg := field[int64](t, x.call(200, "West", "POST", path, `{"text":"synthetic @East"}`), "id")
	for _, user := range []string{"West", "East"} {
		list := field[[]channel](t, get(user), "channels")
		found := false
		for _, c := range list {
			if c.ID != id {
				continue
			}
			found = true
			if (c.Last == msg) != (user == "East") {
				t.Fatal("unread cursor counted sender's own messages")
			}
		}
		if !found {
			t.Fatal("participant missing conversation")
		}
	}
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")
	item := fmt.Sprintf("%s/%d", path, msg)
	x.call(404, "North", "GET", path, "")
	x.call(404, "North", "POST", path, `{"text":"not a participant"}`)
	x.call(404, "North", "DELETE", item, "")
	x.call(404, "North", "PATCH", item, `{"text":"hidden"}`)
	x.call(404, "North", "POST", item+"/react", `{"emoji":"👍"}`)
	x.call(404, "North", "DELETE", "channels/"+id, "")
	x.postMedia(404, "North", path, "{}", png, nil)
	m := field[int64](t, x.postMedia(200, "East", path, fmt.Sprintf(`{"reply":%d}`, msg), png, nil), "id")
	asset := fmt.Sprintf("%s/%d/media", path, m)
	x.call(404, "North", "GET", asset, "")
	x.call(404, "North", "HEAD", asset, "")
	x.call(404, "West", "GET", strings.Replace(asset, id, "general", 1), "")
	if revision("North") != ownerRev {
		t.Fatal("message update leaked into public poll")
	}
	x.call(204, "North", "POST", "roles", `{"action":"grant","target":"East","confirm":true}`)
	x.call(403, "East", "DELETE", item, "")
	second := open("North", "West")
	x.call(404, "East", "GET", "channels/"+second+"/messages", "")
	x.call(404, "West", "POST", "channels/"+second+"/messages", fmt.Sprintf(`{"reply":%d,"text":"no quote"}`, msg))
	ownAdmin := field[int64](t, x.call(200, "West", "POST", "channels/"+second+"/messages", `{"text":"hello owner"}`), "id")
	x.call(403, "North", "DELETE", fmt.Sprintf("channels/%s/messages/%d", second, ownAdmin), "")
	x.restart()
	if open("East", "West") != id || len(field[[]message](t, x.call(200, "East", "GET", path, ""), "messages")) != 2 {
		t.Fatal("conversation did not persist")
	}
	if !bytes.Equal(x.call(200, "West", "GET", asset, ""), png) {
		t.Fatal("media inaccessible after restart")
	}
	x.call(204, "North", "POST", "members", `{"action":"remove","target":"East","confirm":true}`)
	x.call(401, "East", "GET", path, "")
	if len(field[[]message](t, x.call(200, "West", "GET", path, ""), "messages")) != 2 {
		t.Fatal("retained participant history vanished")
	}
}

func TestDirectHistoryPages(t *testing.T) {
	x := setupChannels(t)
	id := field[string](t, x.call(200, "West", "POST", "direct", `{"member":"East"}`), "id")
	path := "channels/" + id + "/messages"
	for i := 0; i < 53; i++ {
		x.call(200, "West", "POST", path, fmt.Sprintf(`{"text":"private %d"}`, i))
	}
	page := x.call(200, "East", "GET", path, "")
	recent := field[[]message](t, page, "messages")
	if len(recent) != 50 || recent[0].Text != "private 3" || !field[bool](t, page, "more") {
		t.Fatal("first page wrong")
	}
	page = x.call(200, "East", "GET", path+fmt.Sprintf("?before=%d", recent[0].ID), "")
	old := field[[]message](t, page, "messages")
	if len(old) != 3 || old[0].Text != "private 0" || field[bool](t, page, "more") {
		t.Fatal("previous page wrong")
	}
}
