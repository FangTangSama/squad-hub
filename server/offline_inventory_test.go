package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOfflineInventory(t *testing.T) {
	x := setupChannels(t)
	add := func(index, bytes, ready int, state string) {
		t.Helper()
		id := mac(x.Secret, fmt.Sprintf("fixture-%d", index))
		name := fmt.Sprintf("fake-%d.bin", index)
		if state == "invalid" {
			id = "../unexpected"
			name = "secret/path"
		}
		_, err := x.db.Exec("INSERT INTO files(id,name,bytes,created,ready,sender,recipient,sha) VALUES(?,?,?,1,?,'West','East','private-hash')", id, name, bytes, ready)
		if err != nil {
			t.Fatal(err)
		}
		switch state {
		case "present":
			err = os.WriteFile(filepath.Join(x.Storage, id), make([]byte, bytes), 0600)
		case "mismatch":
			err = os.Mkdir(filepath.Join(x.Storage, id), 0700)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 21; i++ {
		add(i, 2, 1, "present")
	}
	add(21, 1, 1, "missing")
	add(22, 1, 1, "mismatch")
	add(23, 1, 1, "invalid")
	add(24, 999, 0, "none")
	x.call(401, "invalid", "GET", "offline-inventory", "")
	x.call(403, "West", "GET", "offline-inventory", "")
	x.call(204, "North", "POST", "roles", `{"action":"grant","target":"West","confirm":true}`)
	x.call(403, "West", "GET", "offline-inventory", "")
	for _, before := range []string{"0", "-1", "oops", "9223372036854775808", ""} {
		x.call(400, "North", "GET", "offline-inventory?before="+before, "")
	}

	body := x.call(200, "North", "GET", "offline-inventory", "")
	for _, hidden := range []string{"unexpected", "secret/path", "private-hash", "sender", "recipient", "fake-24.bin", filepath.Base(x.Storage), mac(x.Secret, "fixture-20")} {
		if strings.Contains(string(body), hidden) {
			t.Fatal("inventory contains private or incomplete fixture data")
		}
	}
	first := field[[]inventoryFile](t, body, "files")
	total := field[inventorySummary](t, body, "summary")
	next := field[string](t, body, "next")
	if total.Completed != 24 || total.Bytes != 45 || total.Pending != 1 || len(first) != 20 || next == "" {
		t.Fatal("incorrect totals or page length")
	}
	if first[0].State != "unknown" || first[1].State != "mismatch" || first[2].State != "missing" || first[3].State != "present" {
		t.Fatal("incorrect storage state")
	}

	add(25, 3, 1, "present") // A new row must not shift the ongoing page walk.
	body = x.call(200, "North", "GET", "offline-inventory?before="+next, "")
	last := field[[]inventoryFile](t, body, "files")
	if len(last) != 4 || last[0].Name != "fake-3.bin" || field[string](t, body, "next") != "" || !strings.Contains(string(body), `"summary":null`) {
		t.Fatal("unstable cursor or recomputed aggregate")
	}
	x.call(403, "West", "GET", "offline-inventory?order=size", "")
	x.call(400, "North", "GET", "offline-inventory?order=other", "")
	const bySize = "offline-inventory?order=size"
	for _, cursor := range []string{"20", "-1.2", "2.0", "0.1.2", "9223372036854775808.1"} {
		x.call(400, "North", "GET", bySize+"&before="+cursor, "")
	}
	add(26, 0, 1, "present")
	body = x.call(200, "North", "GET", bySize, "")
	sorted := field[[]inventoryFile](t, body, "files")
	cursor := field[string](t, body, "next")
	if len(sorted) != 20 || sorted[0].Name != "fake-25.bin" || sorted[19].Name != "fake-2.bin" || !strings.HasPrefix(cursor, "2.") || !field[bool](t, body, "sizeOrder") {
		t.Fatal("wrong size order or cursor")
	}
	add(27, 4, 1, "present")
	body = x.call(200, "North", "GET", bySize+"&before="+cursor, "")
	rest := field[[]inventoryFile](t, body, "files")
	if len(rest) != 6 || rest[0].Name != "fake-1.bin" || rest[1].Name != "fake-0.bin" || rest[5].Bytes != 0 || field[string](t, body, "next") != "" {
		t.Fatal("size pagination skipped or repeated rows")
	}
	x.Storage = t.TempDir()
	body = x.call(200, "North", "GET", "offline-inventory", "")
	if field[bool](t, body, "storage") || field[[]inventoryFile](t, body, "files")[0].State != "unknown" {
		t.Fatal("incorrect unavailable volume state")
	}
}
