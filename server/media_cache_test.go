package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

var (
	testPNGBytes, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")
	testJPGBytes    = append([]byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01}, bytes.Repeat([]byte{0x11}, 64)...)
	testWebPBytes   = append([]byte("RIFF\x24\x00\x00\x00WEBPVP8 "), bytes.Repeat([]byte{0x22}, 32)...)
	testMP4Bytes    = append([]byte("\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isommp41"), bytes.Repeat([]byte("v"), 200)...)
	testMP3Bytes    = append([]byte("ID3\x03\x00\x00\x00\x00\x00\x00"), bytes.Repeat([]byte{0x55}, 128)...)
)

func (x *channelTester) postMediaFull(status int, user, path, meta, filename string, data []byte, posterName string, poster []byte, extraField string) []byte {
	x.Helper()
	var buf bytes.Buffer
	m := multipart.NewWriter(&buf)
	if err := m.WriteField("message", meta); err != nil {
		x.Fatal(err)
	}
	part, err := m.CreateFormFile("file", filename)
	if err != nil {
		x.Fatal(err)
	}
	if _, err = part.Write(data); err != nil {
		x.Fatal(err)
	}
	if posterName != "" {
		pp, err := m.CreateFormFile(posterName, "poster.jpg")
		if err != nil {
			x.Fatal(err)
		}
		if _, err = pp.Write(poster); err != nil {
			x.Fatal(err)
		}
	}
	if extraField != "" {
		if err := m.WriteField(extraField, "extra"); err != nil {
			x.Fatal(err)
		}
	}
	if err = m.Close(); err != nil {
		x.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/api/"+path+"/media", &buf)
	req.Header.Set("Content-Type", m.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+x.Members[user])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, req)
	if w.Code != status {
		x.Fatalf("media upload got %d, want %d: %s", w.Code, status, w.Body.String())
	}
	return w.Body.Bytes()
}

func (x *channelTester) uploadOfflineFile(sender, recipient, name string, data []byte) string {
	x.Helper()
	enc := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	req := httptest.NewRequest("POST", "/api/files", nil)
	req.Header.Set("Authorization", "Bearer "+x.Members[sender])
	req.Header.Set("Tus-Resumable", "1.0.0")
	req.Header.Set("Upload-Length", strconv.Itoa(len(data)))
	req.Header.Set("Upload-Metadata", "filename "+enc(name)+",recipient "+enc(recipient)+",sha256 "+enc(digest))
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, req)
	if w.Code != 201 {
		x.Fatalf("create file got %d: %s", w.Code, w.Body.String())
	}
	loc := w.Header().Get("Location")
	if len(data) > 0 {
		preq := httptest.NewRequest("PATCH", loc, bytes.NewReader(data))
		preq.Header.Set("Authorization", "Bearer "+x.Members[sender])
		preq.Header.Set("Tus-Resumable", "1.0.0")
		preq.Header.Set("Upload-Offset", "0")
		preq.Header.Set("Content-Type", "application/offset+octet-stream")
		pw := httptest.NewRecorder()
		x.handler.ServeHTTP(pw, preq)
		if pw.Code != 204 {
			x.Fatalf("patch file got %d: %s", pw.Code, pw.Body.String())
		}
	}
	return strings.TrimPrefix(loc, "/api/files/")
}

func (x *channelTester) uploadSoundClip(user, name string, data []byte) string {
	x.Helper()
	var buf bytes.Buffer
	m := multipart.NewWriter(&buf)
	_ = m.WriteField("name", name)
	part, err := m.CreateFormFile("file", "clip.mp3")
	if err != nil {
		x.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		x.Fatal(err)
	}
	_ = m.Close()
	req := httptest.NewRequest("POST", "/api/soundboard", &buf)
	req.Header.Set("Content-Type", m.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+x.Members[user])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		x.Fatalf("upload soundboard got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Clip soundboardClip `json:"clip"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		x.Fatal(err)
	}
	return resp.Clip.ID
}

func TestChatVideoPoster(t *testing.T) {
	x := setupChannels(t)
	cid := field[string](t, x.call(200, "North", "POST", "channels", `{"kind":"text","name":"视频","private":true,"members":["West"]}`), "id")
	path := "channels/" + cid + "/messages"

	// Invalid poster cases must reject and leave no orphan files on disk.
	x.postMediaFull(400, "West", path, `{"text":"img with poster"}`, "pic.png", testPNGBytes, "poster", testJPGBytes, "")
	x.postMediaFull(415, "West", path, `{"text":"bad poster"}`, "clip.mp4", testMP4Bytes, "poster", []byte("<html>not an image</html>"), "")
	x.postMediaFull(413, "West", path, `{"text":"huge poster"}`, "clip.mp4", testMP4Bytes, "poster", append(append([]byte{}, testJPGBytes...), bytes.Repeat([]byte{0x01}, posterLimit)...), "")
	x.postMediaFull(400, "West", path, `{"text":"extra part"}`, "clip.mp4", testMP4Bytes, "poster", testJPGBytes, "extra")
	if files, _ := filepath.Glob(filepath.Join(x.Storage, "chat*")); len(files) != 0 {
		t.Fatalf("expected no orphaned chat files, got %v", files)
	}

	// Video with JPEG poster and duration clamping (>86400 -> 86400).
	mid1 := field[int64](t, x.postMediaFull(200, "West", path, `{"text":"hello video","duration":99999}`, "clip1.mp4", testMP4Bytes, "poster", testJPGBytes, ""), "id")
	// Video with WebP poster and negative duration (-> 0).
	mid2 := field[int64](t, x.postMediaFull(200, "North", path, `{"text":"webp poster","duration":-5}`, "clip2.mp4", testMP4Bytes, "poster", testWebPBytes, ""), "id")
	// Backward-compatible video upload without poster.
	mid3 := field[int64](t, x.postMediaFull(200, "West", path, `{"text":"no poster","duration":42}`, "clip3.mp4", testMP4Bytes, "", nil, ""), "id")

	raw := x.call(200, "West", "GET", path, "")
	if bytes.Contains(raw, []byte("chat-")) || bytes.Contains(raw, []byte("chatp-")) {
		t.Fatal("leaked internal storage filenames")
	}
	msgs := field[[]message](t, raw, "messages")
	if len(msgs) != 3 {
		t.Fatalf("got %d messages, want 3", len(msgs))
	}
	if msgs[0].Media == nil || !msgs[0].Media.HasPoster || msgs[0].Media.Expired || msgs[0].Media.Duration != 86400 {
		t.Fatalf("unexpected msg1 media: %+v", msgs[0].Media)
	}
	if msgs[1].Media == nil || !msgs[1].Media.HasPoster || msgs[1].Media.Duration != 0 {
		t.Fatalf("unexpected msg2 media: %+v", msgs[1].Media)
	}
	if msgs[2].Media == nil || msgs[2].Media.HasPoster || msgs[2].Media.Duration != 42 {
		t.Fatalf("unexpected msg3 media: %+v", msgs[2].Media)
	}

	// Serve poster with headers and permission enforcement.
	posterPath := fmt.Sprintf("%s/%d/poster", path, mid1)
	x.call(401, "unknown", "GET", posterPath, "")
	x.call(404, "East", "GET", posterPath, "")
	x.call(404, "West", "GET", fmt.Sprintf("channels/general/messages/%d/poster", mid1), "")

	req := httptest.NewRequest("GET", "/api/"+posterPath, nil)
	req.Header.Set("Authorization", "Bearer "+x.Members["West"])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, req)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), testJPGBytes) {
		t.Fatalf("poster body mismatch: code=%d", w.Code)
	}
	if w.Header().Get("Content-Type") != "image/jpeg" ||
		w.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" ||
		w.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
		t.Fatalf("unexpected poster headers: %v", w.Header())
	}

	// WebP poster returns image/webp.
	w2 := httptest.NewRecorder()
	req2 := httptest.NewRequest("GET", fmt.Sprintf("/api/%s/%d/poster", path, mid2), nil)
	req2.Header.Set("Authorization", "Bearer "+x.Members["North"])
	x.handler.ServeHTTP(w2, req2)
	if w2.Code != 200 || w2.Header().Get("Content-Type") != "image/webp" || !bytes.Equal(w2.Body.Bytes(), testWebPBytes) {
		t.Fatalf("webp poster failed: code=%d ct=%s", w2.Code, w2.Header().Get("Content-Type"))
	}

	// Video without poster returns 404 on /poster.
	x.call(404, "West", "GET", fmt.Sprintf("%s/%d/poster", path, mid3), "")

	// Deleting message removes both chat-* and chatp-* files.
	x.call(200, "West", "DELETE", fmt.Sprintf("%s/%d", path, mid1), "")
	x.call(404, "West", "GET", posterPath, "")
	posters, _ := filepath.Glob(filepath.Join(x.Storage, "chatp-*"))
	if len(posters) != 1 {
		t.Fatalf("expected 1 remaining poster file after delete, got %d", len(posters))
	}

	// Missing media file on disk while storage available returns 410 Gone.
	var obj3 string
	if err := x.db.QueryRow(`SELECT object FROM chat_media WHERE message=?`, mid3).Scan(&obj3); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(x.Storage, obj3)); err != nil {
		t.Fatal(err)
	}
	x.call(http.StatusGone, "West", "GET", fmt.Sprintf("%s/%d/media", path, mid3), "")
}

func TestOversizedUploadPreservesExistingMedia(t *testing.T) {
	x := setupChannels(t)
	x.mediaCacheLimit = 1024
	old := bytes.Repeat([]byte("a"), 1024)
	id := x.uploadOfflineFile("North", "West", "old.bin", old)
	enc := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	request := func(method, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Authorization", "Bearer "+x.Members["North"])
		req.Header.Set("Tus-Resumable", "1.0.0")
		req.Header.Set("Upload-Length", "1200")
		req.Header.Set("Upload-Metadata", "filename "+enc("large.bin")+",recipient "+enc("West")+",sha256 "+enc(strings.Repeat("0", 64)))
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, req)
		return w
	}
	if w := request("POST", "/api/files"); w.Code != 413 {
		t.Fatalf("oversize upload: %d", w.Code)
	}
	var count int
	if err := x.db.QueryRow("SELECT COUNT(*) FROM files").Scan(&count); err != nil || count != 1 {
		t.Fatalf("unexpected file registration: %d, %v", count, err)
	}
	x.mediaCacheLimit = 1200
	w := request("POST", "/api/files")
	if w.Code != 201 {
		t.Fatalf("exact quota: %d", w.Code)
	}
	x.mediaCacheLimit = 1024
	for _, method := range []string{"HEAD", "PATCH"} {
		if r := request(method, w.Header().Get("Location")); r.Code != 413 {
			t.Fatalf("resume %s: %d", method, r.Code)
		}
	}
	video := append(append([]byte{}, testMP4Bytes...), make([]byte, 1000-len(testMP4Bytes))...)
	x.postMediaFull(413, "North", "channels/general/messages", "{}", "clip.mp4", video, "poster", testJPGBytes, "")
	if got, err := os.ReadFile(filepath.Join(x.Storage, id)); err != nil || !bytes.Equal(old, got) {
		t.Fatalf("existing file lost: %v", err)
	}
}

func TestUnifiedMediaCacheEviction(t *testing.T) {
	x := setupChannels(t)

	// Upload a permanent soundboard clip first (oldest timestamp).
	clipID := x.uploadSoundClip("North", "永驻音效", testMP3Bytes)
	if _, err := x.db.Exec(`UPDATE soundboard_clips SET created_at=100 WHERE id=?`, clipID); err != nil {
		t.Fatal(err)
	}

	// Open a DM between North and West.
	dmID := field[string](t, x.call(200, "North", "POST", "direct", `{"member":"West"}`), "id")

	// Start with large limit while seeding ordered items.
	x.mediaCacheLimit = 1 << 20

	// 1. Oldest: public channel video + poster (size = len(testMP4Bytes) + len(testJPGBytes)).
	pubVideo := append([]byte{}, testMP4Bytes...) // 220 bytes
	pubPoster := append([]byte{}, testJPGBytes...)
	midPub := field[int64](t, x.postMediaFull(200, "North", "channels/general/messages", `{"text":"public clip caption","duration":12}`, "old.mp4", pubVideo, "poster", pubPoster, ""), "id")
	if _, err := x.db.Exec(`UPDATE messages SET created=? WHERE id=?`, int64(1000_000), midPub); err != nil {
		t.Fatal(err)
	}
	var pubObj, pubPosterFile string
	if err := x.db.QueryRow(`SELECT object, poster FROM chat_media WHERE message=?`, midPub).Scan(&pubObj, &pubPosterFile); err != nil {
		t.Fatal(err)
	}

	// 2. Second oldest: offline file (300 bytes, created = 2000 sec -> 2000_000 ms).
	offlineData := bytes.Repeat([]byte("A"), 300)
	fileID := x.uploadOfflineFile("North", "West", "archive.bin", offlineData)
	if _, err := x.db.Exec(`UPDATE files SET created=? WHERE id=?`, int64(2000), fileID); err != nil {
		t.Fatal(err)
	}

	// 3. Third oldest: DM image (250 bytes, created = 3000_000 ms).
	dmImg := append(append([]byte{}, testPNGBytes...), bytes.Repeat([]byte{0x00}, 250-len(testPNGBytes))...)
	midDM := field[int64](t, x.postMediaFull(200, "North", "channels/"+dmID+"/messages", `{"text":"dm photo caption"}`, "dm.png", dmImg, "", nil, ""), "id")
	if _, err := x.db.Exec(`UPDATE messages SET created=? WHERE id=?`, int64(3000_000), midDM); err != nil {
		t.Fatal(err)
	}
	var dmObj string
	if err := x.db.QueryRow(`SELECT object FROM chat_media WHERE message=?`, midDM).Scan(&dmObj); err != nil {
		t.Fatal(err)
	}

	// Record channel changes counters before eviction.
	var genChangesBefore, dmChangesBefore int64
	_ = x.db.QueryRow(`SELECT changes FROM channels WHERE id='general'`).Scan(&genChangesBefore)
	_ = x.db.QueryRow(`SELECT changes FROM direct_dialogs WHERE id=?`, dmID).Scan(&dmChangesBefore)

	// Set a tight cache limit that fits only the newest upload (~300 bytes), forcing
	// eviction of items 1 (public video+poster), 2 (offline file), and 3 (DM image).
	newestVideo := append([]byte{}, testMP4Bytes...)  // 220 bytes
	newestPoster := append([]byte{}, testJPGBytes...) // 76 bytes -> total 296 bytes
	x.mediaCacheLimit = int64(len(newestVideo) + len(newestPoster) + 10)

	midNew := field[int64](t, x.postMediaFull(200, "West", "channels/general/messages", `{"text":"fresh clip","duration":9}`, "new.mp4", newestVideo, "poster", newestPoster, ""), "id")

	// Verify oldest public media + poster physically deleted.
	if _, err := os.Stat(filepath.Join(x.Storage, pubObj)); !os.IsNotExist(err) {
		t.Fatal("evicted public media file still exists on disk")
	}
	if _, err := os.Stat(filepath.Join(x.Storage, pubPosterFile)); !os.IsNotExist(err) {
		t.Fatal("evicted public poster file still exists on disk")
	}
	// Verify evicted offline file removed from DB and disk.
	if _, err := os.Stat(filepath.Join(x.Storage, fileID)); !os.IsNotExist(err) {
		t.Fatal("evicted offline file still exists on disk")
	}
	var fileCount int
	_ = x.db.QueryRow(`SELECT count(*) FROM files WHERE id=?`, fileID).Scan(&fileCount)
	if fileCount != 0 {
		t.Fatal("evicted offline file row still exists in DB")
	}
	// Verify evicted DM media removed from disk.
	if _, err := os.Stat(filepath.Join(x.Storage, dmObj)); !os.IsNotExist(err) {
		t.Fatal("evicted DM media file still exists on disk")
	}

	// Verify public text message remains intact with expired=true and hasPoster=false.
	pubMsgs := field[[]message](t, x.call(200, "North", "GET", "channels/general/messages", ""), "messages")
	if len(pubMsgs) != 2 {
		t.Fatalf("expected 2 public messages intact, got %d", len(pubMsgs))
	}
	if pubMsgs[0].ID != midPub || pubMsgs[0].Text != "public clip caption" || pubMsgs[0].Media == nil ||
		!pubMsgs[0].Media.Expired || pubMsgs[0].Media.HasPoster || pubMsgs[0].Media.Name != "old.mp4" {
		t.Fatalf("unexpected evicted public message: %+v %+v", pubMsgs[0], pubMsgs[0].Media)
	}
	if pubMsgs[1].ID != midNew || pubMsgs[1].Media == nil || pubMsgs[1].Media.Expired || !pubMsgs[1].Media.HasPoster {
		t.Fatalf("unexpected newest message: %+v %+v", pubMsgs[1], pubMsgs[1].Media)
	}

	// Verify DM text message remains intact with expired=true.
	dmMsgs := field[[]message](t, x.call(200, "North", "GET", "channels/"+dmID+"/messages", ""), "messages")
	if len(dmMsgs) != 1 || dmMsgs[0].Text != "dm photo caption" || dmMsgs[0].Media == nil || !dmMsgs[0].Media.Expired {
		t.Fatalf("unexpected evicted DM message: %+v", dmMsgs)
	}

	// Verify 410 Gone on evicted media and poster; 200 on newest media and poster.
	x.call(http.StatusGone, "North", "GET", fmt.Sprintf("channels/general/messages/%d/media", midPub), "")
	x.call(http.StatusGone, "North", "GET", fmt.Sprintf("channels/general/messages/%d/poster", midPub), "")
	x.call(http.StatusGone, "North", "GET", fmt.Sprintf("channels/%s/messages/%d/media", dmID, midDM), "")
	x.call(200, "North", "GET", fmt.Sprintf("channels/general/messages/%d/media", midNew), "")
	x.call(200, "North", "GET", fmt.Sprintf("channels/general/messages/%d/poster", midNew), "")

	// Verify changes counters were bumped for both public channel and DM.
	var genChangesAfter, dmChangesAfter int64
	_ = x.db.QueryRow(`SELECT changes FROM channels WHERE id='general'`).Scan(&genChangesAfter)
	_ = x.db.QueryRow(`SELECT changes FROM direct_dialogs WHERE id=?`, dmID).Scan(&dmChangesAfter)
	if genChangesAfter <= genChangesBefore+1 {
		t.Fatalf("expected general changes to reflect new message + eviction, before=%d after=%d", genChangesBefore, genChangesAfter)
	}
	if dmChangesAfter <= dmChangesBefore {
		t.Fatalf("expected DM changes to bump on eviction, before=%d after=%d", dmChangesBefore, dmChangesAfter)
	}

	// Verify soundboard clip was NOT evicted and remains readable.
	if !bytes.Equal(testMP3Bytes, x.call(200, "North", "GET", "soundboard/"+clipID+"/audio", "")) {
		t.Fatal("soundboard clip was affected by media cache eviction")
	}

	// Verify storage-status reports accurate mediaCacheUsed and mediaCacheLimit.
	st := x.call(200, "North", "GET", "storage-status", "")
	used := field[uint64](t, st, "mediaCacheUsed")
	limit := field[uint64](t, st, "mediaCacheLimit")
	wantUsed := uint64(len(newestVideo) + len(newestPoster))
	if used != wantUsed || limit != uint64(x.mediaCacheLimit) {
		t.Fatalf("storage-status cache got used=%d limit=%d, want used=%d limit=%d", used, limit, wantUsed, x.mediaCacheLimit)
	}

	// Verify finishing an offline file upload also triggers eviction of older chat media.
	if _, err := x.db.Exec(`UPDATE messages SET created=? WHERE id=?`, int64(4000_000), midNew); err != nil {
		t.Fatal(err)
	}
	newerFile := bytes.Repeat([]byte("Z"), 280)
	fileID2 := x.uploadOfflineFile("West", "North", "fresh.bin", newerFile)
	x.call(http.StatusGone, "North", "GET", fmt.Sprintf("channels/general/messages/%d/media", midNew), "")
	x.call(http.StatusGone, "North", "GET", fmt.Sprintf("channels/general/messages/%d/poster", midNew), "")
	if _, err := os.Stat(filepath.Join(x.Storage, fileID2)); err != nil {
		t.Fatalf("new offline file should remain on disk: %v", err)
	}
	st2 := x.call(200, "North", "GET", "storage-status", "")
	if got := field[uint64](t, st2, "mediaCacheUsed"); got != uint64(len(newerFile)) {
		t.Fatalf("mediaCacheUsed after offline upload got %d, want %d", got, len(newerFile))
	}
}

func TestMediaCacheConfigAndMigration(t *testing.T) {
	d := t.TempDir()
	if err := initHub(d, d, "North,West", "127.0.0.1"); err != nil {
		t.Fatal(err)
	}

	// Configure custom MediaCacheGiB in hub.json.
	cfgPath := filepath.Join(d, "hub.json")
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	cfg["MediaCacheGiB"] = 4
	updated, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(cfgPath, updated, 0600); err != nil {
		t.Fatal(err)
	}

	// Create a legacy database with old 5-column chat_media table before loadHub.
	db, err := sql.Open("sqlite", filepath.Join(d, "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, author TEXT NOT NULL,
			body TEXT NOT NULL, created INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0,
			reply INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE chat_media (
			message INTEGER PRIMARY KEY, object TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
			mime TEXT NOT NULL, bytes INTEGER NOT NULL);
		INSERT INTO messages(id, channel, author, body, created) VALUES(1, 'general', 'North', 'legacy msg', 1700000000000);
		INSERT INTO chat_media(message, object, name, mime, bytes) VALUES(1, 'chat-legacyobject123456789012', 'legacy.png', 'image/png', 68);
	`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}

	h, err := loadHub(d)
	if err != nil {
		t.Fatalf("loadHub migration failed: %v", err)
	}
	defer h.db.Close()

	if h.mediaCacheLimit != int64(4)<<30 {
		t.Fatalf("mediaCacheLimit got %d, want %d", h.mediaCacheLimit, int64(4)<<30)
	}

	// Verify all migrated columns exist via PRAGMA table_info.
	rows, err := h.db.Query(`PRAGMA table_info(chat_media)`)
	if err != nil {
		t.Fatal(err)
	}
	cols := map[string]bool{}
	for rows.Next() {
		var cid, notnull, pk int
		var name, kind string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &kind, &notnull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	rows.Close()
	for _, want := range []string{"expired", "poster", "poster_bytes", "duration"} {
		if !cols[want] {
			t.Fatalf("missing migrated column %q", want)
		}
	}

	// Verify legacy row is readable via HTTP with default migrated values.
	x := &channelTester{T: t, hub: h, handler: h.routes(), dir: d}
	msgs := field[[]message](t, x.call(200, "North", "GET", "channels/general/messages", ""), "messages")
	if len(msgs) != 1 || msgs[0].Media == nil || msgs[0].Media.Name != "legacy.png" ||
		msgs[0].Media.Expired || msgs[0].Media.HasPoster || msgs[0].Media.Duration != 0 {
		t.Fatalf("unexpected legacy message: %+v", msgs)
	}
}
