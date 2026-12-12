package main

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"squadhub/internal/release"
	"squadhub/internal/rooms"
)

type transfer struct{ id, sid string }

type activity struct {
	Online    int  `json:"online"`
	Voice     int  `json:"voice"`
	Live      int  `json:"live"`
	Transfers int  `json:"transfers"`
	Unknown   bool `json:"unknown,omitempty"`
}

type rollout struct {
	publish sync.Mutex
	mu      sync.Mutex
	// A client reports its current operation, never a file name or a peer.
	files    map[string]transfer
	requests int
	observed activity
	drain    time.Time
}

func (h *hub) admit(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	if path == "/api/maintenance" || r.Method == "OPTIONS" {
		return true
	}
	h.updates.mu.Lock()
	defer h.updates.mu.Unlock()
	if !h.updates.drain.IsZero() && (strings.HasPrefix(path, "/rtc") || path == "/api/join" || strings.HasSuffix(path, "/join")) {
		http.Error(w, "服务器即将更新，请稍后重试", 503)
		return false
	}
	return true
}

func (h *hub) fileRequest(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		h.updates.mu.Lock()
		if !h.updates.drain.IsZero() {
			h.updates.mu.Unlock()
			http.Error(w, "服务器即将更新，请稍后传输", 503)
			return
		}
		h.updates.requests++
		h.updates.mu.Unlock()
		defer func() { h.updates.mu.Lock(); h.updates.requests--; h.updates.mu.Unlock() }()
		next(w, r)
	}
}

func (h *hub) fileState(w http.ResponseWriter, r *http.Request, user string) {
	id, sid := r.PathValue("id"), r.URL.Query().Get("sid")
	if len(id) != 36 || sid == "" || len(sid) > 128 {
		http.Error(w, "invalid transfer", 400)
		return
	}
	h.updates.mu.Lock()
	defer h.updates.mu.Unlock()
	if r.Method == http.MethodDelete {
		if h.updates.files[user] == (transfer{id, sid}) {
			delete(h.updates.files, user)
		}
	} else {
		if !h.updates.drain.IsZero() {
			http.Error(w, "服务器即将更新，请稍后传输", 503)
			return
		}
		if h.updates.files == nil {
			h.updates.files = make(map[string]transfer)
		}
		h.updates.files[user] = transfer{id, sid}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *hub) currentActivity(state rooms.Activity, err error) activity {
	a := activity{Online: state.Online, Voice: state.Voice, Live: state.Live, Unknown: err != nil}
	for name, f := range h.updates.files {
		if state.Data[name] == f.sid {
			a.Transfers++
		}
	}
	if h.updates.requests > 0 && a.Transfers == 0 {
		a.Transfers = h.updates.requests
	}
	return a
}

func deadline(path string) time.Time {
	n, err := strconv.ParseInt(release.Text(path, "deadline"), 10, 64)
	if err != nil || n <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(n)
}

// The original launcher accepts only an empty hub or a version-bound "force"
// marker. Keep the verified ZIP outside pending until this policy approves it,
// then hand off atomically. Only the launcher stops processes or installs code.
func (h *hub) dispatch(v, trigger string, now time.Time) error {
	queued := filepath.Join(h.dir, "queued")
	if !release.Newer(v, serverVersion) || release.Text(queued, "version") != v {
		return errors.New("stale release")
	}
	if err := release.Atomic(queued, "trigger", trigger); err != nil {
		return err
	}
	if err := release.Atomic(queued, "force", v); err != nil {
		return err
	}
	if err := os.Rename(queued, filepath.Join(h.dir, "pending")); err != nil {
		return err
	}
	h.updates.drain = now
	return nil
}

// With only chat members online, give them time to see the banner. During the
// final five minutes respect the announced deadline. A new activity or failed
// room query cancels an early switch, but cannot postpone the 24-hour limit.
func (h *hub) consider(now time.Time, inspect func(string) (rooms.Activity, error)) error {
	q := filepath.Join(h.dir, "queued")
	v := release.Text(q, "version")
	if !release.Newer(v, serverVersion) {
		h.updates.mu.Lock()
		defer h.updates.mu.Unlock()
		if release.Newer(release.Text(filepath.Join(h.dir, "pending"), "version"), serverVersion) {
			h.updates.drain = now
		} else {
			h.updates.drain = time.Time{}
			h.updates.observed = activity{}
		}
		return nil
	}
	end := deadline(q)
	if end.IsZero() {
		return errors.New("invalid release deadline")
	}
	var state rooms.Activity
	var err error
	if now.Before(end) {
		state, err = inspect(h.dir)
	}
	h.updates.mu.Lock()
	defer h.updates.mu.Unlock()
	if release.Text(q, "version") != v {
		return nil
	}
	a := h.currentActivity(state, err)
	h.updates.observed = a
	if now.Before(end) {
		if a.Unknown || a.Voice > 0 || a.Live > 0 || a.Transfers > 0 || (a.Online > 0 && end.Sub(now) <= 5*time.Minute) {
			h.updates.drain = time.Time{}
			return nil
		}
		if h.updates.drain.IsZero() {
			delay := 2 * time.Second
			if a.Online > 0 {
				delay = 12 * time.Second
			}
			h.updates.drain = now.Add(delay)
			return nil
		}
		if now.Before(h.updates.drain) {
			return nil
		}
	}
	trigger := "idle"
	if !now.Before(end) {
		trigger = "deadline"
	}
	if err := h.dispatch(v, trigger, now); err != nil {
		h.updates.drain = time.Time{}
		return err
	}
	return nil
}

func (h *hub) scheduleUpdates() {
	for {
		if err := h.consider(time.Now(), rooms.Inspect); err != nil {
			_ = release.Atomic(h.dir, "last-update", "更新排期失败，稍后重试")
		}
		time.Sleep(3 * time.Second)
	}
}
