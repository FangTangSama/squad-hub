package main

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
)

func TestChannelMentions(t *testing.T) {
	x := setupChannels(t)
	created := x.call(200, "North", "POST", "channels", `{"kind":"text","name":"私密","private":true,"members":["West"]}`)
	id := field[string](t, created, "id")
	path := "channels/" + id + "/messages"
	info := func(user string) channel {
		for _, c := range field[[]channel](t, x.call(200, user, "GET", "channels", ""), "channels") {
			if c.ID == id {
				return c
			}
		}
		return channel{}
	}
	if !slices.Equal(info("West").Mentionable, []string{"North"}) || info("East").ID != "" {
		t.Fatal("wrong private roster")
	}
	mid := field[int64](t, x.call(200, "North", "POST", path, `{"text":"🎮 @West，@East @North @Weston mail@West https://example.org/@West @West!"}`), "id")
	if info("West").LastMention != mid || info("North").LastMention != 0 {
		t.Fatal("unread targeting")
	}
	x.restart()
	item := fmt.Sprintf("%s/%d", path, mid)
	x.call(200, "West", "POST", item+"/react", `{"emoji":"👍"}`)
	msgs := field[[]message](t, x.call(200, "West", "GET", path, ""), "messages")
	var hits []struct {
		User string
		Pos  int
	}
	if json.Unmarshal(msgs[0].Mentions, &hits) != nil || len(hits) != 2 || hits[0].User != "West" || hits[0].Pos != 2 || hits[1].User != "West" {
		t.Fatal("mention positions or access")
	}
	x.call(200, "North", "PATCH", "channels/"+id, `{"kind":"text","name":"私密","private":true,"members":["East","West"],"version":1}`)
	if info("East").LastMention != 0 {
		t.Fatal("retroactive mention for new member")
	}
	x.call(200, "North", "PATCH", item, `{"text":"换人 @East"}`)
	if info("West").LastMention != 0 || info("East").LastMention != mid {
		t.Fatal("editing mentions")
	}
	x.call(200, "North", "DELETE", item, "")
	if info("East").LastMention != 0 {
		t.Fatal("stale mention")
	}
	x.Members["West Wind"] = random(32)
	x.call(200, "North", "POST", "channels/general/messages", `{"text":"@West Wind 可以吗"}`)
	msgs = field[[]message](t, x.call(200, "West", "GET", "channels/general/messages", ""), "messages")
	if json.Unmarshal(msgs[0].Mentions, &hits) != nil || len(hits) != 1 || hits[0].User != "West Wind" {
		t.Fatal("overlapping names")
	}
}
