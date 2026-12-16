package main

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

func protection(mode string) overloadConfig {
	return overloadConfig{Mode: mode, MetricsPort: 17990, RecoverMbps: 1, WarnMbps: 2, LimitMbps: 3}
}
func TestOverloadSustainedAndCooldown(t *testing.T) {
	c := protection("protect")
	x := setupChannels(t)
	x.Overload = c
	s := &x.overload
	base := time.Now()
	now := base.Add(-overloadEvery)
	m := metricCounters{boot: 1}
	tick := func(mbps float64, err error) bool {
		now = now.Add(overloadEvery)
		m.bytes += mbps * 1e6 * overloadEvery.Seconds() / 8
		return s.sample(now, m, err, c)
	}
	tick(0, nil)
	tick(10, nil)
	tick(10, nil)
	tick(0, nil)
	if s.phase != "" || s.blocked(now) {
		t.Fatal("short spikes triggered protection")
	}
	for i := 1; i <= 8; i++ {
		if tick(10, nil) != (i == 8) {
			t.Fatal("shed at wrong interval")
		}
		if s.blocked(now) != (i >= 5) {
			t.Fatal("admission throttled at wrong interval")
		}
		if i == 3 && s.phase != "warning" {
			t.Fatal("warning stage missing")
		}
	}
	s.lastShed = now
	for range 5 {
		if tick(10, nil) {
			t.Fatal("cooldown too short")
		}
	}
	if !tick(10, nil) {
		t.Fatal("next action not available after cooldown")
	}
	if tick(10, errors.New("bad scrape")) || s.blocked(now) {
		t.Fatal("stale data caused enforcement")
	}
	for range 7 {
		if tick(10, nil) {
			t.Fatal("stale pressure streak was reused")
		}
	}
	for range 6 {
		if tick(.2, nil) {
			t.Fatal("recovering link shed video")
		}
	}
	if s.phase != "" || s.blocked(now) {
		t.Fatal("did not recover")
	}
	for range 6 {
		tick(10, nil)
	}
	// Fresh token assertions with real current time; media role is unchanged.
	s.previous = time.Now()
	result := x.call(200, "West", "POST", "channels/ranked/join", "")
	tok := field[string](t, result, "token")
	claims, _ := b64.DecodeString(strings.Split(tok, ".")[1])
	video := field[map[string]any](t, claims, "video")
	sources := field[[]string](t, field[json.RawMessage](t, claims, "video"), "canPublishSources")
	if video["canPublish"] != true || video["canSubscribe"] != true ||
		video["canPublishData"] != true || strings.Join(sources, ",") != "microphone,screen_share_audio" {
		t.Fatal("token restricted non-video abilities")
	}
	x.call(200, "West", "GET", "channels", "")
	m.boot++
	if tick(100, nil) || s.blocked(now) {
		t.Fatal("server restart accepted as traffic increase")
	}
}

func TestOverloadObserveAndMetrics(t *testing.T) {
	c := protection("observe")
	base := time.Now()
	s := overloadState{}
	for i := 0; i < 12; i++ {
		if s.sample(base.Add(time.Duration(i)*overloadEvery), metricCounters{boot: 1, bytes: float64(i) * 1e8}, nil, c) {
			t.Fatal("observe mode acted")
		}
	}
	if s.phase != "warning" || s.blocked(s.previous) {
		t.Fatal("observe mode did not warn or blocked admission")
	}
	c.LimitMbps = math.Inf(1)
	if c.validate() == nil {
		t.Fatal("bad thresholds accepted")
	}
	const sample = `# TYPE livekit_packet_bytes counter
livekit_packet_bytes{country="",direction="outgoing",node_id="ND_test",node_type="SERVER",transmission="initial"} 100
livekit_packet_bytes{country="",direction="outgoing",node_id="ND_test",node_type="SERVER",transmission="retransmit"} 25
livekit_packet_bytes{country="",direction="incoming",node_id="ND_test",node_type="SERVER",transmission="initial"} 999
process_start_time_seconds 100
process_cpu_seconds_total 123.5
`
	m, e := parseOverloadMetrics(strings.NewReader(sample))
	if e != nil || m.bytes != 125 || m.boot != 100 || m.cpu != 123.5 {
		t.Fatal("bad metric parsing")
	}
	for _, bad := range []string{
		strings.Replace(sample, " counter", " gauge", 1),
		strings.Replace(sample, "ND_test", "ND_other", 1),
		strings.Replace(sample, " 25", " NaN", 1),
		strings.Replace(sample, "process_start_time_seconds 100", "", 1),
	} {
		if _, e := parseOverloadMetrics(strings.NewReader(bad)); e == nil {
			t.Fatal("uncertain telemetry accepted")
		}
	}
}

func TestOverloadOptionalProcessCPU(t *testing.T) {
	c := protection("protect")
	c.RecoverCPUCores, c.WarnCPUCores, c.LimitCPUCores = .5, 1, 2
	now := time.Now()
	s := overloadState{}
	m := metricCounters{boot: 1}
	tick := func(cores float64) bool {
		now = now.Add(overloadEvery)
		m.cpu += cores * overloadEvery.Seconds()
		return s.sample(now, m, nil, c)
	}
	tick(0)
	for i := 1; i <= 8; i++ {
		if tick(3) != (i == 8) {
			t.Fatal("bad optional CPU transition")
		}
	}
	if s.cpu != 3 || s.mbps != 0 || !s.blocked(now) {
		t.Fatal("CPU did not cause staged protection")
	}
	m.cpu = 0
	if tick(0) || s.blocked(now) {
		t.Fatal("decreasing process counter treated as fresh")
	}
}
