package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"squadhub/internal/rooms"
)

// A short, authenticated long poll updates the sidebar even outside voice.
// Serialize permission checks with mutations. Never hold the lock while waiting.
type channelState struct {
	sync.Mutex
	revision       string
	wake           chan struct{}
	moves          map[string]voiceMove
	direct         map[string]directVersion
	participantSID func(string, string, string) (string, error)
	gameSessions   func(string, string) (map[string]string, error)
	gameStatus     map[string]gameState
}

func (s *channelState) changed() {
	if s.wake != nil {
		close(s.wake)
	}
	s.wake = make(chan struct{})
	s.revision = random(12)
}

type accessRule struct {
	Private   bool     `json:"private"`
	Members   []string `json:"members,omitempty"`
	Listeners []string `json:"listeners,omitempty"`
}
type channel struct {
	accessRule
	Direct      string   `json:"direct,omitempty"`
	ListenOnly  bool     `json:"listenOnly"`
	ID          string   `json:"id"`
	Kind        string   `json:"kind"`
	Name        string   `json:"name"`
	Version     int      `json:"version"`
	Change      int64    `json:"change"`
	Last        int64    `json:"last"`
	Mentionable []string `json:"mentionable,omitempty"`
	LastMention int64    `json:"lastMention,omitempty"`
}

func (h *hub) initChannels() error {
	h.channels.changed()
	h.channels.participantSID = rooms.ParticipantSID
	h.channels.gameSessions = rooms.ParticipantSIDs
	_, err := h.db.Exec(`
 CREATE TABLE IF NOT EXISTS channels (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
 access TEXT NOT NULL DEFAULT '*', version INTEGER NOT NULL DEFAULT 1,
 changes INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS direct_dialogs (
 id TEXT PRIMARY KEY, first TEXT NOT NULL, second TEXT NOT NULL,
 changes INTEGER NOT NULL DEFAULT 0, UNIQUE(first,second));
 CREATE INDEX IF NOT EXISTS direct_by_second ON direct_dialogs(second);
 CREATE TABLE IF NOT EXISTS member_nicknames (member TEXT PRIMARY KEY, name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS member_avatars (member TEXT PRIMARY KEY, revision TEXT NOT NULL, image BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, author TEXT NOT NULL,
 body TEXT NOT NULL, created INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0,
 reply INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS by_channel ON messages(channel,id);
 CREATE TABLE IF NOT EXISTS chat_media (
 message INTEGER PRIMARY KEY, object TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
 mime TEXT NOT NULL, bytes INTEGER NOT NULL,
 expired INTEGER NOT NULL DEFAULT 0, poster TEXT NOT NULL DEFAULT '',
 poster_bytes INTEGER NOT NULL DEFAULT 0, duration INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS mentions (
 message INTEGER NOT NULL, pos INTEGER NOT NULL, target TEXT NOT NULL, channel TEXT NOT NULL,
 PRIMARY KEY(message,pos));
 CREATE INDEX IF NOT EXISTS by_mentioned ON mentions(channel,target,message);
 CREATE TABLE IF NOT EXISTS reactions (
 message INTEGER NOT NULL, author TEXT NOT NULL, emoji TEXT NOT NULL,
 PRIMARY KEY(message,author,emoji));
 INSERT OR IGNORE INTO channels(id,kind,name) VALUES
 ('general','text','综合聊天'),('team','text','开黑组队'),
 ('lobby','voice','小队大厅'),('ranked','voice','排位车队'),('chill','voice','休闲区');
 `)
	return err
}

func (h *hub) channelRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/channels", h.auth(h.directory))
	m.HandleFunc("POST /api/direct", h.auth(h.startDirect))
	for _, pattern := range []string{"POST /api/channels", "PATCH /api/channels/{channel}", "DELETE /api/channels/{channel}"} {
		m.HandleFunc(pattern, h.auth(h.manageChannel))
	}
	m.HandleFunc("POST /api/channels/{channel}/move", h.auth(h.moveMember))
	m.HandleFunc("POST /api/channels/{channel}/join", h.auth(h.voiceToken))
	m.HandleFunc("POST /api/channels/{channel}/messages/search", h.auth(h.searchMessages))
	m.HandleFunc("POST /api/channels/{channel}/messages/media", h.fileRequest(h.auth(h.uploadChatMedia)))
	m.HandleFunc("GET /api/channels/{channel}/messages/{message}/media", h.fileRequest(h.auth(h.readChatMedia)))
	m.HandleFunc("GET /api/channels/{channel}/messages/{message}/poster", h.fileRequest(h.auth(h.readChatPoster)))
	for _, pattern := range []string{"GET /api/channels/{channel}/messages", "POST /api/channels/{channel}/messages",
		"PATCH /api/channels/{channel}/messages/{message}", "DELETE /api/channels/{channel}/messages/{message}",
		"POST /api/channels/{channel}/messages/{message}/react"} {
		m.HandleFunc(pattern, h.auth(h.chat))
	}
}

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "请求格式无效", 400)
		return false
	}
	return true
}

const channelFields = `SELECT id,kind,name,access,version,changes,
 COALESCE((SELECT max(m.id) FROM messages m WHERE m.channel=c.id),0),
 COALESCE((SELECT max(message) FROM mentions WHERE channel=c.id AND target=?),0)
 FROM channels c WHERE archived=0`

func readChannel(row interface{ Scan(...any) error }) (channel, error) {
	var c channel
	var access string
	err := row.Scan(&c.ID, &c.Kind, &c.Name, &access, &c.Version, &c.Change, &c.Last, &c.LastMention)
	if err == nil && access != "*" {
		if strings.HasPrefix(access, "[") {
			c.Private = true
			err = json.Unmarshal([]byte(access), &c.Members)
		} else {
			err = json.Unmarshal([]byte(access), &c.accessRule)
		}
	}
	return c, err
}
func (h *hub) allowed(c channel, user string) bool {
	if c.Direct != "" {
		return slices.Contains(c.Members, user)
	}
	return !c.Private || user == h.Owner || slices.Contains(c.Members, user)
}
func (h *hub) permitted(w http.ResponseWriter, r *http.Request, user, kind string) (channel, bool) {
	id := r.PathValue("channel")
	if strings.HasPrefix(id, "dm-") {
		if kind != "text" {
			http.NotFound(w, r)
			return channel{}, false
		}
		if !h.requestKey(r, user) {
			http.Error(w, "成员密钥无效", 401)
			return channel{}, false
		}
		c, e := readDirect(h.db.QueryRow(directFields+" AND d.id=?", user, id), user)
		if e != nil || !h.allowed(c, user) {
			http.NotFound(w, r)
			return channel{}, false
		}
		return c, true
	}
	c, e := readChannel(h.db.QueryRow(channelFields+" AND id=?", user, id))
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		http.Error(w, "读取频道失败", 500)
		return c, false
	}
	if e != nil || (kind != "" && c.Kind != kind) || !h.allowed(c, user) {
		http.Error(w, "频道不存在或没有访问权限", 404)
		return c, false
	}
	return c, true
}
func (h *hub) directory(w http.ResponseWriter, r *http.Request, user string) {
	// Keep idle 204 polls bodyless for older clients.
	w.Header().Set("X-SquadHub-Version", serverVersion)
	s := &h.channels
	s.Lock()
	if r.URL.Query().Get("since") == s.revisionFor(user) {
		wake, direct := s.wake, s.direct[user].wake
		s.Unlock()
		select {
		case <-wake:
		case <-direct:
		case <-r.Context().Done():
			return
		case <-time.After(22 * time.Second):
			w.WriteHeader(204)
			return
		}
		s.Lock()
	}
	defer s.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	rows, e := h.db.Query(channelFields+" ORDER BY c.rowid", user)
	if e != nil {
		http.Error(w, "读取频道列表失败", 500)
		return
	}
	defer rows.Close()
	list := []channel{}
	for rows.Next() {
		c, e := readChannel(rows)
		if e != nil {
			http.Error(w, "读取频道失败", 500)
			return
		}
		if !h.allowed(c, user) {
			continue
		}
		if c.Kind == "text" {
			c.Mentionable = h.mentionable(c, user)
		}
		if user != h.Owner {
			c.ListenOnly = slices.Contains(c.Listeners, user)
			if !h.manager(user) || c.ListenOnly {
				c.Members = nil
				c.Listeners = nil
			}
		}
		list = append(list, c)
	}
	if rows.Err() != nil {
		http.Error(w, "读取频道失败", 500)
		return
	}
	rows.Close()
	directChannels, e := h.listDirect(user)
	if e != nil {
		http.Error(w, "读取私聊列表失败", 500)
		return
	}
	list = append(list, directChannels...)
	avatars, e := h.avatarVersions()
	if e != nil {
		http.Error(w, "读取头像列表失败", 503)
		return
	}
	nicknames, e := h.nicknames()
	if e != nil {
		http.Error(w, "读取昵称列表失败", 503)
		return
	}
	result := map[string]any{"nicknames": nicknames, "avatars": avatars, "serverVersion": serverVersion, "revision": s.revisionFor(user), "channels": list, "roles": h.roleView(user), "roster": h.memberNames()}
	if m, ok := h.pendingMove(user); ok {
		result["move"] = m
	}
	respond(w, result)
}

func voiceRoom(c channel) string {
	if c.ID == "lobby" {
		return "squad"
	}
	return fmt.Sprintf("voice-%s-%d", c.ID, c.Version)
}

func (h *hub) voiceToken(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	c, ok := h.permitted(w, r, user, "voice")
	if !ok {
		return
	}
	if r.URL.Query().Has("move") {
		m, ok := h.pendingMove(user)
		if !ok || m.ID != r.URL.Query().Get("move") || m.Destination != c.ID {
			http.Error(w, "移动请求已失效", 409)
			return
		}
	}
	delete(h.channels.moves, user)
	// Never reuse a media room after a permissions change. A previously
	// issued JWT cannot enter the next generation, even before it expires.
	name := voiceRoom(c)
	role := speaker
	if user != h.Owner && slices.Contains(c.Listeners, user) {
		role = audience
	}
	respond(w, map[string]any{"token": h.token(user, name, role), "version": c.Version, "listenOnly": role == audience})
}

func (h *hub) manageChannel(w http.ResponseWriter, r *http.Request, user string) {

	var in struct {
		Kind      string   `json:"kind"`
		Name      string   `json:"name"`
		Private   bool     `json:"private"`
		Members   []string `json:"members"`
		Listeners []string `json:"listeners"`
		Version   int      `json:"version"`
	}
	if r.Method != "DELETE" && !decode(w, r, &in) {
		return
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.manager(user) {
		http.Error(w, "没有频道管理权限", 403)
		return
	}
	id := r.PathValue("channel")
	if id == "lobby" || id == "general" {
		http.Error(w, "默认频道需要保留", 403)
		return
	}
	var c channel
	if id != "" {
		var ok bool
		c, ok = h.permitted(w, r, user, "")
		if !ok {
			return
		}
		if user != h.Owner && slices.Contains(c.Listeners, user) {
			http.Error(w, "听众不能编辑本频道", 403)
			return
		}
		if r.Method == "DELETE" {
			if _, e := h.db.Exec("UPDATE channels SET archived=1 WHERE id=?", id); e != nil {
				http.Error(w, "归档失败", 500)
				return
			}
			h.channels.changed()
			w.WriteHeader(204)
			return
		}
		if c.Version != in.Version || in.Kind != c.Kind {
			http.Error(w, "频道已更新，请重新打开设置", 409)
			return
		}
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 24 || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 ||
		(in.Kind != "voice" && in.Kind != "text") {
		http.Error(w, "频道名称需要 1 至 24 个字符", 400)
		return
	}
	rule := accessRule{Private: in.Private}
	if in.Private {
		members := []string{}
		for _, n := range in.Members {
			if h.Members[n] == "" {
				http.Error(w, "成员不存在", 400)
				return
			}
			if n != h.Owner && !slices.Contains(members, n) {
				members = append(members, n)
			}
		}
		slices.Sort(members)
		if user != h.Owner && !slices.Contains(members, user) {
			members = append(members, user)
		}
		rule.Members = members
	}
	for _, n := range in.Listeners {
		if in.Kind != "voice" || n == user || n == h.Owner || h.Members[n] == "" || (in.Private && !slices.Contains(rule.Members, n)) {
			http.Error(w, "无效的听众名单", 400)
			return
		}
		if !slices.Contains(rule.Listeners, n) {
			rule.Listeners = append(rule.Listeners, n)
		}
	}
	data, _ := json.Marshal(rule)
	access := string(data)
	var count int
	if e := h.db.QueryRow("SELECT count(*) FROM channels WHERE archived=0 AND kind=? AND name=? COLLATE NOCASE AND id<>?", in.Kind, in.Name, id).Scan(&count); e != nil {
		http.Error(w, "读取频道失败", 500)
		return
	}
	if count > 0 {
		http.Error(w, "已有同名频道", 409)
		return
	}
	var e error
	if id == "" {
		id = random(12)
		_, e = h.db.Exec("INSERT INTO channels(id,kind,name,access) VALUES (?,?,?,?)", id, in.Kind, in.Name, access)
	} else {
		_, e = h.db.Exec("UPDATE channels SET name=?,access=?,version=version+1 WHERE id=?", in.Name, access, id)
	}
	if e != nil {
		http.Error(w, "保存频道失败", 500)
		return
	}
	h.channels.changed()
	respond(w, map[string]string{"id": id})
}
