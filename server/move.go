package main

import (
	"net/http"
	"time"
)

type moveRequest struct {
	Target             string `json:"target"`
	Source             string `json:"source"`
	SourceVersion      int    `json:"sourceVersion"`
	DestinationVersion int    `json:"destinationVersion"`
}

type voiceMove struct {
	moveRequest
	ID          string `json:"id"`
	Actor       string `json:"actor"`
	Destination string `json:"destination"`
	SID         string `json:"sid"`
	expires     time.Time
}

// Caller holds the channel lock. Never rely on presence attributes for authorization.
func (h *hub) moveSource(m voiceMove) (channel, bool) {
	if !h.canMove(m.Actor) || m.Target == m.Actor || h.Members[m.Target] == "" || m.Source == m.Destination {
		return channel{}, false
	}
	check := func(id string, version int) (channel, bool) {
		c, err := readChannel(h.db.QueryRow(channelFields+" AND id=?", m.Actor, id))
		return c, err == nil && c.Kind == "voice" && c.Version == version && h.allowed(c, m.Actor) && h.allowed(c, m.Target)
	}
	source, ok := check(m.Source, m.SourceVersion)
	if !ok {
		return channel{}, false
	}
	_, ok = check(m.Destination, m.DestinationVersion)
	return source, ok
}

func (h *hub) pendingMove(user string) (voiceMove, bool) {
	m, ok := h.channels.moves[user]
	if ok && time.Now().Before(m.expires) {
		if _, valid := h.moveSource(m); valid {
			return m, true
		}
	}
	delete(h.channels.moves, user)
	return voiceMove{}, false
}

func (h *hub) moveMember(w http.ResponseWriter, r *http.Request, user string) {
	m := voiceMove{Actor: user, Destination: r.PathValue("channel")}
	if !decode(w, r, &m.moveRequest) {
		return
	}
	s := &h.channels
	s.Lock()
	source, ok := h.moveSource(m)
	ok = ok && h.requestKey(r, user)
	s.Unlock()
	if !ok {
		http.Error(w, "没有移动权限或频道已变更", 403)
		return
	}

	// Don't block other users while checking the local LiveKit room.
	sid, err := s.participantSID(h.dir, voiceRoom(source), m.Target)
	if err != nil {
		http.Error(w, "暂时无法确认语音状态", 503)
		return
	}
	s.Lock()
	defer s.Unlock()
	if _, ok = h.moveSource(m); !ok || !h.requestKey(r, user) || sid == "" {
		http.Error(w, "频道或成员语音状态已变更", 409)
		return
	}
	if old, waiting := h.pendingMove(m.Target); waiting && old.SID == sid {
		http.Error(w, "成员正在切换频道", 409)
		return
	}
	if s.moves == nil {
		s.moves = make(map[string]voiceMove)
	}
	m.SID = sid
	m.ID = random(16)
	m.expires = time.Now().Add(10 * time.Second)
	s.moves[m.Target] = m
	s.changed()
	w.WriteHeader(http.StatusNoContent)
}
