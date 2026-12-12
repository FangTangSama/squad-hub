package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"modernc.org/sqlite"
)

func readDatabase(path, options string) (*sql.DB, error) {
	full, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	full = filepath.ToSlash(full)
	if !strings.HasPrefix(full, "/") {
		full = "/" + full // Windows drive letter
	}
	uri := url.URL{Scheme: "file", Path: full, RawQuery: "mode=ro" + options}
	return sql.Open("sqlite", uri.String())
}

// Use SQLite's online backup API on a separate connection. The main service
// has a one-connection pool, and committed messages may still live in the WAL.
func onlineCopy(src, dst string) error {
	db, err := readDatabase(src, "")
	if err != nil {
		return err
	}
	defer db.Close()
	conn, err := db.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	return conn.Raw(func(raw any) error {
		driver, ok := raw.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		})
		if !ok {
			return errors.New("SQLite online backup unavailable")
		}
		backup, err := driver.NewBackup(dst)
		if err != nil {
			return err
		}
		_, err = backup.Step(-1)
		return errors.Join(err, backup.Finish())
	})
}

func verifyDaily(path string) error {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("invalid snapshot file")
	}
	db, err := readDatabase(path, "&immutable=1")
	if err != nil {
		return err
	}
	defer db.Close()
	var check string
	if err = db.QueryRow("PRAGMA integrity_check").Scan(&check); err != nil || check != "ok" {
		return errors.New("SQLite integrity check failed")
	}
	var count int
	if err = db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table'
		AND name IN ('files','channels','messages','reactions')`).Scan(&count); err != nil || count != 4 {
		return errors.New("incomplete SquadHub database")
	}
	return nil
}

const dailyKeep = 7

func dailyBackup(dir string, now time.Time) error {
	root := filepath.Join(dir, "daily-backups")
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	name := "hub-" + now.Format(time.DateOnly) + ".db"
	target := filepath.Join(root, name)
	if _, err := os.Lstat(target); err == nil {
		// Never replace an existing same-day snapshot, even if it is damaged.
		return verifyDaily(target)
	} else if !os.IsNotExist(err) {
		return err
	}
	tmp, err := os.MkdirTemp(root, ".creating-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	path := filepath.Join(tmp, "hub.db")
	if err = onlineCopy(filepath.Join(dir, "hub.db"), path); err != nil {
		return err
	}
	if err = os.Chmod(path, 0600); err != nil {
		return err
	}
	if err = verifyDaily(path); err != nil {
		return err
	}
	// Publish only the verified standalone database, never an unfinished copy.
	if err = os.Link(path, target); err != nil {
		return err
	}
	return pruneDaily(root, name)
}

func pruneDaily(root, today string) error {
	files, err := os.ReadDir(root) // sorted by name, newest last
	if err != nil {
		return err
	}
	kept := 0
	for i := len(files) - 1; i >= 0; i-- {
		entry := files[i]
		name := entry.Name()
		if !entry.Type().IsRegular() || name > today || !strings.HasPrefix(name, "hub-") || !strings.HasSuffix(name, ".db") {
			continue
		}
		if _, err := time.Parse("hub-2006-01-02.db", name); err != nil {
			continue
		}
		kept++
		if kept > dailyKeep {
			if err := os.Remove(filepath.Join(root, name)); err != nil {
				return err
			}
		}
	}
	return nil
}

func runDailyBackups(dir string) {
	// Give the launcher time to finish its health checks. Use local calendar
	// dates so sleep, restarts and daylight saving changes require no catch-up.
	time.Sleep(time.Minute)
	done := ""
	for {
		now := time.Now()
		if date := now.Format(time.DateOnly); date != done {
			result := "verified"
			if err := dailyBackup(dir, now); err != nil {
				result = "failed: " + err.Error()
			} else {
				done = date
			}
			line := fmt.Sprintf("%s %s\n", now.Format(time.RFC3339), result)
			_ = os.WriteFile(filepath.Join(dir, "daily-backup.status"), []byte(line), 0600)
		}
		time.Sleep(15 * time.Minute)
	}
}
