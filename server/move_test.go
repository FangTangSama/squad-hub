package main

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestMoveMember(t *testing.T) {
	x := setupChannels(t)
	const body = `{"target":"East","source":"lobby","sourceVersion":1,"destinationVersion":1}`
	const path = "channels/ranked/move"
	const grant = `{"action":"grantMove","target":"West","confirm":true}`
	x.call(403, "West", "POST", path, body)
	x.call(403, "West", "POST", "roles", grant)
	x.call(204, "North", "POST", "roles", grant)
	x.restart()
	x.call(403, "West", "POST", "channels", "{}")
	x.call(403, "West", "POST", "channels/general/move", body)
	x.call(403, "West", "POST", "channels/lobby/move", body)
	x.call(403, "West", "POST", path, strings.Replace(body, "East", "West", 1))
	x.call(403, "West", "POST", path, strings.Replace(body, "1", "2", 1))
	for _, member := range []string{"West", "East"} {
		id := field[string](t, x.call(200, "North", "POST", "channels", `{"name":"Private`+member+`","kind":"voice","private":true,"members":["`+member+`"]}`), "id")
		x.call(403, "West", "POST", "channels/"+id+"/move", body)
		x.call(403, "West", "POST", path, strings.Replace(body, "lobby", id, 1))
	}
	var sid string
	var err error
	x.channels.participantSID = func(_, room, user string) (string, error) {
		if room != "squad" || user != "East" {
			t.Fatal("wrong voice lookup")
		}
		return sid, err
	}
	x.call(409, "West", "POST", path, body)
	err = errors.New("unavailable")
	x.call(503, "West", "POST", path, body)
	sid, err = "test-connection", nil
	request := func() string {
		x.call(204, "West", "POST", path, body)
		m := field[voiceMove](t, x.call(200, "East", "GET", "channels", ""), "move")
		if m.Actor != "West" || m.SID != sid || m.ID == "" || m.Destination != "ranked" {
			t.Fatal("incorrect move")
		}
		if strings.Contains(string(x.call(200, "North", "GET", "channels", "")), m.ID) {
			t.Fatal("move leaked")
		}
		return "channels/ranked/join?move=" + m.ID
	}
	join := request()
	x.call(409, "West", "POST", path, body)
	x.call(409, "North", "POST", join, "")
	x.call(200, "East", "POST", join, "")
	x.call(409, "East", "POST", join, "")
	join = request()
	m := x.channels.moves["East"]
	m.expires = time.Now().Add(-time.Second)
	x.channels.moves["East"] = m
	x.call(409, "East", "POST", join, "")
	join = request()
	x.call(204, "North", "POST", "roles", strings.Replace(grant, "grantMove", "revokeMove", 1))
	x.call(409, "East", "POST", join, "")
	x.call(403, "West", "POST", path, body)
	x.call(204, "North", "POST", "roles", strings.Replace(grant, "grantMove", "grant", 1))
	join = request()
	x.call(200, "East", "POST", "channels/chill/join", "")
	x.call(409, "East", "POST", join, "")

	// A moderator cannot finish a request started before a private ACL change.
	x.channels.participantSID = func(_, _, _ string) (string, error) {
		x.call(200, "North", "PATCH", "channels/ranked", `{"kind":"voice","name":"Private team","version":1,"private":true,"members":["West"]}`)
		return sid, nil
	}
	x.call(409, "West", "POST", path, body)
	if len(x.channels.moves) != 0 {
		t.Fatal("stale command after ACL change")
	}
}
