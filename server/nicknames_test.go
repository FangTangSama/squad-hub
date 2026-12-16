package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestNicknameIsDisplayOnly(t *testing.T) {
	x := setupChannels(t)
	oldKey := x.Members["West"]
	dialog := field[string](t, x.call(200, "West", "POST", "direct", `{"member":"East"}`), "id")
	path := "channels/" + dialog + "/messages"
	x.call(200, "West", "POST", path, `{"text":"before rename @East"}`)
	x.call(401, "unknown", "POST", "profile/nickname", `{"name":"wrong"}`)
	x.call(400, "West", "POST", "profile/nickname", `{"name":"new","member":"North"}`)
	x.call(400, "West", "POST", "profile/nickname", `{}`)
	for _, bad := range []string{strings.Repeat("龙", 25), "line\nbreak", "\u202dmask", "\u200b", "\u0301"} {
		body, _ := json.Marshal(map[string]string{"name": bad})
		x.call(400, "West", "POST", "profile/nickname", string(body))
	}
	x.call(204, "West", "POST", "profile/nickname", `{"name":"　小龙 🐉 "}`)
	x.call(204, "East", "POST", "profile/nickname", `{"name":"小龙 🐉"}`)
	roles := field[map[string]any](t, x.call(200, "West", "GET", "channels", ""), "roles")
	if roles["owner"] != "North" || roles["admin"] != false {
		t.Fatal("display name changed permissions")
	}
	x.call(403, "West", "POST", "members", `{"action":"add","target":"New","confirm":true}`)
	x.call(404, "North", "GET", path, "")
	x.restart()
	if x.Members["West"] != oldKey {
		t.Fatal("key changed")
	}
	if login := x.call(200, "West", "POST", "join", ""); field[string](t, login, "user") != "West" {
		t.Fatal("identity changed")
	}
	names := field[map[string]string](t, x.call(200, "East", "GET", "channels", ""), "nicknames")
	if names["West"] != "小龙 🐉" || names["East"] != names["West"] {
		t.Fatal("duplicate nicknames not mapped to separate members")
	}
	rows := field[[]message](t, x.call(200, "East", "GET", path, ""), "messages")
	if len(rows) != 1 || rows[0].User != "West" || !strings.Contains(string(rows[0].Mentions), `"East"`) {
		t.Fatal("old identity or mention changed")
	}
	id := field[int64](t, x.call(200, "East", "POST", path, `{"text":"after rename @West"}`), "id")
	x.call(200, "East", "PATCH", fmt.Sprintf("%s/%d", path, id), `{"text":"still @West"}`)
	x.call(204, "West", "POST", "profile/nickname", `{"name":""}`)
	names = field[map[string]string](t, x.call(200, "East", "GET", "channels", ""), "nicknames")
	if names["West"] != "" || names["East"] != "小龙 🐉" {
		t.Fatal("clearing nickname affected wrong member")
	}
}
