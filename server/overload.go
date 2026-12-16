package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"squadhub/internal/rooms"
)

const (
	overloadEvery = 5 * time.Second
	overloadFresh = 12 * time.Second
	shedInterval  = 30 * time.Second
)

type overloadConfig struct {
	Mode                             string
	MetricsPort                      int
	RecoverMbps, WarnMbps, LimitMbps float64
	// Optional process CPU cores, not total machine utilization.
	RecoverCPUCores, WarnCPUCores, LimitCPUCores float64
}

func orderedThresholds(low, warn, high float64) bool {
	return !math.IsInf(high, 0) && low > 0 && low < warn && warn < high
}
func (c overloadConfig) validate() error {
	if c.Mode == "" || c.Mode == "off" {
		return nil
	}
	if (c.Mode != "observe" && c.Mode != "protect") || c.MetricsPort < 1024 || c.MetricsPort > 65535 ||
		!orderedThresholds(c.RecoverMbps, c.WarnMbps, c.LimitMbps) {
		return errors.New("Overload requires mode observe/protect, a loopback MetricsPort, and ordered positive Mbps thresholds")
	}
	if (c.RecoverCPUCores != 0 || c.WarnCPUCores != 0 || c.LimitCPUCores != 0) &&
		!orderedThresholds(c.RecoverCPUCores, c.WarnCPUCores, c.LimitCPUCores) {
		return errors.New("Overload CPU thresholds must all be zero or ordered positive core counts")
	}
	return nil
}
func (c overloadConfig) enabled() bool { return c.Mode == "observe" || c.Mode == "protect" }

type metricCounters struct{ boot, bytes, cpu float64 }

// The LiveKit v1.14 Prometheus stream uses direction and transmission labels.
// Sum initial and retransmitted outgoing RTP and require one unambiguous node.
func parseOverloadMetrics(r io.Reader) (metricCounters, error) {
	var m metricCounters
	var bytesOK, cpuOK, bootOK, counter bool
	var node string
	seen := map[string]bool{}
	reader := bufio.NewScanner(io.LimitReader(r, 2<<20))
	reader.Buffer(make([]byte, 2048), 32<<10)
	for reader.Scan() {
		line := reader.Text()
		fields := strings.Fields(line)
		if len(fields) == 4 && fields[0] == "#" && fields[1] == "TYPE" && fields[2] == "livekit_packet_bytes" {
			counter = fields[3] == "counter"
		}
		if len(fields) != 2 {
			continue
		}
		name := fields[0]
		switch {
		case name == "process_start_time_seconds" || name == "process_cpu_seconds_total" ||
			(strings.HasPrefix(name, "livekit_packet_bytes{") && strings.Contains(name, `direction="outgoing"`)):
			v, e := strconv.ParseFloat(fields[1], 64)
			if e != nil || v < 0 || math.IsNaN(v) || math.IsInf(v, 0) || seen[name] {
				return m, errors.New("ambiguous metrics")
			}
			seen[name] = true
			if name == "process_start_time_seconds" {
				m.boot, bootOK = v, v > 0
			}
			if name == "process_cpu_seconds_total" {
				m.cpu, cpuOK = v, true
			}
			if strings.HasPrefix(name, "livekit_packet_bytes{") {
				_, tail, ok := strings.Cut(name, `node_id="`)
				id, _, end := strings.Cut(tail, `"`)
				if !ok || !end || id == "" || (node != "" && id != node) {
					return m, errors.New("unknown metrics node")
				}
				node = id
				m.bytes += v
				bytesOK = true
			}
		}
	}
	if e := reader.Err(); e != nil {
		return m, e
	}
	if !bootOK || !bytesOK || !cpuOK || !counter || math.IsInf(m.bytes, 0) {
		return m, errors.New("media metrics incomplete")
	}
	return m, nil
}

var overloadHTTP = &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func scrapeOverload(port int) (metricCounters, error) {
	response, e := overloadHTTP.Get(fmt.Sprintf("http://127.0.0.1:%d/metrics", port))
	if e != nil {
		return metricCounters{}, e
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return metricCounters{}, errors.New("media metrics unavailable")
	}
	return parseOverloadMetrics(response.Body)
}

type overloadNotice struct {
	user, id string
	at       time.Time
}
type overloadState struct {
	mu              sync.Mutex
	last            metricCounters
	previous        time.Time
	good            bool
	phase           string
	high, warn, low int
	lastShed        time.Time
	notice          overloadNotice
	mbps, cpu       float64
}

func (s *overloadState) fresh(now time.Time) bool {
	return s.good && now.Sub(s.previous) <= overloadFresh && !now.Before(s.previous)
}
func (s *overloadState) blocked(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fresh(now) && s.phase == "video-limited"
}

// Observe three consecutive samples before warning, five before constraining
// new voice tokens, and eight before candidate video suppression. Recovery
// takes six consecutive samples below the lower threshold.
func (s *overloadState) sample(now time.Time, m metricCounters, err error, c overloadConfig) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	dt := now.Sub(s.previous)
	old := s.last
	s.good = err == nil && !s.previous.IsZero() && dt >= overloadEvery/2 && dt <= overloadFresh &&
		m.boot == old.boot && m.bytes >= old.bytes && m.cpu >= old.cpu
	if err != nil {
		s.previous = time.Time{}
	} else {
		s.previous = now
	}
	s.last = m
	if !s.good {
		s.high, s.warn, s.low = 0, 0, 0
		return false
	}
	s.mbps = (m.bytes - old.bytes) * 8 / dt.Seconds() / 1e6
	s.cpu = (m.cpu - old.cpu) / dt.Seconds()
	cpu := c.WarnCPUCores > 0
	if s.mbps >= c.LimitMbps || (cpu && s.cpu >= c.LimitCPUCores) {
		s.high++
	} else {
		s.high = 0
	}
	if s.mbps >= c.WarnMbps || (cpu && s.cpu >= c.WarnCPUCores) {
		s.warn++
	} else {
		s.warn = 0
	}
	if s.mbps <= c.RecoverMbps && (!cpu || s.cpu <= c.RecoverCPUCores) {
		s.low++
	} else {
		s.low = 0
	}
	if s.low >= 6 {
		s.phase = ""
	}
	if c.Mode == "protect" && s.high >= 5 {
		s.phase = "video-limited"
	} else if s.warn >= 3 && s.phase == "" {
		s.phase = "warning"
	}
	return c.Mode == "protect" && s.high >= 8 && now.Sub(s.lastShed) >= shedInterval
}

func (h *hub) overloadStatus(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	allowed, owner := h.requestKey(r, user), user == h.Owner
	h.channels.Unlock()
	if !allowed {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	s := &h.overload
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	phase := s.phase
	if !h.Overload.enabled() {
		phase = "off"
	} else if !s.fresh(now) {
		phase = "unknown"
	} else if phase == "" {
		phase = "normal"
	}
	result := map[string]any{"phase": phase}
	if owner && s.fresh(now) {
		result["rtpMbps"], result["mediaCPUCores"] = s.mbps, s.cpu
	}
	if (s.notice.user == user || owner) && now.Sub(s.notice.at) < time.Minute {
		result["notice"] = s.notice.id
		result["affected"] = s.notice.user == user
	}
	respond(w, result)
}

func (h *hub) videoRooms() map[string]channel {
	h.channels.Lock()
	defer h.channels.Unlock()
	list := map[string]channel{}
	rows, e := h.db.Query(channelFields+" AND c.kind='voice'", "")
	if e != nil {
		return nil
	}
	defer rows.Close()
	for rows.Next() {
		c, e := readChannel(rows)
		if e != nil {
			return nil
		}
		list[voiceRoom(c)] = c
	}
	if rows.Err() != nil {
		return nil
	}
	return list
}

func (h *hub) suppressVideo(ctx context.Context) {
	known := h.videoRooms()
	if len(known) == 0 {
		return
	}
	candidates, e := rooms.VideoTracks(ctx, h.dir, func(room string) bool { _, ok := known[room]; return ok })
	if e != nil {
		return
	}
	// Favor screen shares over cameras; resolution is a relative priority,
	// not attribution of the server's total traffic to a specific account.
	sort.Slice(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if a.Screen != b.Screen {
			return a.Screen
		}
		if a.Pixels != b.Pixels {
			return a.Pixels > b.Pixels
		}
		return a.Track < b.Track
	})
	for _, c := range candidates {
		if ctx.Err() != nil || !h.overload.blocked(time.Now()) {
			return
		}
		h.channels.Lock()
		room := known[c.Room]
		current, e := readChannel(h.db.QueryRow(channelFields+" AND id=?", c.User, room.ID))
		eligible := e == nil && current.Version == room.Version && h.Members[c.User] != "" &&
			h.allowed(current, c.User) && (c.User == h.Owner || !slices.Contains(current.Listeners, c.User))
		h.channels.Unlock()
		if !eligible {
			continue
		}
		h.overload.mu.Lock()
		h.overload.lastShed = time.Now() // failures also cool off; never rapid retries
		h.overload.mu.Unlock()
		if rooms.MuteVerifiedVideo(ctx, h.dir, c) == nil {
			h.overload.mu.Lock()
			h.overload.notice = overloadNotice{c.User, random(12), time.Now()}
			h.overload.mu.Unlock()
		}
		return
	}
}

func (h *hub) monitorOverload() {
	ticker := time.NewTicker(overloadEvery)
	defer ticker.Stop()
	for range ticker.C {
		m, e := scrapeOverload(h.Overload.MetricsPort)
		now := time.Now()
		if h.overload.sample(now, m, e, h.Overload) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			h.suppressVideo(ctx)
			cancel()
		}
	}
}
