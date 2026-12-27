package main

import (
	"fmt"
	"testing"
)

func TestSearchAccess(t *testing.T) {
	x := setupChannels(t)
	id := field[string](t, x.call(200, "West", "POST", "direct", `{"member":"East"}`), "id")
	p := "channels/" + id + "/messages"
	for i := 0; i < 22; i++ {
		x.call(200, "West", "POST", p, fmt.Sprintf(`{"text":"中文%%_ %d"}`, i))
	}
	q := `{"query":"中文%_"}`
	x.call(404, "North", "POST", p+"/search", q)
	x.call(400, "East", "POST", p+"/search", `{"query":" "}`)
	a := x.call(200, "East", "POST", p+"/search", q)
	hits := field[[]searchHit](t, a, "hits")
	if len(hits) != 20 || hits[0].Preview != "中文%_ 21" {
		t.Fatal("first page")
	}
	last := field[int64](t, a, "next")
	second := x.call(200, "West", "POST", p+"/search", fmt.Sprintf(`{"query":"中文","before":%d}`, last))
	if len(field[[]searchHit](t, second, "hits")) != 2 {
		t.Fatal("second page")
	}
	x.call(200, "West", "DELETE", fmt.Sprintf("%s/%d", p, hits[0].ID), "")
	if len(field[[]searchHit](t, x.call(200, "West", "POST", p+"/search", `{"query":"_ 21"}`), "hits")) != 0 {
		t.Fatal("deleted result")
	}
	ch := field[string](t, x.call(200, "North", "POST", "channels", `{"name":"内部","kind":"text","private":true,"members":["West"]}`), "id")
	path := "channels/" + ch
	x.call(200, "West", "POST", path+"/messages/search", q)
	x.call(200, "North", "PATCH", path, `{"name":"内部","kind":"text","private":true,"members":["East"],"version":1}`)
	x.call(404, "West", "POST", path+"/messages/search", q)
}
