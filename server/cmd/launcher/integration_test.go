package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"squadhub/internal/release"
	"testing"
	"time"
)

func TestLocalRelease(t *testing.T) {
	if os.Getenv("SQUAD_RELEASE_TEST") != "1" {
		t.Skip("opt in to local process integration")
	}
	root, _ := filepath.Abs("../../..")
	hub := filepath.Join(root, ".tools", "hub.exe")
	next := filepath.Join(root, ".tools", "hub-next.exe")
	lk := filepath.Join(root, ".tools", "lkwin", "livekit-server.exe")
	for _, port := range []string{"7460", "7880", "7881"} {
		l, err := net.Listen("tcp4", "127.0.0.1:"+port)
		if err != nil {
			t.Fatal("port unavailable", port)
		}
		l.Close()
	}
	dir := t.TempDir()
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	must(os.Mkdir(filepath.Join(dir, "versions"), 0700))
	must(exec.Command(hub, "-data", dir, "-init", "Owner,Friend").Run())
	var cfg struct{ Members map[string]string }
	cfgBytes, e := os.ReadFile(filepath.Join(dir, "hub.json"))
	must(e)
	must(json.Unmarshal(cfgBytes, &cfg))
	pack := func(v, bin string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		for name, path := range map[string]string{"squadhub": bin, "livekit-server": lk, "version.txt": "", "SquadHub-setup.exe": "", "SquadHub-setup.exe.sig": ""} {
			w, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
			must(err)
			if path == "" {
				_, err = io.WriteString(w, v)
				must(err)
				continue
			}
			f, err := os.Open(path)
			must(err)
			_, err = io.Copy(w, f)
			must(err)
			must(f.Close())
		}
		must(z.Close())
		return b.Bytes()
	}
	first := pack("0.4.0", hub)
	initial := t.TempDir()
	must(os.WriteFile(filepath.Join(initial, "release.zip"), first, 0600))
	must(release.Atomic(initial, "version.txt", "0.4.0"))
	must(release.Atomic(initial, "sha256", fmt.Sprintf("%x", sha256.Sum256(first))))
	must(initialize(dir, initial))
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	var runErr error
	go func() { defer close(done); runErr = run(ctx, dir) }()
	defer func() { cancel(); <-done }()
	until := func(v string) {
		t.Helper()
		for i := 0; i < 90; i++ {
			select {
			case <-done:
				t.Fatalf("supervision exited: %v", runErr)
			default:
			}
			if release.Text(dir, "active") == v && release.Text(dir, "maintenance") == "" && release.Text(filepath.Join(dir, "pending"), "version") == "" && healthy(dir, v) {
				return
			}
			time.Sleep(500 * time.Millisecond)
		}
		t.Fatalf("timeout %s, active %s, last action %s", v, release.Text(dir, "active"), release.Text(dir, "last-update"))
	}
	until("0.4.0")
	t.Log("bootstrap OK")
	upload := func(v string, data []byte) {
		req, err := http.NewRequest("POST", "http://127.0.0.1:7460/api/admin/updates/"+v, bytes.NewReader(data))
		must(err)
		req.Header.Set("X-SHA256", fmt.Sprintf("%x", sha256.Sum256(data)))
		req.Header.Set("Authorization", "Bearer "+cfg.Members["Owner"])
		res, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
		must(err)
		res.Body.Close()
		if res.StatusCode != 202 {
			t.Fatal("upload status", res.StatusCode)
		}
	}
	withMember := func(old, version, action string, data []byte) {
		childCtx, stop := context.WithTimeout(ctx, 65*time.Second)
		defer stop()
		cmd := exec.CommandContext(childCtx, "node", filepath.Join(root, "tests", "update-room.mjs"), dir, old, action)
		pipe, err := cmd.StdoutPipe()
		must(err)
		must(cmd.Start())
		lines := bufio.NewScanner(pipe)
		if !lines.Scan() || lines.Text() != "connected" {
			t.Fatal("test member did not connect")
		}
		busy, err := online(dir)
		must(err)
		if !busy {
			t.Fatal("missed live member")
		}
		upload(version, data)
		if !lines.Scan() || lines.Text() != map[string]string{"wait": "waited", "force": "confirmed"}[action] {
			t.Fatal("owner UI did not confirm requested behavior")
		}
		must(cmd.Wait())
	}
	withMember("0.4.0", "0.4.1", "wait", pack("0.4.1", next))
	until("0.4.1")
	t.Log("occupied room blocked installation, empty room upgraded successfully")
	for _, name := range required {
		if _, err := os.Stat(filepath.Join(dir, "versions", "0.4.0", "backup", name)); err != nil {
			t.Fatal(err)
		}
	}
	// This test executable rejects -data and exits at once. Never run a
	// downloaded or foreign program in a crash fixture.
	crash, err := os.Executable()
	must(err)
	withMember("0.4.1", "0.4.2", "force", pack("0.4.2", crash))
	until("0.4.1")
	if release.Text(dir, "last-update") != "0.4.2 更新失败，已回滚至 0.4.1" {
		t.Fatal("missing rollback status")
	}
	t.Log("owner override triggered crash and automatic rollback; HTTP and LiveKit healthy")
	cancel()
	<-done
	must(manualRollback(dir))
	if release.Text(dir, "active") != "0.4.0" {
		t.Fatal("manual rollback failed")
	}
}
