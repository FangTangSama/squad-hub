package main

import (
	"os"
	"path/filepath"
	"squadhub/internal/release"
	"testing"
)

func TestInterruptedUpgrade(t *testing.T) {
	dir := t.TempDir()
	for _, v := range []string{"0.4.0", "0.4.1", "0.4.2", "unmanaged"} {
		if err := os.MkdirAll(filepath.Join(dir, "versions", v), 0700); err != nil {
			t.Fatal(err)
		}
	}
	put := func(name, value string) {
		if err := release.Atomic(dir, name, value); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range append(required, "hub.db-wal") {
		put(name, "original")
	}
	if err := snapshot(dir, "0.4.1"); err != nil {
		t.Fatal(err)
	}
	put("transaction", "0.4.1 0.4.2")
	for _, name := range append(required, optional...) {
		put(name, "bad")
	}
	put("active", "0.4.2")
	if err := recoverInterrupted(dir); err != nil {
		t.Fatal(err)
	}
	if release.Text(dir, "active") != "0.4.1" {
		t.Fatal("wrong recovery version")
	}
	for _, name := range append(required, "hub.db-wal") {
		if release.Text(dir, name) != "original" {
			t.Fatal(name)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "hub.db-shm")); !os.IsNotExist(err) {
		t.Fatal("stale shm")
	}
	if err := os.Mkdir(filepath.Join(dir, "versions", "0.4.2"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := prune(dir, "0.4.2", "0.4.1"); err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"0.4.1", "0.4.2", "unmanaged"} {
		if _, err := os.Stat(filepath.Join(dir, "versions", v)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "versions", "0.4.0")); !os.IsNotExist(err) {
		t.Fatal("unpruned")
	}
}
