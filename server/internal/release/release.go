// Package release defines the only on-disk protocol shared by the service and
// launcher. Uploaded code never chooses a destination or replaces the launcher.
package release

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const Installer = "SquadHub-setup.exe"
const MaxBytes = 192 << 20

var semver = regexp.MustCompile(`^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$`)

func Valid(v string) bool { return semver.MatchString(v) }
func Newer(v, old string) bool {
	if !Valid(v) || !Valid(old) {
		return false
	}
	a, b := strings.Split(v, "."), strings.Split(old, ".")
	for i := range a {
		x, _ := strconv.Atoi(a[i])
		y, _ := strconv.Atoi(b[i])
		if x != y {
			return x > y
		}
	}
	return false
}

func Text(dir, name string) string {
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func Atomic(dir, name, value string) error {
	f, err := os.CreateTemp(dir, ".write-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(value + "\n")
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, name))
}

// Queue publishes only a complete upload with a verified digest. Only one
// queued folder can be renamed into place. The launcher only sees pending
// after scheduling, so a version uploaded during a transfer stays staged.
func Queue(dir, v, expected string, body io.Reader) error {
	if !Valid(v) {
		return errors.New("bad version")
	}
	raw, err := hex.DecodeString(expected)
	if err != nil || len(raw) != sha256.Size {
		return errors.New("bad digest")
	}
	tmp, err := os.MkdirTemp(dir, ".upload-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	path := filepath.Join(tmp, "release.zip")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, sum), io.LimitReader(body, MaxBytes+1))
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	if n > MaxBytes || fmt.Sprintf("%x", sum.Sum(nil)) != strings.ToLower(expected) {
		return errors.New("checksum or length mismatch")
	}
	if err = inspect(path, v, ""); err != nil {
		return err
	}
	if err = Atomic(tmp, "sha256", strings.ToLower(expected)); err != nil {
		return err
	}
	if err = Atomic(tmp, "version", v); err != nil {
		return err
	}
	if err = Atomic(tmp, "deadline", strconv.FormatInt(time.Now().Add(24*time.Hour).UnixMilli(), 10)); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "queued"))
}

func Extract(pending, dest, v string) error {
	path := filepath.Join(pending, "release.zip")
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	sum := sha256.New()
	n, err := io.Copy(sum, io.LimitReader(f, MaxBytes+1))
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if n > MaxBytes || fmt.Sprintf("%x", sum.Sum(nil)) != Text(pending, "sha256") {
		return errors.New("staged checksum mismatch")
	}
	return inspect(path, v, dest)
}

func inspect(path, v, dest string) error {
	z, err := zip.OpenReader(path)
	if err != nil {
		return err
	}
	defer z.Close()
	allowed := map[string]uint64{"version.txt": 64, "squadhub": 96 << 20, "livekit-server": 128 << 20, Installer: 96 << 20, Installer + ".sig": 8192}
	if len(z.File) != len(allowed) {
		return errors.New("incomplete bundle")
	}
	for _, entry := range z.File {
		max, ok := allowed[entry.Name]
		if !ok || !entry.Mode().IsRegular() || entry.UncompressedSize64 == 0 || entry.UncompressedSize64 > max {
			return errors.New("invalid archive entry")
		}
		delete(allowed, entry.Name)
		if dest == "" && entry.Name != "version.txt" {
			continue
		}
		r, e := entry.Open()
		if e != nil {
			return e
		}
		if entry.Name == "version.txt" {
			data, e := io.ReadAll(io.LimitReader(r, 65))
			r.Close()
			if e != nil || strings.TrimSpace(string(data)) != v {
				return errors.New("wrong bundle version")
			}
			if dest != "" {
				if e = Atomic(dest, "version.txt", v); e != nil {
					return e
				}
			}
			continue
		}
		mode := os.FileMode(0600)
		if entry.Name == "squadhub" || entry.Name == "livekit-server" {
			mode = 0700
		}
		out, e := os.OpenFile(filepath.Join(dest, entry.Name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if e != nil {
			r.Close()
			return e
		}
		n, e := io.Copy(out, io.LimitReader(r, int64(max)+1))
		if e = errors.Join(e, r.Close(), out.Sync(), out.Close()); e != nil {
			return e
		}
		if n != int64(entry.UncompressedSize64) {
			return errors.New("invalid archive length")
		}
	}
	return nil
}
