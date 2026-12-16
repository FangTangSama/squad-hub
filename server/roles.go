package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
)

// Protected by channels.Lock. hub.json stays unchanged for the old launcher's
// rollback path. No member credential is a release credential.
type roleState struct {
	Owner     string
	Admins    []string
	Movers    []string
	Publisher string
	Digest    string
}

func (h *hub) loadRoles() error {
	if _, err := h.db.Exec("CREATE TABLE IF NOT EXISTS squad_roles (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)"); err != nil {
		return err
	}
	var raw string
	err := h.db.QueryRow("SELECT data FROM squad_roles WHERE id=1").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var state roleState
	if json.Unmarshal([]byte(raw), &state) != nil || h.Members[state.Owner] == "" || (state.Publisher == "") != (state.Digest == "") || (state.Digest != "" && !validDigest(state.Digest)) {
		return errors.New("invalid squad roles")
	}
	h.roles = state
	h.Owner = state.Owner
	return nil
}

func validDigest(d string) bool {
	b, e := hex.DecodeString(d)
	return e == nil && len(b) == sha256.Size && hex.EncodeToString(b) == d
}
func (h *hub) authorizedPublisher(r *http.Request) bool {
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || !validDigest(key) {
		return false
	}
	sum := sha256.Sum256([]byte(key))
	h.channels.Lock()
	defer h.channels.Unlock()
	return subtle.ConstantTimeCompare([]byte(h.roles.Digest), []byte(hex.EncodeToString(sum[:]))) == 1
}

func (h *hub) manager(user string) bool {
	return user != "" && (user == h.Owner || slices.Contains(h.roles.Admins, user))
}
func (h *hub) canMove(user string) bool {
	return h.manager(user) || slices.Contains(h.roles.Movers, user)
}
func (h *hub) roleView(user string) map[string]any {
	v := map[string]any{"direct": true, "gameStatus": true, "profileEditing": true, "nicknameEditing": true, "videoProtection": h.Overload.enabled(), "canMove": h.canMove(user), "owner": h.Owner, "admin": slices.Contains(h.roles.Admins, user), "publisher": h.roles.Publisher}
	if user == h.Owner {
		v["admins"] = h.roles.Admins
		v["movers"] = h.roles.Movers
		v["manageMembers"] = true
		v["memberLimit"] = h.MemberLimit
		v["storageStatus"] = true
		v["offlineInventory"] = true
	}
	return v
}

func (h *hub) setRole(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Action, Target, Code string
		Confirm              bool
	}
	if !decode(w, r, &in) {
		return
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) || user != h.Owner {
		http.Error(w, "只有现任房主可以操作", 403)
		return
	}
	if !in.Confirm || h.Members[in.Target] == "" {
		http.Error(w, "请确认有效成员", 400)
		return
	}
	next := h.roles
	next.Owner = h.Owner
	next.Admins = slices.Clone(next.Admins)
	next.Movers = slices.Clone(next.Movers)
	mover := slices.Index(next.Movers, in.Target)
	idx := slices.Index(next.Admins, in.Target)
	switch in.Action {
	case "grantMove", "revokeMove":
		if in.Target == user || idx >= 0 {
			http.Error(w, "房主和管理员已有移动权限", 400)
			return
		}
		if in.Action == "grantMove" && mover < 0 {
			next.Movers = append(next.Movers, in.Target)
		}
		if in.Action == "revokeMove" && mover >= 0 {
			next.Movers = slices.Delete(next.Movers, mover, mover+1)
		}
	case "grant", "revoke":
		if in.Target == user {
			http.Error(w, "不能修改自己的权限", 400)
			return
		}
		if in.Action == "grant" && idx < 0 {
			next.Admins = append(next.Admins, in.Target)
		}
		if in.Action == "revoke" && idx >= 0 {
			next.Admins = slices.Delete(next.Admins, idx, idx+1)
		}
	case "bind", "transfer":
		if in.Action == "bind" {
			digest, ok := strings.CutPrefix(in.Code, "SH1-")
			if !ok || !validDigest(digest) {
				http.Error(w, "请核对发布校验码", 400)
				return
			}
			if next.Digest != "" {
				http.Error(w, "发布者已绑定", 409)
				return
			}
			next.Publisher = in.Target
			next.Digest = digest
		} else if next.Digest == "" || in.Target == user || in.Code != "" {
			http.Error(w, "请先绑定发布者并选择其他成员", 409)
			return
		}
		next.Owner = in.Target
		if idx >= 0 {
			next.Admins = slices.Delete(next.Admins, idx, idx+1)
		}
	default:
		http.Error(w, "未知操作", 400)
		return
	}
	if mover >= 0 && (in.Action == "grant" || next.Owner == in.Target) {
		next.Movers = slices.Delete(next.Movers, mover, mover+1)
	}
	if e := h.persistRoles(next); e != nil {
		http.Error(w, "保存失败，权限未变更", 500)
		return
	}
	h.Owner = next.Owner
	h.roles = next
	clear(h.channels.moves)
	h.channels.changed()
	w.WriteHeader(http.StatusNoContent)
}

func (h *hub) persistRoles(next roleState) error {
	tx, e := h.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	data, e := json.Marshal(next)
	if e != nil {
		return e
	}
	if _, e = tx.Exec("INSERT OR REPLACE INTO squad_roles(id,data) VALUES(1,?)", string(data)); e != nil {
		return e
	}
	// Room credentials issued before the handover must not grant owner-only
	// access in the new generation. Public lobby has no owner-only rights.
	if next.Owner != h.Owner {
		if _, e = tx.Exec("UPDATE channels SET version=version+1 WHERE kind='voice' AND id<>'lobby' AND archived=0 AND access<>'*'"); e != nil {
			return e
		}
	}
	return tx.Commit()
}
