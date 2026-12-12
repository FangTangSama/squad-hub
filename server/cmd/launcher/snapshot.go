package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"squadhub/internal/release"
	"strings"
)

var required = []string{"hub.json", "livekit.yaml", "hub.db"}
var optional = []string{"hub.db-wal", "hub.db-shm", "hub.db-journal"}

func copyData(from, to, name string) error {
	in, err := os.Open(filepath.Join(from, name))
	if err != nil {
		return err
	}
	defer in.Close()
	f, err := os.CreateTemp(to, ".data-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = io.Copy(f, in)
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(to, name))
}

// Called with both child processes stopped. The backup belongs to the
// outgoing version, so the same two-version retention rule applies.
func snapshot(dir, version string) error {
	root := filepath.Join(dir, "versions", version)
	backup := filepath.Join(root, "backup")
	tmp, err := os.MkdirTemp(root, ".backup-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	for _, name := range required {
		if err = copyData(dir, tmp, name); err != nil {
			return err
		}
	}
	for _, name := range optional {
		if err = copyData(dir, tmp, name); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if err = os.RemoveAll(backup); err != nil {
		return err
	}
	return os.Rename(tmp, backup)
}

func restore(dir, version string) error {
	if !release.Valid(version) {
		return errors.New("invalid recovery version")
	}
	backup := filepath.Join(dir, "versions", version, "backup")
	for _, name := range required {
		if st, err := os.Stat(filepath.Join(backup, name)); err != nil || !st.Mode().IsRegular() {
			return errors.New("incomplete recovery snapshot")
		}
	}
	for _, name := range required {
		if err := copyData(backup, dir, name); err != nil {
			return err
		}
	}
	for _, name := range optional {
		err := copyData(backup, dir, name)
		if os.IsNotExist(err) {
			err = os.Remove(filepath.Join(dir, name))
		}
		if err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return release.Atomic(dir, "active", version)
}

func recoverInterrupted(dir string) error {
	path := filepath.Join(dir, "transaction")
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return nil
	}
	parts := strings.Fields(release.Text(dir, "transaction"))
	if len(parts) != 2 || !release.Valid(parts[0]) || !release.Valid(parts[1]) || parts[0] == parts[1] {
		return errors.New("invalid recovery journal")
	}
	if err := restore(dir, parts[0]); err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(dir, "pending")); err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(dir, "versions", parts[1])); err != nil {
		return err
	}
	if err := release.Atomic(dir, "last-update", parts[1]+" 更新失败，已回滚至 "+parts[0]); err != nil {
		return err
	}
	return os.Remove(path)
}

func prune(dir, active, previous string) error {
	root := filepath.Join(dir, "versions")
	items, err := os.ReadDir(root)
	if err != nil {
		return err
	}
	for _, item := range items {
		v := item.Name()
		if item.IsDir() && release.Valid(v) && v != active && v != previous {
			if err = os.RemoveAll(filepath.Join(root, v)); err != nil {
				return err
			}
		}
	}
	return nil
}
