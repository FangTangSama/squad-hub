package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestPrivateFiles(t *testing.T) {
	d := t.TempDir()
	storage := filepath.Join(d, "files")
	if e := initHub(d, storage, "a,b,c", "127.0.0.1"); e != nil {
		t.Fatal(e)
	}
	if e := initHub(d, storage, "d", "127.0.0.1"); e == nil {
		t.Fatal("must not replace existing keys")
	}
	load := func() *hub {
		h, e := loadHub(d)
		if e != nil {
			t.Fatal(e)
		}
		return h
	}
	h := load()
	defer func() { h.db.Close() }()
	handler := h.routes()
	call := func(status int, user, method, path, data string, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(data))
		r.Header.Set("Authorization", "Bearer "+h.Members[user])
		r.Header.Set("Tus-Resumable", "1.0.0")
		for i := 0; i < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s got %d expected %d %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	call(401, "unknown", "POST", "/api/join", "")
	call(200, "a", "POST", "/api/join", "")
	enc := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	create := func(name, data string, size int64, expect int) string {
		w := call(expect, "a", "POST", "/api/files", "", "Upload-Metadata", "filename "+enc(name)+",recipient "+enc("b")+",sha256 "+enc(fmt.Sprintf("%x", sha256.Sum256([]byte(data)))), "Upload-Length", strconv.FormatInt(size, 10))
		return w.Header().Get("Location")
	}
	create("../x", "x", 1, 400)
	create("big.mp4", "", 70<<30, 413)
	h.mediaCacheLimit = 70 << 30
	huge := create("big.mp4", "", 70<<30, 201)
	if call(200, "a", "HEAD", huge, "").Header().Get("Upload-Length") != "75161927680" {
		t.Fatal("64-bit size truncated")
	}
	h.mediaCacheLimit = defaultMediaCacheLimit
	call(413, "a", "HEAD", huge, "")
	content := "0123456789"
	path := create("片段.mp4", content, 10, 201)
	patch := func(code int, user, data, offset string) {
		call(code, user, "PATCH", path, data, "Upload-Offset", offset, "Content-Type", "application/offset+octet-stream")
	}
	patch(404, "c", "01", "0")
	patch(204, "a", "0123", "0")
	patch(409, "a", "456", "0")
	call(404, "b", "POST", path+"/ticket", "")
	h.db.Close()
	h = load()
	handler = h.routes()
	if create("片段.mp4", content, 10, 201) != path || call(200, "a", "HEAD", path, "").Header().Get("Upload-Offset") != "4" {
		t.Fatal("lost offset")
	}
	patch(413, "a", "4567890", "4")
	patch(422, "a", "45678x", "4")
	if call(200, "a", "HEAD", path, "").Header().Get("Upload-Offset") != "0" {
		t.Fatal("corrupt upload wasn't reset")
	}
	patch(204, "a", content, "0")
	patch(409, "a", "1", "10")
	call(404, "c", "POST", path+"/ticket", "")
	call(404, "c", "POST", path+"/prefix?bytes=4", "")
	pre := call(200, "b", "POST", path+"/prefix?bytes=4", "")
	if !strings.Contains(pre.Body.String(), fmt.Sprintf("%x", sha256.Sum256([]byte("0123")))) {
		t.Fatal("prefix")
	}
	var ticket struct{ Path string }
	if e := json.Unmarshal(call(200, "b", "POST", path+"/ticket", "").Body.Bytes(), &ticket); e != nil {
		t.Fatal(e)
	}
	call(403, "", "GET", ticket.Path+"x", "")
	r := call(206, "", "GET", ticket.Path, "", "Range", "bytes=2-5")
	if r.Body.String() != "2345" || r.Header().Get("Content-Range") != "bytes 2-5/10" {
		t.Fatal("range")
	}
	call(http.StatusRequestedRangeNotSatisfiable, "", "GET", ticket.Path, "", "Range", "bytes=20-")
	if e := os.Rename(storage, storage+".detached"); e != nil {
		t.Fatal(e)
	}
	call(503, "", "GET", ticket.Path, "")
	create("x", "", 0, 503)
	if _, e := os.Stat(storage); !os.IsNotExist(e) {
		t.Fatal("recreated missing volume")
	}
}
