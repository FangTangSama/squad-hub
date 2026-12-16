package main

import (
	_ "embed"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
)

//go:embed game_titles.json
var verifiedGames []byte
var gameTitles = func() []string {
	var titles []string
	if json.Unmarshal(verifiedGames, &titles) != nil {
		panic("invalid game catalog")
	}
	return titles
}()

const gameStateTTL = 35 * time.Second
const presenceRoom = "squad-files"

type gameState struct {
	Title string `json:"title"`
	SID   string `json:"sid"`
	until time.Time
}

func validGameSessionID(sid string) bool {
	return strings.HasPrefix(sid, "PA_") && len(sid) > 3 && len(sid) <= 64 && strings.IndexFunc(sid, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-')
	}) < 0
}

func (h *hub) updateGameStatus(w http.ResponseWriter, r *http.Request, user string) {
	var in gameState
	if !decode(w, r, &in) {
		return
	}
	if !validGameSessionID(in.SID) || (in.Title != "" && !slices.Contains(gameTitles, in.Title)) {
		http.Error(w, "无效的游戏状态", 400)
		return
	}
	if in.Title != "" {
		sid, err := h.channels.participantSID(h.dir, presenceRoom, user)
		if err != nil {
			http.Error(w, "暂时无法确认小队连接", 503)
			return
		}
		if sid != in.SID {
			http.Error(w, "小队连接已变更", 409)
			return
		}
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	if in.Title == "" {
		if h.channels.gameStatus[user].SID == in.SID {
			delete(h.channels.gameStatus, user)
		}
	} else {
		if h.channels.gameStatus == nil {
			h.channels.gameStatus = make(map[string]gameState)
		}
		in.until = time.Now().Add(gameStateTTL)
		h.channels.gameStatus[user] = in
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *hub) readGameStatus(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	// Prune across polls, including users who vanished without sending a clear.
	for name, state := range h.channels.gameStatus {
		if h.Members[name] == "" || !time.Now().Before(state.until) {
			delete(h.channels.gameStatus, name)
		}
	}
	hasGames := len(h.channels.gameStatus) > 0
	h.channels.Unlock()

	var active map[string]string
	if hasGames {
		var err error
		active, err = h.channels.gameSessions(h.dir, presenceRoom)
		if err != nil {
			http.Error(w, "暂时无法确认小队连接", 503)
			return
		}
	}

	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	visible := map[string]gameState{}
	for name, state := range h.channels.gameStatus {
		if active[name] == state.SID && time.Now().Before(state.until) && h.Members[name] != "" {
			visible[name] = state
		}
	}
	respond(w, visible)
}
