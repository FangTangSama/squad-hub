package main

import (
	"context"
	"crypto/hmac"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
)

type membership struct {
	Rotated map[string]int64
	Retired map[string]bool
	Keys    map[string]string
}

func (h *hub) loadMembers() error {
	h.membership = membership{map[string]int64{}, map[string]bool{}, map[string]string{}}
	if _, err := h.db.Exec("CREATE TABLE IF NOT EXISTS squad_members (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)"); err != nil {
		return err
	}
	var raw []byte
	if err := h.db.QueryRow("SELECT data FROM squad_members WHERE id=1").Scan(&raw); errors.Is(err, sql.ErrNoRows) {
		return nil
	} else if err != nil {
		return err
	}
	if json.Unmarshal(raw, &h.membership) != nil || h.membership.Keys == nil || h.membership.Retired == nil || h.membership.Rotated == nil {
		return errors.New("invalid member state")
	}
	for name := range h.membership.Retired {
		delete(h.Members, name)
	}
	for name, key := range h.membership.Keys {
		if len(key) < 32 || h.membership.Retired[name] {
			return errors.New("invalid member credential state")
		}
		h.Members[name] = key
	}
	if len(h.Members) == 0 {
		return errors.New("no active members")
	}
	return nil
}

// All member lookups, access changes and socket registrations share the channel lock.
func (h *hub) requestKey(r *http.Request, user string) bool {
	key := h.Members[user]
	return key != "" && hmac.Equal([]byte(r.Header.Get("Authorization")), []byte("Bearer "+key))
}
func (h *hub) memberNames() []string {
	names := make([]string, 0, len(h.Members))
	for n := range h.Members {
		names = append(names, n)
	}
	slices.Sort(names)
	return names
}

func (h *hub) manageMember(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Action, Target string
		Confirm        bool
	}
	if !decode(w, r, &in) {
		return
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) || user != h.Owner {
		http.Error(w, "只有现任房主可以管理成员", 403)
		return
	}
	name := strings.TrimSpace(in.Target)
	if !in.Confirm || name == "" || len(name) > 64 || strings.ContainsRune(name, ',') || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		http.Error(w, "请确认有效成员名（最多 64 字节，不含逗号或控制字符）", 400)
		return
	}
	var key string
	next := membership{copyMap(h.membership.Rotated), copyMap(h.membership.Retired), copyMap(h.membership.Keys)}
	switch in.Action {
	case "add":
		if len(h.Members) >= h.MemberLimit {
			http.Error(w, fmt.Sprintf("小队登记上限为 %d 位成员", h.MemberLimit), 409)
			return
		}
		for n := range h.Members {
			if strings.EqualFold(n, name) {
				http.Error(w, "成员名已使用", 409)
				return
			}
		}
		for n := range next.Retired {
			if strings.EqualFold(n, name) {
				http.Error(w, "旧成员名不能重新使用", 409)
				return
			}
		}
		key = random(32)
	case "rotate", "remove":
		if h.Members[name] == "" {
			http.Error(w, "成员不存在", 404)
			return
		}
		if name == h.Owner || (in.Action == "remove" && name == h.roles.Publisher) {
			http.Error(w, "不能移除现任房主或发布者，也不能在这里重置自己的密钥", 409)
			return
		}
		if in.Action == "rotate" {
			key = random(32)
			// Allow a short settling interval for closing the old proxy tunnels.
			// New hub-issued tokens authenticate immediately via the epoch claim.
			next.Rotated[name] = time.Now().Add(2 * time.Second).Unix()
		} else {
			next.Retired[name] = true
			delete(next.Rotated, name)
			delete(next.Keys, name)
		}
	default:
		http.Error(w, "未知操作", 400)
		return
	}
	if key != "" {
		next.Keys[name] = key
	}
	raw, _ := json.Marshal(next)
	if _, err := h.db.Exec("INSERT OR REPLACE INTO squad_members(id,data) VALUES(1,?)", raw); err != nil {
		http.Error(w, "保存失败，成员状态未改变", 500)
		return
	}
	h.membership = next
	if key != "" {
		h.Members[name] = key
	} else {
		delete(h.Members, name)
	}
	for _, cancel := range h.rtc[name] {
		cancel()
	}
	delete(h.rtc, name)
	delete(h.channels.moves, name)
	delete(h.channels.gameStatus, name)
	h.channels.changed()
	if key == "" {
		w.WriteHeader(204)
		return
	}
	respond(w, map[string]string{"key": key})
}

func copyMap[T any](src map[string]T) map[string]T {
	dst := make(map[string]T, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

// Gate the loopback-only LiveKit signaling proxy as well as the HTTP API.
// Cancellation closes an already-upgraded tunnel, forcing a fresh authorization
// on reconnect. Use a private signed epoch claim for credentials issued here;
// LiveKit refresh tokens can only reconnect with a NotBefore newer than rotation.
func (h *hub) guardRTC(next http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		jwt := r.URL.Query().Get("access_token")
		if jwt == "" {
			jwt, _ = strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		}
		header, body, ok := strings.Cut(jwt, ".")
		body, sig, good := strings.Cut(body, ".")
		var claim struct {
			Sub, Epoch string
			Nbf        int64
		}
		if !ok || !good || !hmac.Equal([]byte(sig), []byte(mac(h.Secret, header+"."+body))) {
			http.Error(w, "语音凭证无效", 401)
			return
		}
		raw, err := b64.DecodeString(body)
		if err != nil || json.Unmarshal(raw, &claim) != nil {
			http.Error(w, "语音凭证无效", 401)
			return
		}
		h.channels.Lock()
		key := h.Members[claim.Sub]
		floor := h.membership.Rotated[claim.Sub]
		if key == "" || (claim.Epoch != "" && !hmac.Equal([]byte(claim.Epoch), []byte(h.voiceEpoch(key)))) ||
			(claim.Epoch == "" && floor > 0 && claim.Nbf <= floor) {
			h.channels.Unlock()
			http.Error(w, "语音凭证已失效", 401)
			return
		}
		ctx, cancel := context.WithCancel(r.Context())
		h.rtcID++
		id := h.rtcID
		if h.rtc == nil {
			h.rtc = make(map[string]map[uint64]context.CancelFunc)
		}
		if h.rtc[claim.Sub] == nil {
			h.rtc[claim.Sub] = make(map[uint64]context.CancelFunc)
		}
		h.rtc[claim.Sub][id] = cancel
		h.channels.Unlock()
		defer func() {
			cancel()
			h.channels.Lock()
			delete(h.rtc[claim.Sub], id)
			if len(h.rtc[claim.Sub]) == 0 {
				delete(h.rtc, claim.Sub)
			}
			h.channels.Unlock()
		}()
		next.ServeHTTP(w, r.WithContext(ctx))
	}
}
func (h *hub) voiceEpoch(key string) string { return mac(h.Secret, "voice-epoch:"+key) }
