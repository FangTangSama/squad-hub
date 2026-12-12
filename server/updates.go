package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"squadhub/internal/release"
	"strings"
	"time"
)

const installer = release.Installer

var tailHost = regexp.MustCompile(`^[a-zA-Z0-9.-]+\.ts\.net$`)
var loopHost = regexp.MustCompile(`^127\.0\.0\.1(:[0-9]+)?$`)

// Serve preserves the public host. Never use a submitted download URL.
func updateOrigin(r *http.Request) string {
	if tailHost.MatchString(r.Host) {
		return "https://" + r.Host
	}
	if loopHost.MatchString(r.Host) {
		if host := r.Header.Get("X-Forwarded-Host"); tailHost.MatchString(host) {
			return "https://" + host
		}
		return "http://" + r.Host
	}
	return ""
}

func (h *hub) updateRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/maintenance", h.auth(h.maintenance))
	m.HandleFunc("POST /api/transfers/{id}", h.auth(h.fileState))
	m.HandleFunc("DELETE /api/transfers/{id}", h.auth(h.fileState))
	m.HandleFunc("GET /health/ready", func(w http.ResponseWriter, r *http.Request) {
		if err := h.db.PingContext(r.Context()); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		respond(w, map[string]string{"version": serverVersion})
	})
	m.HandleFunc("GET /api/admin/updates", h.auth(h.adminUpdate))
	m.HandleFunc("POST /api/admin/updates/{version}", h.publisherUpload)
	m.HandleFunc("POST /api/admin/updates/{version}/now", h.auth(h.adminUpdate))
	m.HandleFunc("GET /updates/latest.json", func(w http.ResponseWriter, r *http.Request) {
		if h.release == "" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		origin := updateOrigin(r)
		if origin == "" {
			http.Error(w, "invalid host", 400)
			return
		}
		sig, err := os.ReadFile(filepath.Join(h.release, installer+".sig"))
		info, fileErr := os.Stat(filepath.Join(h.release, installer))
		if err != nil || fileErr != nil || !info.Mode().IsRegular() || len(sig) == 0 {
			http.Error(w, "update unavailable", 503)
			return
		}
		item := map[string]string{"url": origin + "/updates/" + serverVersion + "/" + installer, "signature": strings.TrimSpace(string(sig))}
		respond(w, map[string]any{"version": serverVersion, "platforms": map[string]any{"windows-x86_64": item}})
	})
	m.HandleFunc("GET /updates/{version}/"+installer, func(w http.ResponseWriter, r *http.Request) {
		if h.release == "" || r.PathValue("version") != serverVersion || updateOrigin(r) == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeFile(w, r, filepath.Join(h.release, installer))
	})
	m.HandleFunc("/updates/", http.NotFound)
}

func (h *hub) maintenance(w http.ResponseWriter, r *http.Request, user string) {
	h.updates.mu.Lock()
	defer h.updates.mu.Unlock()
	dir := filepath.Join(h.dir, "queued")
	v := release.Text(dir, "version")
	if v == "" {
		dir = filepath.Join(h.dir, "pending")
		v = release.Text(dir, "version")
	}
	info := map[string]any{"boot": h.boot, "current": serverVersion, "pending": v, "now": time.Now().UnixMilli()}
	if end := deadline(dir); v != "" && !end.IsZero() {
		info["applying"] = filepath.Base(dir) == "pending"
		info["deadline"] = end.UnixMilli()
		if !h.updates.drain.IsZero() {
			info["installAt"] = h.updates.drain.UnixMilli()
		}
	}
	if r.URL.Path == "/api/admin/updates" && user == h.Owner {
		info["allowDuringVoice"] = true
		info["activity"] = h.updates.observed
		info["result"] = release.Text(h.dir, "last-update")
	}
	respond(w, info)
}

func (h *hub) adminUpdate(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	defer h.channels.Unlock()
	if user != h.Owner || user == "" {
		http.Error(w, "仅限房主", 403)
		return
	}
	if h.release == "" || updateOrigin(r) == "" {
		http.Error(w, "需要由启动器管理的小队服务", 503)
		return
	}
	queued := filepath.Join(h.dir, "queued")
	v := r.PathValue("version")
	if r.Method == http.MethodGet {
		h.maintenance(w, r, user)
		return
	}
	if !release.Newer(v, serverVersion) {
		http.Error(w, "版本号必须递增", 409)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/now") {
		h.updates.mu.Lock()
		defer h.updates.mu.Unlock()
		if release.Text(queued, "version") != v {
			http.Error(w, "待安装版本已变化", 409)
			return
		}
		if err := h.dispatch(v, "owner", time.Now()); err != nil {
			http.Error(w, "无法安排更新", 503)
			return
		}
	} else {
		http.Error(w, "仅限发布者", 403)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func (h *hub) publisherUpload(w http.ResponseWriter, r *http.Request) {
	if !h.authorizedPublisher(r) {
		http.Error(w, "仅限已绑定的发布者", 403)
		return
	}
	if h.release == "" || updateOrigin(r) == "" {
		http.Error(w, "需要由启动器管理的小队服务", 503)
		return
	}
	v := r.PathValue("version")
	if !release.Newer(v, serverVersion) {
		http.Error(w, "版本号必须递增", 409)
		return
	}
	queued := filepath.Join(h.dir, "queued")
	if !h.updates.publish.TryLock() {
		http.Error(w, "已有上传任务", 409)
		return
	}
	defer h.updates.publish.Unlock()
	for _, dir := range []string{queued, filepath.Join(h.dir, "pending")} {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			http.Error(w, "已有待安装版本", 409)
			return
		}
	}
	if r.ContentLength > release.MaxBytes {
		http.Error(w, "发布包过大", 413)
		return
	}
	if err := release.Queue(h.dir, v, r.Header.Get("X-SHA256"), r.Body); err != nil {
		http.Error(w, "发布包校验或暂存失败", 400)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}
