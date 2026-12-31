package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

//go:embed all:web
var frontend embed.FS
var b64 = base64.RawURLEncoding

var serverVersion = "0.8.0"

const minClient = "0.4.0"

const (
	defaultMemberLimit   = 8
	maxRegisteredMembers = 16
)

func validateMemberLimit(limit int) error {
	if limit < defaultMemberLimit || limit > maxRegisteredMembers {
		return fmt.Errorf("MemberLimit must be between %d and %d", defaultMemberLimit, maxRegisteredMembers)
	}
	return nil
}

type config struct {
	Key, Secret, Storage, Volume string
	Owner                        string
	Members                      map[string]string
	Overload                     overloadConfig `json:"Overload,omitempty"`
	MemberLimit                  int            `json:"MemberLimit,omitempty"`
	MediaCacheGiB                int            `json:"MediaCacheGiB,omitempty"`
}
type hub struct {
	config
	dir             string
	release         string
	db              *sql.DB
	locks           [64]sync.Mutex
	cacheMu         sync.Mutex
	mediaCacheLimit int64
	channels        channelState
	roles           roleState
	membership      membership
	rtc             map[string]map[uint64]context.CancelFunc
	rtcID           uint64
	updates         rollout
	overload        overloadState
	boot            string
}

func random(n int) string {
	v := make([]byte, n)
	if _, err := rand.Read(v); err != nil {
		panic(err)
	}
	return b64.EncodeToString(v)
}
func mac(key, msg string) string {
	h := hmac.New(sha256.New, []byte(key))
	h.Write([]byte(msg))
	return b64.EncodeToString(h.Sum(nil))
}
func exclusive(name string, data []byte) error {
	f, e := os.OpenFile(name, os.O_EXCL|os.O_WRONLY|os.O_CREATE, 0600)
	if e != nil {
		return e
	}
	_, e = f.Write(data)
	return errors.Join(e, f.Close())
}
func initHub(dir, storage, members, ip string) error {
	return initHubWithLimit(dir, storage, members, ip, defaultMemberLimit)
}
func initHubWithLimit(dir, storage, members, ip string, memberLimit int) error {
	if err := validateMemberLimit(memberLimit); err != nil {
		return err
	}
	ip4 := net.ParseIP(ip).To4()
	if ip4 == nil || !(ip == "127.0.0.1" || ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127) {
		return errors.New("use the Mac's Tailscale IPv4 or 127.0.0.1")
	}
	root, e := filepath.Abs(storage)
	if e != nil {
		return e
	}
	c := config{Key: random(15), Secret: random(42), Storage: root, Volume: random(24), Members: map[string]string{}}
	if memberLimit != defaultMemberLimit {
		c.MemberLimit = memberLimit
	}
	for _, name := range strings.Split(members, ",") {
		if len(c.Members) >= memberLimit {
			return fmt.Errorf("registration limit is %d members", memberLimit)
		}
		name = strings.TrimSpace(name)
		if name == "" || len(name) > 64 || c.Members[name] != "" || strings.ContainsAny(name, "\n\r\t") {
			return errors.New("set distinct comma-separated names")
		}
		if len(c.Members) == 0 {
			c.Owner = name
		}
		c.Members[name] = random(32)
	}
	if e = os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	for _, file := range []string{"hub.json", "livekit.yaml"} {
		if _, err := os.Stat(filepath.Join(dir, file)); !os.IsNotExist(err) {
			return fmt.Errorf("%s already exists or inaccessible, refusing to overwrite", file)
		}
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	if err := exclusive(filepath.Join(root, ".squadhub-volume"), []byte(c.Volume)); err != nil {
		return err
	}
	yaml := fmt.Sprintf("port: 7880\nbind_addresses: [\"127.0.0.1\"]\nrtc:\n  use_external_ip: false\n  node_ip: %s\n  udp_port: 7882\n  tcp_port: 7881\n  ips:\n    includes: [\"%s/32\"]\n  enable_loopback_candidate: %t\nkeys:\n  \"%s\": \"%s\"\n", ip, ip, ip == "127.0.0.1", c.Key, c.Secret)
	if e = exclusive(filepath.Join(dir, "livekit.yaml"), []byte(yaml)); e != nil {
		return e
	}
	data, _ := json.MarshalIndent(c, "", "  ")
	return exclusive(filepath.Join(dir, "hub.json"), data)
}
func loadHub(dir string) (*hub, error) {
	data, e := os.ReadFile(filepath.Join(dir, "hub.json"))
	if e != nil {
		return nil, e
	}
	h := &hub{dir: dir, boot: random(12)}
	if e = json.Unmarshal(data, &h.config); e != nil {
		return nil, e
	}
	if len(h.Secret) < 32 || len(h.Key) < 8 || len(h.Volume) < 16 || len(h.Members) == 0 {
		return nil, errors.New("invalid config")
	}
	if err := h.Overload.validate(); err != nil {
		return nil, err
	}
	if h.MemberLimit == 0 {
		h.MemberLimit = defaultMemberLimit
	}
	if err := validateMemberLimit(h.MemberLimit); err != nil {
		return nil, err
	}
	if h.MediaCacheGiB < 0 || h.MediaCacheGiB > maxMediaCacheGiB {
		return nil, errors.New("invalid MediaCacheGiB")
	}
	if h.MediaCacheGiB == 0 {
		h.mediaCacheLimit = defaultMediaCacheLimit
	} else {
		h.mediaCacheLimit = int64(h.MediaCacheGiB) << 30
	}
	for _, key := range h.Members {
		if len(key) < 32 {
			return nil, errors.New("invalid member key")
		}
	}
	h.db, e = sql.Open("sqlite", filepath.Join(dir, "hub.db"))
	if e != nil {
		return nil, e
	}
	h.db.SetMaxOpenConns(1)
	_, e = h.db.Exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, name TEXT, bytes INTEGER, sha TEXT, ready INTEGER DEFAULT 0, created INTEGER); CREATE INDEX IF NOT EXISTS files_inventory ON files(ready)")
	if e == nil {
		e = h.initChannels()
	}
	if e == nil {
		e = h.initMediaCache()
	}
	if e == nil {
		e = h.initSoundboard()
	}
	if e == nil {
		e = h.loadMembers()
	}
	if e == nil && len(h.Members) > h.MemberLimit {
		e = fmt.Errorf("active roster has %d members, exceeding configured MemberLimit %d", len(h.Members), h.MemberLimit)
	}
	if e == nil {
		e = h.loadRoles()
	}
	if e == nil && h.Members[h.Owner] == "" {
		e = errors.New("no active owner")
	}
	if e != nil {
		h.db.Close()
		return nil, e
	}
	return h, nil
}
func (h *hub) available() bool {
	v, e := os.ReadFile(filepath.Join(h.Storage, ".squadhub-volume"))
	return e == nil && string(v) == h.Volume
}
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

type roomRole int

const (
	speaker roomRole = iota
	audience
	signalling
)

func (h *hub) token(user, room string, role roomRole) string {
	now := time.Now().Unix()
	grant := map[string]any{"room": room, "roomJoin": true, "canPublish": role == speaker, "canSubscribe": role != signalling, "canPublishData": role != audience, "canUpdateOwnMetadata": role == signalling}
	if role == speaker {
		if h.Overload.Mode == "protect" && h.overload.blocked(time.Now()) {
			grant["canPublishSources"] = []string{"microphone", "screen_share_audio"}
		} else {
			grant["canPublishSources"] = []string{"microphone", "screen_share", "screen_share_audio", "camera"}
		}
	}
	body, _ := json.Marshal(map[string]any{"iss": h.Key, "epoch": h.voiceEpoch(h.Members[user]), "sub": user, "name": user, "nbf": now - 10, "exp": now + 600, "video": grant})
	unsigned := b64.EncodeToString([]byte("{\"alg\":\"HS256\",\"typ\":\"JWT\"}")) + "." + b64.EncodeToString(body)
	return unsigned + "." + mac(h.Secret, unsigned)
}

type memberHandler func(http.ResponseWriter, *http.Request, string)

func (h *hub) auth(fn memberHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var username string
		h.channels.Lock()
		for name, key := range h.Members {
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+key)) == 1 {
				username = name
			}
		}
		h.channels.Unlock()
		if username == "" {
			http.Error(w, "成员密钥无效", 401)
			return
		}
		fn(w, r, username)
	}
}
func (h *hub) routes() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("POST /api/join", h.auth(func(w http.ResponseWriter, r *http.Request, user string) {
		h.channels.Lock()
		defer h.channels.Unlock()
		if !h.requestKey(r, user) {
			http.Error(w, "成员密钥无效", 401)
			return
		}
		names := h.memberNames()
		respond(w, map[string]any{"serverVersion": serverVersion, "boot": h.boot, "minClient": minClient, "user": user, "members": names, "token": h.token(user, "squad", speaker),
			"busToken": h.token(user, "squad-files", signalling), "owner": user == h.Owner, "storage": h.available()})
	}))
	m.HandleFunc("GET /api/offline-inventory", h.auth(h.offlineInventory))
	m.HandleFunc("GET /api/storage-status", h.auth(h.storageStatus))
	m.HandleFunc("POST /api/members", h.auth(h.manageMember))
	m.HandleFunc("GET /api/game-status", h.auth(h.readGameStatus))
	m.HandleFunc("POST /api/game-status", h.auth(h.updateGameStatus))
	m.HandleFunc("POST /api/profile/nickname", h.auth(h.changeNickname))
	m.HandleFunc("POST /api/profile/avatar", h.auth(h.changeAvatar))
	m.HandleFunc("DELETE /api/profile/avatar", h.auth(h.changeAvatar))
	m.HandleFunc("GET /api/profile/avatar/{member}/{revision}", h.auth(h.readAvatar))
	m.HandleFunc("GET /api/overload", h.auth(h.overloadStatus))
	m.HandleFunc("POST /api/roles", h.auth(h.setRole))
	h.channelRoutes(m)
	h.soundboardRoutes(m)
	h.updateRoutes(m)
	m.HandleFunc("GET /api/connections", h.auth(connectionPaths(tailStatus, time.Now)))
	m.HandleFunc("GET /api/files", h.auth(h.list))
	m.HandleFunc("POST /api/files", h.fileRequest(h.auth(h.create)))
	m.HandleFunc("HEAD /api/files/{id}", h.auth(h.transfer))
	m.HandleFunc("PATCH /api/files/{id}", h.fileRequest(h.auth(h.transfer)))
	m.HandleFunc("POST /api/files/{id}/ticket", h.auth(h.ticket))
	m.HandleFunc("POST /api/files/{id}/prefix", h.fileRequest(h.auth(h.prefix)))
	m.HandleFunc("GET /media/{id}", h.fileRequest(h.media))
	up, _ := url.Parse("http://127.0.0.1:7880")
	proxy := httputil.NewSingleHostReverseProxy(up)
	m.Handle("/rtc", h.guardRTC(proxy))
	m.Handle("/rtc/", h.guardRTC(proxy))
	web, _ := fs.Sub(frontend, "web")
	m.Handle("/", http.FileServerFS(web))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Frame-Options", "DENY")
		if h.release != "" && r.URL.Path != "/health/ready" {
			if _, err := os.Stat(filepath.Join(h.dir, "maintenance")); !os.IsNotExist(err) {
				http.Error(w, "服务更新中，请稍后重试", http.StatusServiceUnavailable)
				return
			}
			if !h.admit(w, r) {
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/media/") {
			o := r.Header.Get("Origin")
			if slices.Contains([]string{"tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://127.0.0.1:5173"}, o) {
				w.Header().Set("Access-Control-Allow-Origin", o)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, If-None-Match, Tus-Resumable, Upload-Length, Upload-Metadata, Upload-Offset, Range")
				w.Header().Set("Access-Control-Expose-Headers", "ETag, Location, Upload-Offset, Upload-Length, Tus-Resumable, Content-Range")
			}
			if r.Method == "OPTIONS" {
				w.Header().Set("Tus-Version", "1.0.0")
				w.Header().Set("Tus-Extension", "creation")
				w.WriteHeader(204)
				return
			}
		}
		m.ServeHTTP(w, r)
	})
}
func main() {
	dir := flag.String("data", "data", "private config and database directory")
	release := flag.String("release", "", "version directory selected by the launcher")
	initNames := flag.String("init", "", "create config with comma-separated member names")
	memberLimit := flag.Int("member-limit", defaultMemberLimit, "set registration limit with -init only; runtime reads MemberLimit from hub.json")
	ip := flag.String("ip", "127.0.0.1", "Mac Tailscale IPv4 for LiveKit ICE")
	storage := flag.String("storage", "", "path on mounted volume for files")
	addr := flag.String("listen", "127.0.0.1:7460", "loopback HTTP address behind Tailscale Serve")
	flag.Parse()
	if *initNames != "" {
		if *storage == "" {
			*storage = filepath.Join(*dir, "storage")
		}
		if e := initHubWithLimit(*dir, *storage, *initNames, *ip, *memberLimit); e != nil {
			log.Fatal(e)
		}
		log.Print("Created private hub.json and livekit.yaml. Give each person only their own member key.")
		return
	}
	if *memberLimit != defaultMemberLimit {
		log.Fatal("-member-limit requires -init; update MemberLimit in hub.json for an existing installation")
	}
	host, _, err := net.SplitHostPort(*addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		log.Fatal("listen on loopback only")
	}
	h, e := loadHub(*dir)
	if e != nil {
		log.Fatal(e)
	}
	defer h.db.Close()
	h.release = *release
	if h.release != "" {
		go h.scheduleUpdates()
	}
	if h.Overload.enabled() {
		go h.monitorOverload()
	}
	go runDailyBackups(h.dir)
	srv := http.Server{Addr: *addr, Handler: h.routes(), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 16 << 10}
	log.Printf("SquadHub at http://%s, storage ready: %t", *addr, h.available())
	log.Fatal(srv.ListenAndServe())
}
