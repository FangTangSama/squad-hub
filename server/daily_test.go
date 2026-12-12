package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDailyRestore(t *testing.T) {
	x := setupChannels(t)
	now := time.Date(2026, 12, 31, 23, 59, 0, 0, time.Local)
	path := "channels/general/messages"
	x.call(200, "North", "POST", path, `{"text":"before snapshot"}`)
	if info, err := os.Stat(filepath.Join(x.dir, "hub.db-wal")); err != nil || info.Size() == 0 {
		t.Fatal("expected a live WAL")
	}
	if err := dailyBackup(x.dir, now); err != nil {
		t.Fatal(err)
	}
	x.call(200, "North", "POST", path, `{"text":"after snapshot"}`)
	if err := dailyBackup(x.dir, now); err != nil {
		t.Fatal(err)
	}

	// Open a new service from only the backup and original config, without
	// copying the running database's WAL, SHM, or any credentials to the log.
	fresh := filepath.Join(t.TempDir(), "restore #1")
	if err := os.Mkdir(fresh, 0700); err != nil {
		t.Fatal(err)
	}
	for name, source := range map[string]string{
		"hub.json": filepath.Join(x.dir, "hub.json"),
		"hub.db":   filepath.Join(x.dir, "daily-backups", "hub-2026-12-31.db"),
	} {
		data, err := os.ReadFile(source)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(fresh, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	y := &channelTester{T: t, dir: fresh}
	y.restart()
	defer y.db.Close()
	page := y.call(200, "West", "GET", path, "")
	if !bytes.Contains(page, []byte("before snapshot")) || bytes.Contains(page, []byte("after snapshot")) {
		t.Fatal("wrong point in time after restore")
	}
	y.call(200, "West", "POST", path, `{"text":"writable after restore"}`)
	if err := dailyBackup(fresh, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := verifyDaily(filepath.Join(fresh, "daily-backups", "hub-2027-01-01.db")); err != nil {
		t.Fatal(err)
	}
}

func TestDailyFailuresAndRetention(t *testing.T) {
	x := setupChannels(t)
	dir := filepath.Join(x.dir, "daily-backups")
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.Local)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte("damaged"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("manual.db")
	write("hub-2026-01-09.db")
	for i := 0; i < 8; i++ {
		if err := dailyBackup(x.dir, start.AddDate(0, 0, i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := dailyBackup(x.dir, start.AddDate(0, 0, 8)); err == nil {
		t.Fatal("accepted damaged backup")
	}
	if _, err := os.Stat(filepath.Join(dir, "hub-2026-01-01.db")); !os.IsNotExist(err) {
		t.Fatal("old snapshot not pruned")
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != dailyKeep+2 {
		t.Fatal("unexpected backup count")
	}
	for _, name := range []string{"manual.db", "hub-2026-01-09.db"} {
		if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != "damaged" {
			t.Fatal("unexpected overwrite")
		}
	}
	if err := verifyDaily(filepath.Join(dir, "hub-2026-01-02.db")); err != nil {
		t.Fatal(err)
	}
	missing := t.TempDir()
	if err := dailyBackup(missing, start); err == nil {
		t.Fatal("missing source accepted")
	}
	if _, err := os.Stat(filepath.Join(missing, "hub.db")); !os.IsNotExist(err) {
		t.Fatal("created empty source")
	}
}
