package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type message struct {
	ID         int64           `json:"id"`
	User       string          `json:"user"`
	Text       string          `json:"text"`
	Created    int64           `json:"created"`
	Edited     int64           `json:"edited"`
	Reply      int64           `json:"reply"`
	ParentUser string          `json:"parentUser"`
	ParentText string          `json:"parentText"`
	Reactions  json.RawMessage `json:"reactions"`
	Media      *chatMedia      `json:"media,omitempty"`
	Mentions   json.RawMessage `json:"mentions"`
}

func (h *hub) readMessages(w http.ResponseWriter, r *http.Request, user string) map[string]any {
	h.channels.Lock()
	defer h.channels.Unlock()
	c, ok := h.permitted(w, r, user, "text")
	if !ok {
		return nil
	}
	q := r.URL.Query()
	before := int64(1<<63 - 1)
	var err error
	if q.Has("before") {
		before, err = strconv.ParseInt(q.Get("before"), 10, 64)
	}
	if before < 1 || err != nil {
		http.Error(w, "无效的消息位置", 400)
		return nil
	}
	rows, e := h.db.Query(`SELECT m.id,m.author,m.body,m.created,m.edited,m.reply,
 COALESCE(p.author,''),COALESCE(NULLIF(substr(p.body,1,120),''), '[附件] ' || parent.name,''),
 COALESCE(a.name,''),COALESCE(a.mime,''),COALESCE(a.bytes,0),
 COALESCE(a.expired,0),COALESCE(a.poster,''),COALESCE(a.duration,0),
 (SELECT json_group_array(json_object('pos',pos,'user',target) ORDER BY pos) FROM mentions WHERE message=m.id),
 (SELECT json_group_array(json_object('emoji',emoji,'user',author)) FROM reactions WHERE message=m.id)
 FROM messages m LEFT JOIN messages p ON m.reply=p.id AND m.channel=p.channel
 LEFT JOIN chat_media a ON a.message=m.id LEFT JOIN chat_media parent ON parent.message=p.id
 WHERE m.channel=? AND m.id<? ORDER BY m.id DESC LIMIT 51`, c.ID, before)
	if e != nil {
		http.Error(w, "读取消息失败", 500)
		return nil
	}
	defer rows.Close()
	items := []message{}
	for rows.Next() {
		var m message
		var reactions, mentions, poster string
		var expired int
		var a chatMedia
		if rows.Scan(&m.ID, &m.User, &m.Text, &m.Created, &m.Edited, &m.Reply, &m.ParentUser, &m.ParentText, &a.Name, &a.Mime, &a.Size, &expired, &poster, &a.Duration, &mentions, &reactions) != nil {
			http.Error(w, "读取消息失败", 500)
			return nil
		}
		m.Reactions = json.RawMessage(reactions)
		m.Mentions = json.RawMessage(mentions)
		if a.Name != "" {
			a.Expired = expired != 0
			a.HasPoster = poster != "" && !a.Expired
			m.Media = &a
		}
		items = append(items, m)
	}
	if rows.Err() != nil {
		http.Error(w, "读取消息失败", 500)
		return nil
	}
	more := len(items) > 50
	if more {
		items = items[:50]
	}
	slices.Reverse(items)
	return map[string]any{"messages": items, "more": more}
}

type chatInput struct {
	Sticker  bool   `json:"sticker,omitempty"`
	Text     string `json:"text"`
	Reply    int64  `json:"reply"`
	Emoji    string `json:"emoji"`
	Duration int    `json:"duration,omitempty"`
}

func (h *hub) chat(w http.ResponseWriter, r *http.Request, user string) {
	if r.Method == "GET" {
		if data := h.readMessages(w, r, user); data != nil {
			respond(w, data)
		}
		return
	}
	var in chatInput
	if (r.Method == "POST" || r.Method == "PATCH") && !decode(w, r, &in) {
		return
	}
	h.saveChat(w, r, user, in, nil)
}

func (h *hub) saveChat(w http.ResponseWriter, r *http.Request, user string, in chatInput, media *chatMedia) {
	h.channels.Lock()
	locked := true
	defer func() {
		if locked {
			h.channels.Unlock()
		}
	}()
	c, ok := h.permitted(w, r, user, "text")
	if !ok {
		return
	}
	in.Text = strings.TrimSpace(in.Text)
	mid := r.PathValue("message")
	if mid == "" || r.Method == "PATCH" {
		if (in.Text == "" && media == nil && mid == "") || utf8.RuneCountInString(in.Text) > 2000 || strings.ContainsRune(in.Text, 0) {
			http.Error(w, "消息需要 1 至 2000 个字符", 400)
			return
		}
	}
	fail := func() { http.Error(w, "保存消息失败", 500) }
	tx, e := h.db.Begin()
	if e != nil {
		fail()
		return
	}
	defer tx.Rollback()
	var msgID int64
	var object, poster string
	if mid != "" {
		var owner string
		msgID, e = strconv.ParseInt(mid, 10, 64)
		if e != nil || msgID <= 0 || tx.QueryRow("SELECT author,COALESCE(a.object,''),COALESCE(a.poster,'') FROM messages m LEFT JOIN chat_media a ON m.id=a.message WHERE m.channel=? AND m.id=?", c.ID, msgID).Scan(&owner, &object, &poster) != nil {
			http.Error(w, "消息不存在", 404)
			return
		}
		if user != owner && r.Method != "POST" && !(r.Method == "DELETE" && c.Direct == "" && h.manager(user)) {
			http.Error(w, "无权修改这条消息", 403)
			return
		}
	}
	switch {
	case mid == "":
		if in.Reply != 0 {
			var exists int
			if tx.QueryRow("SELECT 1 FROM messages WHERE channel=? AND id=?", c.ID, in.Reply).Scan(&exists) != nil {
				http.Error(w, "回复的原消息已不存在", 404)
				return
			}
		}
		var res sql.Result
		res, e = tx.Exec("INSERT INTO messages(channel,author,body,created,reply) VALUES(?,?,?,?,?)", c.ID, user, in.Text, time.Now().UnixMilli(), in.Reply)
		if e == nil {
			msgID, e = res.LastInsertId()
		}
		if e == nil && media != nil {
			_, e = tx.Exec("INSERT INTO chat_media(message,object,name,mime,bytes,poster,poster_bytes,duration) VALUES(?,?,?,?,?,?,?,?)",
				msgID, media.object, media.Name, media.Mime, media.Size, media.poster, media.posterBytes, media.Duration)
		}
	case r.Method == "DELETE":
		_, e = tx.Exec("DELETE FROM reactions WHERE message=?", msgID)
		if e == nil && object != "" {
			_, e = tx.Exec("DELETE FROM chat_media WHERE message=?", msgID)
		}
		if e == nil {
			_, e = tx.Exec("DELETE FROM messages WHERE id=? AND channel=?", msgID, c.ID)
		}
	case r.Method == "PATCH":
		if in.Text == "" && object == "" {
			http.Error(w, "文字消息不能为空", 400)
			return
		}
		_, e = tx.Exec("UPDATE messages SET body=?,edited=? WHERE id=? AND channel=?", in.Text, time.Now().UnixMilli(), msgID, c.ID)
	default:
		if !slices.Contains([]string{"👍", "❤️", "😂", "🔥", "👀", "✅"}, in.Emoji) {
			http.Error(w, "不支持该表情", 400)
			return
		}
		var res sql.Result
		res, e = tx.Exec("DELETE FROM reactions WHERE message=? AND author=? AND emoji=?", msgID, user, in.Emoji)
		if e == nil {
			if n, _ := res.RowsAffected(); n == 0 {
				_, e = tx.Exec("INSERT INTO reactions(message,author,emoji) VALUES(?,?,?)", msgID, user, in.Emoji)
			}
		}
	}
	if e == nil && (mid == "" || r.Method != "POST") {
		e = h.setMentions(tx, c, user, msgID, in.Text)
	}
	if e == nil {
		if c.Direct != "" {
			_, e = tx.Exec("UPDATE direct_dialogs SET changes=changes+1 WHERE id=?", c.ID)
		} else {
			_, e = tx.Exec("UPDATE channels SET changes=changes+1 WHERE id=?", c.ID)
		}
	}
	if e != nil || tx.Commit() != nil {
		fail()
		return
	}
	if c.Direct != "" {
		h.channels.directChanged(c.Members...)
	} else {
		h.channels.changed()
	}
	if media != nil {
		media.committed = true
	}
	h.channels.Unlock()
	locked = false
	if r.Method == "DELETE" {
		if object != "" {
			h.removeChatObject(object)
		}
		if poster != "" {
			h.removeChatPoster(poster)
		}
	}
	if media != nil {
		h.enforceMediaCache(msgID, "")
	}
	respond(w, map[string]int64{"id": msgID})
}
