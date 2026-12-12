package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"squadhub/internal/release"
	"squadhub/internal/rooms"
)

func staged(t *testing.T) (*channelTester, time.Time) {
	t.Helper()
	x := setupChannels(t)
	x.release = t.TempDir()
	q := filepath.Join(x.dir, "queued")
	if err := os.Mkdir(q, 0700); err != nil {
		t.Fatal(err)
	}
	end := time.Now().Truncate(time.Millisecond).Add(24 * time.Hour)
	for key, value := range map[string]string{"version": "9.0.0", "deadline": strconv.FormatInt(end.UnixMilli(), 10)} {
		if err := release.Atomic(q, key, value); err != nil {
			t.Fatal(err)
		}
	}
	return x, end
}

func TestScheduleActivity(t *testing.T) {
	x, end := staged(t)
	t0 := end.Add(-24 * time.Hour)
	a := rooms.Activity{Online: 1, Voice: 1, Live: 1, Data: map[string]string{"North": "session"}}
	check := func(d time.Duration, fail bool, want string) {
		t.Helper()
		err := x.consider(t0.Add(d), func(string) (rooms.Activity, error) {
			if fail {
				return rooms.Activity{}, errors.New("no LiveKit")
			}
			return a, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if v := release.Text(filepath.Join(x.dir, "pending"), "version"); v != want {
			t.Fatalf("handoff %q at %v", v, d)
		}
	}
	check(0, false, "")
	check(15*time.Second, false, "")
	a.Live = 0
	path := "transfers/01000000-0000-0000-0000-000000000001?sid=session"
	x.call(204, "North", "POST", path, "")
	check(30*time.Second, false, "")
	check(55*time.Second, false, "")
	if x.updates.observed.Transfers != 1 || !x.updates.drain.IsZero() {
		t.Fatal("missed active direct transfer")
	}
	x.call(204, "North", "DELETE", path, "")
	check(time.Minute, false, "")
	x.call(503, "North", "POST", path, "")
	x.call(503, "North", "POST", "join", "")
	check(75*time.Second, true, "")
	if !x.updates.drain.IsZero() {
		t.Fatal("failed query must revoke early install")
	}
	x.call(204, "North", "POST", path, "")
	a.Data["North"] = "different-session"
	check(80*time.Second, false, "")
	check(85*time.Second, false, "")
	a.Live = 1
	check(95*time.Second, false, "")
	if !x.updates.drain.IsZero() {
		t.Fatal("a new stream must cancel early install")
	}
	a.Live = 0
	check(100*time.Second, false, "")
	check(113*time.Second, false, "9.0.0")
	if release.Text(filepath.Join(x.dir, "pending"), "force") != "9.0.0" || release.Text(filepath.Join(x.dir, "pending"), "trigger") != "idle" {
		t.Fatal("launcher handoff missing")
	}
}

func TestScheduleVoiceOnly(t *testing.T) {
	for _, left := range []time.Duration{23 * time.Hour, 4 * time.Minute, 9 * time.Second} {
		t.Run(left.String(), func(t *testing.T) {
			x, end := staged(t)
			start := end.Add(-left)
			voice := func(string) (rooms.Activity, error) {
				return rooms.Activity{Online: 2, Voice: 2}, nil
			}
			delay := min(12*time.Second, left)
			for _, offset := range []time.Duration{0, delay - time.Millisecond, delay} {
				if err := x.consider(start.Add(offset), voice); err != nil {
					t.Fatal(err)
				}
				dispatched := release.Text(filepath.Join(x.dir, "pending"), "version") == "9.0.0"
				if dispatched != (offset == delay) {
					t.Fatalf("unexpected handoff at %s with two voice participants", offset)
				}
				if offset == 0 && left > delay && !x.updates.drain.Equal(start.Add(delay)) {
					t.Fatal("voice must receive the short notice immediately")
				}
			}
		})
	}
}

func TestScheduleDeadline(t *testing.T) {
	x, end := staged(t)
	x.restart()
	x.release = t.TempDir()
	info := x.call(200, "West", "GET", "maintenance", "")
	if field[int64](t, info, "deadline") != end.UnixMilli() {
		t.Fatal("restart changed deadline")
	}
	x.call(401, "invalid", "GET", "maintenance", "")
	x.call(403, "West", "POST", "admin/updates/9.0.0/now", "")
	calls := 0
	active := func(string) (rooms.Activity, error) {
		calls++
		return rooms.Activity{Online: 1, Voice: 1, Live: 1}, nil
	}
	for _, d := range []time.Duration{5 * time.Minute, time.Minute, time.Second} {
		if err := x.consider(end.Add(-d), active); err != nil {
			t.Fatal(err)
		}
		if !x.updates.drain.IsZero() {
			t.Fatal("premature forced restart")
		}
	}
	if err := x.consider(end, active); err != nil {
		t.Fatal(err)
	}
	if calls != 3 || release.Text(filepath.Join(x.dir, "pending"), "force") != "9.0.0" || release.Text(filepath.Join(x.dir, "pending"), "trigger") != "deadline" {
		t.Fatal("busy room bypassed deadline")
	}
}

func TestScheduleHTTPAndEmpty(t *testing.T) {
	x, end := staged(t)
	now := end.Add(-time.Hour)
	empty := func(string) (rooms.Activity, error) { return rooms.Activity{}, nil }
	x.fileRequest(func(http.ResponseWriter, *http.Request) {
		if err := x.consider(now, empty); err != nil || !x.updates.drain.IsZero() {
			t.Fatal("HTTP transfer missed", err)
		}
	})(httptest.NewRecorder(), httptest.NewRequest("GET", "/media/test", nil))
	if err := x.consider(now, empty); err != nil {
		t.Fatal(err)
	}
	if err := x.consider(now.Add(3*time.Second), empty); err != nil {
		t.Fatal(err)
	}
	if release.Text(filepath.Join(x.dir, "pending"), "force") != "9.0.0" {
		t.Fatal("empty hub did not install")
	}
}
