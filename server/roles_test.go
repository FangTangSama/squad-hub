package main

import (
	"crypto/sha256"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoleHandover(t *testing.T) {
	x := setupChannels(t)
	pub := strings.Repeat("b", 64)
	active := func(key string) bool {
		r := httptest.NewRequest("POST", "/", nil)
		r.Header.Set("Authorization", "Bearer "+key)
		return x.authorizedPublisher(r)
	}
	if active(pub) || active(x.Members["North"]) {
		t.Fatal("unbound publisher")
	}
	role := func(want int, user, action, target, code string) {
		x.call(want, user, "POST", "roles", fmt.Sprintf(`{"action":%q,"target":%q,"code":%q,"confirm":true}`, action, target, code))
	}
	create := `{"name":"staff","kind":"text","private":true,"members":["East"]}`
	id := field[string](t, x.call(200, "North", "POST", "channels", create), "id")
	voice := field[string](t, x.call(200, "North", "POST", "channels", `{"name":"quiet","kind":"voice","private":true,"members":["East"]}`), "id")
	code := fmt.Sprintf("SH1-%x", sha256.Sum256([]byte(pub)))
	role(403, "West", "bind", "West", code)
	role(400, "North", "bind", "West", "invalid")
	x.call(400, "North", "POST", "roles", `{"target":"West","action":"grant"}`)
	role(409, "North", "transfer", "West", "")
	role(204, "North", "grant", "West", "")
	x.call(404, "West", "GET", "channels/"+id+"/messages", "")
	x.call(200, "West", "POST", "channels", `{"name":"commons","kind":"text"}`)
	role(403, "West", "grant", "East", "")
	role(403, "West", "transfer", "East", "")
	role(204, "North", "revoke", "West", "")
	x.call(403, "West", "POST", "channels", create)
	role(204, "North", "bind", "West", code)
	role(403, "North", "grant", "East", "")
	role(409, "West", "bind", "East", code)
	x.call(403, "North", "POST", "admin/updates/0.6.0/now", "")
	x.call(404, "North", "POST", "channels/"+voice+"/join", "")
	x.call(200, "West", "POST", "channels/"+voice+"/join", "")
	x.call(200, "West", "GET", "channels/"+id+"/messages", "")
	role(204, "West", "grant", "North", "")
	role(204, "West", "transfer", "East", "")
	x.restart()
	if !active(pub) || active(strings.Repeat("a", 64)) || active(x.Members["West"]) || active(x.Members["East"]) || x.roles.Publisher != "West" || x.Owner != "East" || !x.manager("North") || x.manager("West") {
		t.Fatal("role boundaries after restart")
	}
	for _, name := range []string{"North", "East", "West"} {
		data := string(x.call(200, name, "GET", "channels", ""))
		if strings.Contains(data, x.roles.Digest) || strings.Contains(data, pub) {
			t.Fatal("publisher material disclosed")
		}
		x.call(403, name, "POST", "admin/updates/0.6.0", "")
	}
}
