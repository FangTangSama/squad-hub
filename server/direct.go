package main

import (
	"net/http"
	"slices"
)

const directFields = `SELECT d.id,d.first,d.second,d.changes,
 COALESCE((SELECT max(id) FROM messages WHERE channel=d.id AND author<>?1),0),
 COALESCE((SELECT max(message) FROM mentions WHERE channel=d.id AND target=?1),0)
 FROM direct_dialogs d WHERE (d.first=?1 OR d.second=?1)`

func readDirect(row interface{ Scan(...any) error }, user string) (channel, error) {
	c := channel{Kind: "text", Version: 1}
	c.Private = true
	var first, second string
	err := row.Scan(&c.ID, &first, &second, &c.Change, &c.Last, &c.LastMention)
	if err != nil {
		return c, err
	}
	c.Members = []string{first, second}
	c.Direct = first
	if first == user {
		c.Direct = second
	}
	c.Name = c.Direct
	return c, nil
}

type directVersion struct {
	revision string
	wake     chan struct{}
}

func (s *channelState) directChanged(names ...string) {
	if s.direct == nil {
		s.direct = make(map[string]directVersion)
	}
	for _, user := range names {
		if old := s.direct[user].wake; old != nil {
			close(old)
		}
		s.direct[user] = directVersion{random(12), make(chan struct{})}
	}
}

func (s *channelState) revisionFor(user string) string {
	if _, ok := s.direct[user]; !ok {
		s.directChanged(user)
	}
	return s.revision + s.direct[user].revision
}

func (h *hub) startDirect(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Member string `json:"member"`
	}
	if !decode(w, r, &in) {
		return
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	if user == in.Member || h.Members[in.Member] == "" {
		http.Error(w, "成员不可用", 404)
		return
	}
	pair := []string{user, in.Member}
	slices.Sort(pair)
	res, e := h.db.Exec("INSERT INTO direct_dialogs (id,first,second) VALUES(?,?,?) ON CONFLICT(first,second) DO NOTHING", "dm-"+random(18), pair[0], pair[1])
	if e != nil {
		http.Error(w, "无法打开私聊", 500)
		return
	}
	c, e := readDirect(h.db.QueryRow(directFields+" AND first=? AND second=?", user, pair[0], pair[1]), user)
	if e != nil {
		http.Error(w, "无法打开私聊", 500)
		return
	}
	if n, _ := res.RowsAffected(); n == 1 {
		h.channels.directChanged(pair...)
	}
	respond(w, map[string]string{"id": c.ID})
}

func (h *hub) listDirect(user string) ([]channel, error) {
	rows, e := h.db.Query(directFields+" ORDER BY d.rowid", user)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	list := []channel{}
	for rows.Next() {
		c, e := readDirect(rows, user)
		if e != nil {
			return nil, e
		}
		c.Mentionable = h.mentionable(c, user)
		c.Members = nil
		list = append(list, c)
	}
	return list, rows.Err()
}
