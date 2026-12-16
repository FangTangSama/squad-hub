package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http/httptest"
	"testing"
)

func TestCustomAvatar(t *testing.T) {
	x := setupChannels(t)
	src := image.NewNRGBA(image.Rect(0, 0, 240, 120))
	src.Set(60, 0, color.NRGBA{R: 255, A: 255})
	var buf bytes.Buffer
	if png.Encode(&buf, src) != nil {
		t.Fatal("encode fixture")
	}
	sentinel := []byte("synthetic-plaintext-do-not-retain")
	send := func(user, mime string, body []byte) int {
		r := httptest.NewRequest("POST", "/api/profile/avatar", bytes.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+x.Members[user])
		r.Header.Set("Content-Type", mime)
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		return w.Code
	}
	if send("invalid", "image/png", buf.Bytes()) != 401 ||
		send("West", "image/svg+xml", []byte("<svg></svg>")) != 415 ||
		send("West", "image/jpeg", buf.Bytes()) != 422 ||
		send("West", "image/png", make([]byte, avatarUploadLimit+1)) != 413 {
		t.Fatal("upload constraints failed")
	}
	big := image.NewNRGBA(image.Rect(0, 0, 1025, 1))
	var oversize bytes.Buffer
	if png.Encode(&oversize, big) != nil || send("West", "image/png", oversize.Bytes()) != 422 {
		t.Fatal("dimension limit failed")
	}
	if send("West", "image/png", append(buf.Bytes(), sentinel...)) != 204 {
		t.Fatal("valid upload failed")
	}
	versions := field[map[string]string](t, x.call(200, "East", "GET", "channels", ""), "avatars")
	if versions["West"] == "" || versions["North"] != "" || versions["East"] != "" {
		t.Fatal("avatar edited someone else's profile")
	}
	path := "profile/avatar/West/" + versions["West"]
	x.call(401, "invalid", "GET", path, "")
	clean := x.call(200, "East", "GET", path, "")
	decoded, e := png.Decode(bytes.NewReader(clean))
	if e != nil || decoded.Bounds().Dx() != avatarSize || decoded.Bounds().Dy() != avatarSize || bytes.Contains(clean, sentinel) {
		t.Fatal("avatar not normalized")
	}
	x.restart()
	x.call(200, "North", "GET", path, "")
	x.call(204, "West", "DELETE", "profile/avatar", "")
	x.call(404, "East", "GET", path, "")
	if len(field[map[string]string](t, x.call(200, "East", "GET", "channels", ""), "avatars")) != 0 {
		t.Fatal("deleted avatar visible")
	}
}
