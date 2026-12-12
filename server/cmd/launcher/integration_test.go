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
	hub := filepath.Join(root, ".tools", "hub-042.exe")
	next := filepath.Join(root, ".tools", "hub-051.exe")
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
	linked := os.Getenv("SQUAD_NSIS_TEST") == "1"
	pack := func(v, bin string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		installer, signature := "", ""
		if linked && v != "0.5.2" {
			installer = filepath.Join(root, ".tools", "nsis-"+v, "SquadHub-setup.exe")
			signature = installer + ".sig"
		}
		for name, path := range map[string]string{"squadhub": bin, "livekit-server": lk, "version.txt": "", "SquadHub-setup.exe": installer, "SquadHub-setup.exe.sig": signature} {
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
	first := pack("0.4.2", hub)
	initial := t.TempDir()
	must(os.WriteFile(filepath.Join(initial, "release.zip"), first, 0600))
	must(release.Atomic(initial, "version.txt", "0.4.2"))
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
			if release.Text(dir, "active") == v && release.Text(dir, "maintenance") == "" && release.Text(filepath.Join(dir, "pending"), "version") == "" && release.Text(filepath.Join(dir, "queued"), "version") == "" && healthy(dir, v) {
				return
			}
			time.Sleep(500 * time.Millisecond)
		}
		t.Fatalf("timeout %s, active %s, last action %s", v, release.Text(dir, "active"), release.Text(dir, "last-update"))
	}
	until("0.4.2")
	t.Log("bootstrap OK")
	credential := cfg.Members["Owner"]
	upload := func(v string, data []byte) {
		req, err := http.NewRequest("POST", "http://127.0.0.1:7460/api/admin/updates/"+v, bytes.NewReader(data))
		must(err)
		req.Header.Set("X-SHA256", fmt.Sprintf("%x", sha256.Sum256(data)))
		req.Header.Set("Authorization", "Bearer "+credential)
		res, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
		must(err)
		res.Body.Close()
		if res.StatusCode != 202 {
			t.Fatal("upload status", res.StatusCode)
		}
	}
	withMember := func(old, version, action string, data []byte) {
		childCtx, stop := context.WithTimeout(ctx, 140*time.Second)
		defer stop()
		cmd := exec.CommandContext(childCtx, "node", filepath.Join(root, "tests", "update-room.mjs"), dir, old, action, version)
		pipe, err := cmd.StdoutPipe()
		must(err)
		must(cmd.Start())
		lines := bufio.NewScanner(pipe)
		expect := func(want string) {
			t.Helper()
			if !lines.Scan() || lines.Text() != want {
				t.Fatalf("%s: expected %s at browser checkpoint, got %q", action, want, lines.Text())
			}
		}
		expect("connected")
		busy, err := online(dir)
		must(err)
		if !busy {
			t.Fatal("missed live member")
		}
		upload(version, data)
		if action == "deadline" {
			// Advance just the temporary queued release. No changes to the machine clock.
			for _, stage := range []struct {
				left time.Duration
				want string
			}{
				{290 * time.Second, "warning"}, {55 * time.Second, "urgent"}, {2 * time.Second, "rejoined"},
			} {
				must(release.Atomic(filepath.Join(dir, "queued"), "deadline", fmt.Sprint(time.Now().Add(stage.left).UnixMilli())))
				expect(stage.want)
			}
		} else {
			expect(map[string]string{"wait": "transferring", "force": "confirmed"}[action])
			expect("rejoined")
		}
		must(cmd.Wait())
	}
	withMember("0.4.2", "0.5.1", "wait", pack("0.5.1", next))
	until("0.5.1")
	runNode := func(file string) {
		cmd := exec.CommandContext(ctx, "node", filepath.Join(root, "tests", file), dir)
		cmd.Dir = root
		cmd.Env = append(os.Environ(), "SQUAD_LINKED_TEST=1")
		cmd.Stdout = os.Stdout
		must(cmd.Run())
	}
	if linked {
		runNode("windows-update.mjs")
	}
	runNode("role-handover.mjs")
	credential = release.Text(dir, "fixture-publisher")
	if len(credential) != 64 {
		t.Fatal("missing disposable publisher credential")
	}
	t.Log("role handover completed; only the publisher can upload")
	t.Log("transfer deferred upgrade, open microphone did not block it, muted and text-only rejoin verified")
	for _, name := range required {
		if _, err := os.Stat(filepath.Join(dir, "versions", "0.4.2", "backup", name)); err != nil {
			t.Fatal(err)
		}
	}
	// This test executable rejects -data and exits at once. Never run a
	// downloaded or foreign program in a crash fixture.
	crash, err := os.Executable()
	must(err)
	withMember("0.5.1", "0.5.2", "deadline", pack("0.5.2", crash))
	until("0.5.1")
	if release.Text(dir, "last-update") != "0.5.2 更新失败，已回滚至 0.5.1" {
		t.Fatal("deadline rollback failed")
	}
	t.Log("five-minute and final-minute warnings, live camera deadline, rollback and muted voice rejoin verified")
	must(os.Remove(filepath.Join(dir, "last-update")))
	withMember("0.5.1", "0.5.2", "force", pack("0.5.2", crash))
	until("0.5.1")
	if release.Text(dir, "last-update") != "0.5.2 更新失败，已回滚至 0.5.1" {
		t.Fatal("missing rollback status")
	}
	t.Log("owner override triggered crash and automatic rollback; HTTP and LiveKit healthy")
	cancel()
	<-done
	must(manualRollback(dir))
	if release.Text(dir, "active") != "0.4.2" {
		t.Fatal("manual rollback failed")
	}
}
