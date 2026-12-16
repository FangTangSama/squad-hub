package main

import (
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"
)

const maxNickname = 24

func validNickname(name string) bool {
	if name == "" {
		return true
	}
	if !utf8.ValidString(name) || utf8.RuneCountInString(name) > maxNickname {
		return false
	}
	visible := false
	for _, r := range name {
		if unicode.IsControl(r) || (unicode.In(r, unicode.Cf) && r != '\u200d') || unicode.In(r, unicode.Zl, unicode.Zp) {
			return false
		}
		if unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			visible = true
		}
	}
	return visible
}

func (h *hub) changeNickname(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Name *string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Name == nil {
		http.Error(w, "缺少昵称", 400)
		return
	}
	name := strings.TrimSpace(*in.Name)
	if !validNickname(name) {
		http.Error(w, "昵称最多 24 个字符，不能包含换行、控制字符或只含不可见字符", 400)
		return
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	var err error
	if name == "" {
		_, err = h.db.Exec("DELETE FROM member_nicknames WHERE member=?", user)
	} else {
		_, err = h.db.Exec("INSERT INTO member_nicknames(member,name) VALUES(?,?) ON CONFLICT(member) DO UPDATE SET name=excluded.name", user, name)
	}
	if err != nil {
		http.Error(w, "无法保存昵称", 503)
		return
	}
	h.channels.changed()
	w.WriteHeader(204)
}

func (h *hub) nicknames() (map[string]string, error) {
	result := map[string]string{}
	args := make([]any, 0, len(h.Members))
	for name := range h.Members {
		args = append(args, name)
	}
	if len(args) == 0 {
		return result, nil
	}
	rows, e := h.db.Query("SELECT member,name FROM member_nicknames WHERE member IN ("+strings.Repeat("?,", len(args)-1)+"?)", args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var member, name string
		if e := rows.Scan(&member, &name); e != nil {
			return nil, e
		}
		result[member] = name
	}
	return result, rows.Err()
}
