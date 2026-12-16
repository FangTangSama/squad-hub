package main

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestGameStatusRequiresCurrentOnlineMember(t *testing.T) {
	x := setupChannels(t)
	online := map[string]string{"West": "PA_1", "East": "PA_other"}
	x.channels.participantSID = func(_, room, user string) (string, error) {
		if room != presenceRoom {
			t.Fatal("unexpected room lookup")
		}
		return online[user], nil
	}
	x.channels.gameSessions = func(_, room string) (map[string]string, error) {
		if room != presenceRoom {
			t.Fatal("unexpected room listing")
		}
		return online, nil
	}
	read := func() map[string]gameState {
		var v map[string]gameState
		if e := json.Unmarshal(x.call(200, "North", "GET", "game-status", ""), &v); e != nil {
			t.Fatal(e)
		}
		return v
	}
	const post = `{"title":"Overwatch","sid":"PA_1"}`
	x.call(401, "unknown", "GET", "game-status", "")
	x.call(401, "unknown", "POST", "game-status", post)
	x.call(400, "West", "POST", "game-status", `{"title":"C:/private/personal.exe","sid":"PA_1"}`)
	x.call(400, "West", "POST", "game-status", `{"title":"Overwatch","sid":"PA_1","pid":1}`)
	x.call(400, "West", "POST", "game-status", `{"title":"Overwatch","sid":"PA_\path"}`)
	x.call(409, "West", "POST", "game-status", strings.Replace(post, "PA_1", "PA_wrong", 1))
	x.call(204, "West", "POST", "game-status", post)
	if read()["West"].Title != "Overwatch" {
		t.Fatal("owned state missing")
	}
	if _, ok := read()["East"]; ok {
		t.Fatal("status set for another member")
	}
	x.call(204, "West", "POST", "game-status", `{"sid":"PA_wrong","title":""}`)
	if read()["West"].Title != "Overwatch" {
		t.Fatal("obsolete session cleared new status")
	}
	delete(online, "West")
	if len(read()) != 0 {
		t.Fatal("disconnected status returned")
	}
	online["West"] = "PA_2"
	if len(read()) != 0 {
		t.Fatal("stale status was restored on reconnect")
	}
	post2 := strings.Replace(post, "PA_1", "PA_2", 1)
	x.call(204, "West", "POST", "game-status", post2)
	state := x.channels.gameStatus["West"]
	state.until = time.Now().Add(-time.Second)
	x.channels.gameStatus["West"] = state
	if len(read()) != 0 {
		t.Fatal("expired status returned")
	}
	x.call(204, "West", "POST", "game-status", post2)
	x.call(204, "West", "POST", "game-status", `{"sid":"PA_2","title":""}`)
	if len(read()) != 0 {
		t.Fatal("opt-out did not clear status")
	}
	x.call(204, "West", "POST", "game-status", post2)
	x.call(200, "North", "POST", "members", `{"action":"rotate","target":"West","confirm":true}`)
	if len(read()) != 0 {
		t.Fatal("key rotation retained status")
	}
	online["West"] = "PA_3"
	x.call(204, "West", "POST", "game-status", strings.Replace(post2, "PA_2", "PA_3", 1))
	x.channels.gameSessions = func(string, string) (map[string]string, error) { return nil, errors.New("unavailable") }
	x.call(503, "North", "GET", "game-status", "")
}
