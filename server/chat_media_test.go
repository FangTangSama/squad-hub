package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type onFirstRead struct {
	io.Reader
	fn func()
}

func (r *onFirstRead) Read(p []byte) (int, error) {
	if r.fn != nil {
		r.fn()
		r.fn = nil
	}
	return r.Reader.Read(p)
}

func (x *channelTester) postMedia(status int, user, path, meta string, data []byte, during func()) []byte {
	x.Helper()
	var buf bytes.Buffer
	m := multipart.NewWriter(&buf)
	if err := m.WriteField("message", meta); err != nil {
		x.Fatal(err)
	}
	part, err := m.CreateFormFile("file", "截图.png")
	if err != nil {
		x.Fatal(err)
	}
	if _, err = part.Write(data); err != nil {
		x.Fatal(err)
	}
	if err = m.Close(); err != nil {
		x.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/api/"+path+"/media", &onFirstRead{&buf, during})
	req.Header.Set("Content-Type", m.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+x.Members[user])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, req)
	if w.Code != status {
		x.Fatalf("media got %d, want %d: %s", w.Code, status, w.Body.String())
	}
	return w.Body.Bytes()
}

func TestChatMedia(t *testing.T) {
	x := setupChannels(t)
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")
	id := field[string](t, x.call(200, "North", "POST", "channels", `{"kind":"text","name":"图","private":true,"members":["West"]}`), "id")
	c := "channels/" + id
	path := c + "/messages"
	x.postMedia(404, "East", path, "{}", png, nil)
	x.postMedia(404, "North", "channels/lobby/messages", "{}", png, nil)
	x.postMedia(415, "West", path, "{}", []byte("<svg></svg>"), nil)
	x.postMedia(404, "West", path, `{"reply":99}`, png, nil)
	x.postMedia(400, "West", path, `{"text":"`+strings.Repeat("中", 2001)+`"}`, png, nil)
	mid := field[int64](t, x.postMedia(200, "West", path, "{}", png, nil), "id")
	item := fmt.Sprintf("%s/%d", path, mid)
	media := item + "/media"
	x.call(401, "unknown", "GET", media, "")
	x.call(404, "East", "GET", media, "")
	x.call(404, "West", "GET", strings.Replace(media, id, "general", 1), "")
	x.call(403, "North", "PATCH", item, `{"text":"oops"}`)
	x.call(200, "West", "PATCH", item, `{"text":"caption"}`)
	x.call(200, "West", "PATCH", item, `{"text":""}`)
	x.call(200, "North", "POST", path, fmt.Sprintf(`{"reply":%d,"text":"hi"}`, mid))
	x.restart()
	data := x.call(200, "West", "GET", path, "")
	list := field[[]message](t, data, "messages")
	if len(list) != 2 || list[0].Media == nil || list[0].Media.Name != "截图.png" || list[0].Media.Mime != "image/png" || list[0].Media.Size != int64(len(png)) || list[1].ParentText != "[附件] 截图.png" || bytes.Contains(data, []byte("chat-")) {
		t.Fatal("attachment history")
	}
	if !bytes.Equal(png, x.call(200, "North", "GET", media, "")) {
		t.Fatal("contents changed")
	}
	req := httptest.NewRequest("GET", "/api/"+media, nil)
	req.Header.Set("Range", "bytes=1-4")
	req.Header.Set("Authorization", "Bearer "+x.Members["West"])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, req)
	if w.Code != http.StatusPartialContent || !bytes.Equal(png[1:5], w.Body.Bytes()) || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Content-Type") != "image/png" {
		t.Fatal("range or cache headers")
	}
	x.postMedia(404, "West", path, "{}", png, func() {
		x.call(200, "North", "PATCH", c, `{"version":1,"kind":"text","name":"图","private":true,"members":["East"]}`)
	})
	x.call(404, "West", "GET", media, "")
	x.call(404, "West", "HEAD", media, "")
	x.call(200, "East", "GET", media, "")
	x.call(200, "North", "DELETE", item, "")
	x.call(404, "North", "GET", media, "")
	if files, err := filepath.Glob(filepath.Join(x.Storage, "chat-*")); err != nil || len(files) != 0 {
		t.Fatal("orphaned uploads")
	}
	if bytes.Contains(x.call(200, "North", "GET", path, ""), []byte("截图")) {
		t.Fatal("deleted name")
	}
	x.postMedia(200, "East", path, `{"text":"test"}`, png, nil)
	x.call(204, "North", "DELETE", c, "")
	x.call(404, "North", "GET", path+"/3/media", "")
	if err := os.Remove(filepath.Join(x.Storage, ".squadhub-volume")); err != nil {
		t.Fatal(err)
	}
	x.postMedia(503, "North", "channels/general/messages", "{}", png, nil)
}

func TestChatTypes(t *testing.T) {
	for prefix, want := range map[string]string{
		"GIF89a": "image/gif", "\xff\xd8\xff": "image/jpeg", "RIFF1234WEBPVP8 ": "image/webp",
		"\x1a\x45\xdf\xa3\x42\x82\x84webm": "video/webm", "\x00\x00\x00\x14ftypmp42\x00\x00\x00\x00mp41": "video/mp4",
		"text/html": "", "": ""} {
		if got := chatType([]byte(prefix)); got != want {
			t.Errorf("got %q want %q", got, want)
		}
	}
}
