// The launcher is installed once outside versions/. Only this process may
// select a new release. Do not import any application or database code here.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"squadhub/internal/release"
	"syscall"
	"time"
)

var childExited = errors.New("child process exited")

func main() {
	data := flag.String("data", "", "private state directory")
	bootstrap := flag.String("bootstrap", "", "initial package directory")
	rollback := flag.Bool("rollback", false, "restore previous version and snapshot while stopped")
	flag.Parse()
	if *data == "" {
		log.Fatal("missing -data")
	}
	dir, err := filepath.Abs(*data)
	if err != nil {
		log.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Join(dir, "versions"), 0700); err != nil {
		log.Fatal(err)
	}
	file, err := lock(filepath.Join(dir, "launcher.lock"))
	if err != nil {
		log.Fatal("stop the running launcher first")
	}
	defer file.Close()
	logs, err := os.OpenFile(filepath.Join(dir, "launcher.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		log.Fatal(err)
	}
	defer logs.Close()
	log.SetOutput(io.MultiWriter(logs, os.Stderr))
	if *bootstrap != "" {
		if err = initialize(dir, *bootstrap); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *rollback {
		if err = manualRollback(dir); err != nil {
			log.Fatal(err)
		}
		log.Println("restored", release.Text(dir, "active"))
		return
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	for ctx.Err() == nil {
		err = run(ctx, dir)
		if !errors.Is(err, childExited) {
			if err != nil {
				log.Fatal(err)
			}
			return
		}
		log.Println("child process exited; restarting both services")
		wait(ctx, 3*time.Second)
	}
}

func initialize(dir, source string) error {
	if _, err := os.Stat(filepath.Join(dir, "active")); !os.IsNotExist(err) {
		return errors.New("already installed; use Start.command")
	}
	v := release.Text(source, "version.txt")
	if !release.Valid(v) {
		return errors.New("invalid release")
	}
	if err := prepare(dir, source, v); err != nil {
		return err
	}
	return release.Atomic(dir, "active", v)
}

func prepare(dir, source, v string) error {
	if !release.Valid(v) {
		return errors.New("invalid version")
	}
	root := filepath.Join(dir, "versions")
	tmp, err := os.MkdirTemp(root, ".extract-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err = release.Extract(source, tmp, v); err != nil {
		return err
	}
	// The Windows integration harness uses native replacements in the same
	// archive layout as Darwin. CreateProcess requires an executable suffix.
	if runtime.GOOS == "windows" {
		for _, name := range []string{"squadhub", "livekit-server"} {
			path := filepath.Join(tmp, name)
			if err = os.Rename(path, path+".exe"); err != nil {
				return err
			}
		}
	}
	target := filepath.Join(root, v)
	// A power loss before the transaction began may leave a staged directory.
	if v == release.Text(dir, "active") || v == release.Text(dir, "previous") {
		return errors.New("protected version")
	}
	if err = os.RemoveAll(target); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func manualRollback(dir string) error {
	if _, err := os.Stat(filepath.Join(dir, "transaction")); os.IsNotExist(err) {
		previous, current := release.Text(dir, "previous"), release.Text(dir, "active")
		if !release.Valid(previous) || !release.Valid(current) || previous == current {
			return errors.New("no previous release")
		}
		if err = release.Atomic(dir, "transaction", previous+" "+current); err != nil {
			return err
		}
	}
	return recoverInterrupted(dir)
}

func run(ctx context.Context, dir string) error {
	if release.Text(dir, "transaction") != "" {
		log.Println("interrupted update; restoring offline snapshot")
	}
	if err := recoverInterrupted(dir); err != nil {
		return err
	}
	v := release.Text(dir, "active")
	if !release.Valid(v) {
		return errors.New("run Setup.command or InstallLogin.command first")
	}
	// Block production requests until both new processes are healthy.
	if err := release.Atomic(dir, "maintenance", v); err != nil {
		return err
	}
	p, err := start(ctx, dir, v)
	if err != nil {
		return fmt.Errorf("start %s: %w", v, err)
	}
	defer func() { p.stop() }()
	gate := filepath.Join(dir, "maintenance")
	if err = os.Remove(gate); err != nil {
		return err
	}
	log.Println("ready", v)
	pending := filepath.Join(dir, "pending")
	if release.Text(pending, "version") == v {
		if err = os.RemoveAll(pending); err != nil {
			return err
		}
	}
	if err = prune(dir, v, release.Text(dir, "previous")); err != nil {
		log.Println("retention:", err)
	}
	for wait(ctx, 3*time.Second) {
		if !p.alive() {
			return childExited
		}
		next := release.Text(pending, "version")
		if !release.Newer(next, v) {
			continue
		}
		force := release.Text(pending, "force") == next
		if !force {
			busy, e := online(dir)
			if e != nil || busy {
				continue
			}
		}
		if err = prepare(dir, pending, next); err != nil {
			log.Println("rejected release", next, err)
			if err = release.Atomic(dir, "last-update", next+" 解包失败，当前版本未更改"); err != nil {
				return err
			}
			if err = os.RemoveAll(pending); err != nil {
				return err
			}
			continue
		}
		if err = release.Atomic(dir, "maintenance", next); err != nil {
			return err
		}
		if !force {
			if !wait(ctx, 2*time.Second) {
				return nil
			}
			if busy, e := online(dir); e != nil || busy {
				if err = os.Remove(gate); err != nil {
					return err
				}
				continue
			}
		}
		trigger := "idle"
		if force {
			trigger = release.Text(pending, "trigger")
			if trigger != "idle" && trigger != "deadline" && trigger != "owner" {
				trigger = "owner" // 0.4.0 wrote force only for owner overrides
			}
		}
		log.Printf("install %s -> %s, trigger=%s", v, next, trigger)
		p.stop()
		if err = snapshot(dir, v); err != nil {
			log.Println("backup failed; no installation", err)
			if err = os.RemoveAll(pending); err != nil {
				return err
			}
			_ = release.Atomic(dir, "last-update", next+" 备份失败，未安装")
			p, err = start(ctx, dir, v)
			if err != nil {
				return err
			}
			if err = os.Remove(gate); err != nil {
				return err
			}
			continue
		}
		if err = release.Atomic(dir, "transaction", v+" "+next); err != nil {
			return err
		}
		p, err = start(ctx, dir, next)
		if err != nil {
			log.Println("failed health check; rolling back", next, err)
			if err = recoverInterrupted(dir); err != nil {
				return err
			}
			if ctx.Err() != nil {
				return nil
			}
			p, err = start(ctx, dir, v)
			if err != nil {
				return fmt.Errorf("rollback startup failed: %w", err)
			}
			log.Println("rolled back to", v)
		} else {
			if err = release.Atomic(dir, "previous", v); err != nil {
				return err
			}
			if err = release.Atomic(dir, "active", next); err != nil {
				return err
			}
			if err = os.Remove(filepath.Join(dir, "transaction")); err != nil {
				return err
			}
			if err = os.RemoveAll(pending); err != nil {
				return err
			}
			if err = prune(dir, next, v); err != nil {
				log.Println("retention:", err)
			}
			v = next
			if err = release.Atomic(dir, "last-update", v+" 已安装"); err != nil {
				log.Println("status write failed", err)
			}
			log.Println("installed", v)
		}
		if err = os.Remove(gate); err != nil {
			return err
		}
	}
	return nil
}
