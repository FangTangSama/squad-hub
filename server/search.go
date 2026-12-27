package main

import (
	"net/http"
	"strings"
	"unicode/utf8"
)

type searchHit struct {
	ID      int64  `json:"id"`
	User    string `json:"user"`
	Created int64  `json:"created"`
	Preview string `json:"preview"`
}

func (h *hub) searchMessages(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Query  string
		Before int64
	}
	if !decode(w, r, &in) {
		return
	}
	q := strings.TrimSpace(in.Query)
	if q == "" || !utf8.ValidString(q) || utf8.RuneCountInString(q) > 80 || strings.ContainsRune(q, 0) || in.Before < 0 {
		http.Error(w, "请输入 1 至 80 个字符", 400)
		return
	}
	if in.Before == 0 {
		in.Before = 1<<63 - 1
	}
	hits := []searchHit{}
	var next int64
	// Bound work under the channel lock even for very rare matches.
	ok := func() bool {
		h.channels.Lock()
		defer h.channels.Unlock()
		c, allowed := h.permitted(w, r, user, "text")
		if !allowed {
			return false
		}
		rows, err := h.db.QueryContext(r.Context(), `SELECT id,author,created,body,instr(lower(body),lower(?))
 FROM messages WHERE channel=? AND id<? ORDER BY id DESC LIMIT 501`, q, c.ID, in.Before)
		if err != nil {
			http.Error(w, "搜索失败", 500)
			return false
		}
		defer rows.Close()
		var last int64
		n := 0
		for rows.Next() {
			if n == 500 || len(hits) == 20 {
				next = last
				break
			}
			var hit searchHit
			var body string
			var pos int
			if rows.Scan(&hit.ID, &hit.User, &hit.Created, &body, &pos) != nil {
				http.Error(w, "搜索失败", 500)
				return false
			}
			n++
			last = hit.ID
			if pos == 0 {
				continue
			}
			text := []rune(body)
			a := max(0, pos-33)
			b := min(len(text), pos+utf8.RuneCountInString(q)+48)
			hit.Preview = string(text[a:b])
			if a > 0 {
				hit.Preview = "…" + hit.Preview
			}
			if b < len(text) {
				hit.Preview += "…"
			}
			hits = append(hits, hit)
		}
		if rows.Err() != nil {
			http.Error(w, "搜索失败", 500)
			return false
		}
		return true
	}()
	if ok {
		w.Header().Set("Cache-Control", "no-store")
		respond(w, map[string]any{"hits": hits, "next": next})
	}
}
