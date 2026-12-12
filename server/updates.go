package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"squadhub/internal/release"
	"strings"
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
	m.HandleFunc("GET /health/ready", func(w http.ResponseWriter, r *http.Request) {
		if err := h.db.PingContext(r.Context()); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		respond(w, map[string]string{"version": serverVersion})
	})
	m.HandleFunc("GET /api/admin/updates", h.auth(h.adminUpdate))
	m.HandleFunc("POST /api/admin/updates/{version}", h.auth(h.adminUpdate))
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

func (h *hub) adminUpdate(w http.ResponseWriter, r *http.Request, user string) {
	if user != h.Owner || user == "" {
		http.Error(w, "仅限房主", 403)
		return
	}
	if h.release == "" || updateOrigin(r) == "" {
		http.Error(w, "需要由启动器管理的小队服务", 503)
		return
	}
	pending := filepath.Join(h.dir, "pending")
	v := r.PathValue("version")
	if r.Method == http.MethodGet {
		respond(w, map[string]string{"current": serverVersion, "pending": release.Text(pending, "version"), "result": release.Text(h.dir, "last-update")})
		return
	}
	if !release.Newer(v, serverVersion) {
		http.Error(w, "版本号必须递增", 409)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/now") {
		if release.Text(pending, "version") != v {
			http.Error(w, "待安装版本已变化", 409)
			return
		}
		if err := release.Atomic(pending, "force", v); err != nil {
			http.Error(w, "无法安排更新", 503)
			return
		}
	} else {
		if _, err := os.Stat(pending); !os.IsNotExist(err) {
			http.Error(w, "已有待安装版本", 409)
			return
		}
		if r.ContentLength > release.MaxBytes {
			http.Error(w, "发布包过大", 413)
			return
		}
		if err := release.Queue(h.dir, v, r.Header.Get("X-SHA256"), r.Body); err != nil {
			if _, e := os.Stat(pending); e == nil {
				http.Error(w, "已有待安装版本", 409)
				return
			}
			http.Error(w, "发布包校验或暂存失败", 400)
			return
		}
	}
	w.WriteHeader(http.StatusAccepted)
}
