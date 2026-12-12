package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"squadhub/internal/release"
	"time"
)

type child struct {
	cmd  *exec.Cmd
	done chan struct{}
}
type pair []child

func (p pair) alive() bool {
	for _, c := range p {
		select {
		case <-c.done:
			return false
		default:
		}
	}
	return len(p) == 2
}

func (p pair) stop() {
	for i := len(p) - 1; i >= 0; i-- {
		c := p[i]
		select {
		case <-c.done:
			continue
		default:
		}
		if c.cmd.Process.Signal(os.Interrupt) == nil {
			select {
			case <-c.done:
				continue
			case <-time.After(4 * time.Second):
			}
		}
		_ = c.cmd.Process.Kill()
		<-c.done
	}
}

func start(ctx context.Context, dir, version string) (pair, error) {
	if !release.Valid(version) {
		return nil, errors.New("no active release")
	}
	root := filepath.Join(dir, "versions", version)
	var p pair
	for _, args := range [][]string{
		{"livekit-server", "--config", filepath.Join(dir, "livekit.yaml")},
		{"squadhub", "-data", dir, "-release", root},
	} {
		path := filepath.Join(root, args[0])
		cmd := exec.Command(path, args[1:]...)
		cmd.Dir = root
		// Keep child output private. Launcher records only lifecycle and version.
		if err := cmd.Start(); err != nil {
			p.stop()
			return nil, err
		}
		done := make(chan struct{})
		go func() { _ = cmd.Wait(); close(done) }()
		p = append(p, child{cmd, done})
	}
	deadline := time.Now().Add(25 * time.Second)
	successes := 0
	for p.alive() && time.Now().Before(deadline) && ctx.Err() == nil {
		if healthy(dir, version) {
			successes++
		} else {
			successes = 0
		}
		if successes >= 4 && p.alive() {
			return p, nil
		}
		if !wait(ctx, 750*time.Millisecond) {
			break
		}
	}
	p.stop()
	return nil, errors.New("child exited or readiness checks failed")
}

func wait(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
