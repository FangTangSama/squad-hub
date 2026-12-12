package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"sync"
	"time"
)

// Read the local node's existing Tailscale status. Never probe peers or include
// device names, node IDs, endpoints or IP addresses in a client response.
func tailStatus() []byte {
	for _, path := range []string{
		"/opt/homebrew/bin/tailscale",
		"/usr/local/bin/tailscale",
		"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
	} {
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			data, err := exec.CommandContext(ctx, path, "status", "--json").Output()
			if err == nil {
				return data
			}
			break
		}
	}
	return nil
}

func peerPaths(raw []byte) map[netip.Addr]string {
	var status struct {
		BackendState string
		Peer         map[string]struct {
			Active, Online            bool
			TailscaleIPs              []netip.Addr
			CurAddr, Relay, PeerRelay string
		}
	}
	if json.Unmarshal(raw, &status) != nil || status.BackendState != "Running" {
		return nil
	}
	paths := make(map[netip.Addr]string)
	for _, peer := range status.Peer {
		if !peer.Active || !peer.Online {
			continue
		}
		// Relay is also populated for direct peers. Match the Tailscale CLI's
		// active-path precedence instead of guessing based on latency or ICE.
		var path string
		switch {
		case peer.CurAddr != "":
			path = "direct"
		case peer.PeerRelay != "" || peer.Relay != "":
			path = "relay"
		default:
			continue
		}
		for _, ip := range peer.TailscaleIPs {
			paths[ip.Unmap()] = path
		}
	}
	return paths
}

type memberPath struct {
	path string
	seen time.Time
}

func connectionPaths(read func() []byte, now func() time.Time) memberHandler {
	var mu sync.Mutex
	var next time.Time
	var peers map[netip.Addr]string
	members := make(map[string]memberPath)
	return func(w http.ResponseWriter, r *http.Request, user string) {
		// The hub listens on loopback. Tailscale Serve replaces X-Forwarded-For
		// with a single source IP. Never use this hint for access control.
		ip, err := netip.ParseAddr(r.Header.Get("X-Forwarded-For"))
		out := make(map[string]string)
		if err != nil || !tailHost.MatchString(r.Header.Get("X-Forwarded-Host")) ||
			r.Header.Get("X-Forwarded-Proto") != "https" || r.Header.Get("Tailscale-Funnel-Request") != "" {
			respond(w, out)
			return
		}
		mu.Lock()
		t := now()
		if !t.Before(next) {
			peers = peerPaths(read())
			next = t.Add(10 * time.Second)
			if peers == nil {
				clear(members)
			}
		}
		members[user] = memberPath{peers[ip.Unmap()], t}
		for name, member := range members {
			if t.Sub(member.seen) >= 45*time.Second || member.path == "" {
				delete(members, name)
			} else {
				out[name] = member.path
			}
		}
		mu.Unlock()
		respond(w, out)
	}
}
