package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const installer = "SquadHub-setup.exe"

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
