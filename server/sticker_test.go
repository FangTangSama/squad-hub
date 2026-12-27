package main

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"testing"
)

func TestStickerAccounting(t *testing.T) {
	x := setupChannels(t)
	path := "channels/general/messages"
	const meta = `{"sticker":true}`
	makePNG := func(w int) []byte {
		var b bytes.Buffer
		if err := png.Encode(&b, image.NewNRGBA(image.Rect(0, 0, w, 16))); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	data := makePNG(320)
	x.postMedia(415, "West", path, meta, makePNG(321), nil)
	x.postMedia(415, "West", path, meta, data[:len(data)-3], nil)
	x.postMedia(415, "West", path, meta, testJPGBytes, nil)
	x.postMedia(413, "West", path, meta, append(data, make([]byte, stickerLimit)...), nil)
	send := func() int64 { return field[int64](t, x.postMedia(200, "West", path, meta, data, nil), "id") }
	check := func(n int) {
		used, _, err := x.mediaCacheUsage()
		if err != nil || used != uint64(n*len(data)) {
			t.Fatalf("usage %d expected %d", used, n*len(data))
		}
	}
	check(0)
	a, b := send(), send()
	check(2)
	x.call(200, "West", "DELETE", fmt.Sprintf("%s/%d", path, a), "")
	check(1)
	get := func(id int64) []byte { return x.call(200, "East", "GET", fmt.Sprintf("%s/%d/media", path, id), "") }
	if !bytes.Equal(get(b), data) {
		t.Fatal("duplicate deletion damaged surviving item")
	}
	x.mediaCacheLimit = int64(len(data))
	c := send()
	check(1)
	if !bytes.Equal(get(c), data) {
		t.Fatal("evicted newest")
	}
	var expired int
	if err := x.db.QueryRow("SELECT expired FROM chat_media WHERE message=?", b).Scan(&expired); err != nil || expired != 1 {
		t.Fatal("oldest retained")
	}
}
