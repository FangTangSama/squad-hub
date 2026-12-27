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

func TestSparseSearchAndAttachmentQuote(t *testing.T) {
	x := setupChannels(t)
	path := "channels/general/messages"
	id := field[int64](t, x.postMedia(200, "West", path, "{}", testJPGBytes, nil), "id")
	x.call(200, "East", "POST", path, fmt.Sprintf(`{"text":"独有文字","reply":%d}`, id))
	history := field[[]message](t, x.call(200, "West", "GET", path, ""), "messages")
	if len(history) != 2 || history[1].ParentText != "[附件] 截图.png" {
		t.Fatal("missing attachment preview")
	}
	if _, err := x.db.Exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<501)
 INSERT INTO messages(channel,author,body,created) SELECT 'general','West','其他',n FROM seq`); err != nil {
		t.Fatal(err)
	}
	page := x.call(200, "West", "POST", path+"/search", `{"query":"独有"}`)
	cursor := field[int64](t, page, "next")
	if cursor == 0 || len(field[[]searchHit](t, page, "hits")) != 0 {
		t.Fatal("unbounded search")
	}
	page = x.call(200, "West", "POST", path+"/search", fmt.Sprintf(`{"query":"独有","before":%d}`, cursor))
	if len(field[[]searchHit](t, page, "hits")) != 1 {
		t.Fatal("lost sparse result")
	}
}
