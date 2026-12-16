package main

import "testing"

func TestStorageStatus(t *testing.T) {
	x := setupChannels(t)
	x.call(403, "West", "GET", "storage-status", "")
	x.call(204, "North", "POST", "roles", `{"action":"grant","target":"West","confirm":true}`)
	x.call(403, "West", "GET", "storage-status", "")
	result := x.call(200, "North", "GET", "storage-status", "")
	total, free := field[uint64](t, result, "total"), field[uint64](t, result, "free")
	if total == 0 || free > total {
		t.Fatal("invalid filesystem capacity")
	}
	x.Storage = t.TempDir()
	x.call(503, "North", "GET", "storage-status", "")
}
