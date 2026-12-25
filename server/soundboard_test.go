package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func buildSoundboardMultipart(t *testing.T, name, boardName, fileName string, data []byte) (*bytes.Buffer, string) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if name != "" {
		if err := mw.WriteField("name", name); err != nil {
			t.Fatal(err)
		}
	}
	if boardName != "" {
		if err := mw.WriteField("boardName", boardName); err != nil {
			t.Fatal(err)
		}
	}
	if fileName != "" {
		fw, err := mw.CreateFormFile("file", fileName)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	return &body, mw.FormDataContentType()
}

func TestSoundboardAuthAndValidation(t *testing.T) {
	x := setupChannels(t)

	// Unauthenticated requests are rejected across all endpoints.
	x.call(401, "invalid", "GET", "soundboard", "")
	x.call(401, "invalid", "POST", "soundboard", "")
	x.call(401, "invalid", "GET", "soundboard/missing/audio", "")
	x.call(401, "invalid", "PATCH", "soundboard/missing", `{"name":"x"}`)
	x.call(401, "invalid", "DELETE", "soundboard/missing", "")

	upload := func(user, name, boardName, fileName string, data []byte) *httptest.ResponseRecorder {
		body, ct := buildSoundboardMultipart(t, name, boardName, fileName, data)
		r := httptest.NewRequest("POST", "/api/soundboard", body)
		r.Header.Set("Authorization", "Bearer "+x.Members[user])
		r.Header.Set("Content-Type", ct)
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		return w
	}

	// Empty file rejected.
	if w := upload("West", "Empty", "", "empty.mp3", nil); w.Code != 400 {
		t.Fatalf("empty file expected 400, got %d", w.Code)
	}

	// Invalid magic bytes rejected even with .mp3 extension.
	if w := upload("West", "Fake", "", "fake.mp3", []byte("not-an-audio-file-at-all")); w.Code != 415 {
		t.Fatalf("fake audio expected 415, got %d", w.Code)
	}

	// Oversized file (> 512 KiB) rejected.
	oversize := make([]byte, soundboardUploadLimit+1)
	copy(oversize, []byte("ID3"))
	if w := upload("West", "TooBig", "", "big.mp3", oversize); w.Code != 413 {
		t.Fatalf("oversized file expected 413, got %d", w.Code)
	}

	// Invalid name (control char / too long) and boardName (too long) rejected.
	validMP3 := append([]byte("ID3\x03\x00\x00\x00\x00\x00\x00"), []byte("payload")...)
	if w := upload("West", "bad\nname", "", "a.mp3", validMP3); w.Code != 400 {
		t.Fatalf("control char in name expected 400, got %d", w.Code)
	}
	if w := upload("West", "123456789012345678901234567890123", "", "a.mp3", validMP3); w.Code != 400 {
		t.Fatalf("33-char name expected 400, got %d", w.Code)
	}
	if w := upload("West", "Valid", "1234567890123456789012345", "a.mp3", validMP3); w.Code != 400 {
		t.Fatalf("25-char boardName expected 400, got %d", w.Code)
	}
}

func TestSoundboardMagicBytesAndLifecycle(t *testing.T) {
	x := setupChannels(t)

	// Grant East admin role (North is owner, West is regular member).
	x.call(204, "North", "POST", "roles", `{"action":"grant","target":"East","confirm":true}`)

	upload := func(user, name, boardName, fileName string, data []byte) soundboardClip {
		t.Helper()
		body, ct := buildSoundboardMultipart(t, name, boardName, fileName, data)
		r := httptest.NewRequest("POST", "/api/soundboard", body)
		r.Header.Set("Authorization", "Bearer "+x.Members[user])
		r.Header.Set("Content-Type", ct)
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		if w.Code != 201 {
			t.Fatalf("upload %s expected 201, got %d: %s", name, w.Code, w.Body.String())
		}
		return field[soundboardClip](t, w.Body.Bytes(), "clip")
	}

	// Verify all 5 magic signatures (MP3 ID3, MP3 frame sync, OGG, WAV, WEBM), ignoring bogus client extensions.
	fixtures := []struct {
		name     string
		board    string
		ext      string
		wantMime string
		wantExt  string
		data     []byte
	}{
		{"MP3 ID3", "Memes", "clip.bin", "audio/mpeg", ".mp3", []byte("ID3\x04\x00\x00\x00\x00\x00\x00mp3-id3-data")},
		{"MP3 Sync", "", "clip.txt", "audio/mpeg", ".mp3", []byte{0xFF, 0xFB, 0x90, 0x64, 0x00, 0x01}},
		{"OGG Clip", "Game", "clip.wav", "audio/ogg", ".ogg", []byte("OggS\x00\x02\x00\x00\x00\x00\x00\x00")},
		{"WAV Clip", "SFX", "clip.mp3", "audio/wav", ".wav", []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00")},
		{"WEBM Clip", "Voice", "clip.ogg", "audio/webm", ".webm", []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01}},
	}

	clips := make([]soundboardClip, 0, len(fixtures))
	for _, f := range fixtures {
		c := upload("West", "  "+f.name+"  ", " "+f.board+" ", f.ext, f.data)
		sum := sha256.Sum256(f.data)
		wantSHA := hex.EncodeToString(sum[:])
		if c.Name != f.name || c.BoardName != f.board || c.Mime != f.wantMime || c.Size != int64(len(f.data)) || c.SHA256 != wantSHA || c.CreatedBy != "West" {
			t.Fatalf("unexpected clip metadata for %s: %+v", f.name, c)
		}
		diskPath := filepath.Join(x.Storage, "sound-"+c.ID+f.wantExt)
		if _, err := os.Stat(diskPath); err != nil {
			t.Fatalf("expected stored file %s: %v", diskPath, err)
		}
		clips = append(clips, c)
	}

	// List returns all clips in created_at ASC order.
	listBody := x.call(200, "North", "GET", "soundboard", "")
	listed := field[[]soundboardClip](t, listBody, "clips")
	if len(listed) != len(fixtures) {
		t.Fatalf("expected %d clips, got %d", len(fixtures), len(listed))
	}

	// Read audio + verify headers + ETag 304.
	target := clips[0]
	r := httptest.NewRequest("GET", "/api/soundboard/"+target.ID+"/audio", nil)
	r.Header.Set("Authorization", "Bearer "+x.Members["North"])
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("audio GET expected 200, got %d", w.Code)
	}
	if !bytes.Equal(w.Body.Bytes(), fixtures[0].data) {
		t.Fatal("audio payload mismatch")
	}
	wantETag := `"` + target.SHA256 + `"`
	if w.Header().Get("Content-Type") != "audio/mpeg" ||
		w.Header().Get("ETag") != wantETag ||
		w.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("unexpected audio headers: %+v", w.Header())
	}

	// Conditional request with matching If-None-Match returns 304.
	r304 := httptest.NewRequest("GET", "/api/soundboard/"+target.ID+"/audio", nil)
	r304.Header.Set("Authorization", "Bearer "+x.Members["North"])
	r304.Header.Set("If-None-Match", wantETag)
	w304 := httptest.NewRecorder()
	x.handler.ServeHTTP(w304, r304)
	if w304.Code != 304 || w304.Body.Len() != 0 {
		t.Fatalf("expected 304 empty body, got %d (%d bytes)", w304.Code, w304.Body.Len())
	}

	// Permissions for PATCH: upload a clip as North (owner). West (regular member) cannot rename it.
	ownerClip := upload("North", "Owner Horn", "Boss", "horn.wav", fixtures[3].data)
	x.call(403, "West", "PATCH", "soundboard/"+ownerClip.ID, `{"name":"Hijacked"}`)

	// Admin (East) can rename West's clip.
	patched := field[soundboardClip](t, x.call(200, "East", "PATCH", "soundboard/"+target.ID, `{"name":"Renamed","boardName":"NewBoard"}`), "clip")
	if patched.Name != "Renamed" || patched.BoardName != "NewBoard" {
		t.Fatalf("unexpected patched clip: %+v", patched)
	}
	// Uploader (West) can rename own clip and clear boardName.
	patchedSelf := field[soundboardClip](t, x.call(200, "West", "PATCH", "soundboard/"+target.ID, `{"boardName":""}`), "clip")
	if patchedSelf.Name != "Renamed" || patchedSelf.BoardName != "" {
		t.Fatalf("unexpected self-patched clip: %+v", patchedSelf)
	}

	// Restart server to ensure persistence across reloads.
	x.restart()
	var afterRestart struct {
		Clips []soundboardClip `json:"clips"`
	}
	if err := json.Unmarshal(x.call(200, "West", "GET", "soundboard", ""), &afterRestart); err != nil {
		t.Fatal(err)
	}
	if len(afterRestart.Clips) != len(fixtures)+1 {
		t.Fatalf("expected %d clips after restart, got %d", len(fixtures)+1, len(afterRestart.Clips))
	}

	// Permissions for DELETE: West cannot delete North's clip.
	x.call(403, "West", "DELETE", "soundboard/"+ownerClip.ID, "")

	// Admin (East) can delete West's clip, and disk file is removed.
	westFile := filepath.Join(x.Storage, "sound-"+target.ID+".mp3")
	x.call(204, "East", "DELETE", "soundboard/"+target.ID, "")
	if _, err := os.Stat(westFile); !os.IsNotExist(err) {
		t.Fatalf("expected deleted file %s to be removed, err=%v", westFile, err)
	}
	x.call(404, "North", "GET", "soundboard/"+target.ID+"/audio", "")

	// Owner (North) can delete West's second clip.
	secondFile := filepath.Join(x.Storage, "sound-"+clips[1].ID+".mp3")
	x.call(204, "North", "DELETE", "soundboard/"+clips[1].ID, "")
	if _, err := os.Stat(secondFile); !os.IsNotExist(err) {
		t.Fatalf("expected deleted file %s to be removed, err=%v", secondFile, err)
	}

	// Uploader (West) can delete own clip.
	thirdFile := filepath.Join(x.Storage, "sound-"+clips[2].ID+".ogg")
	x.call(204, "West", "DELETE", "soundboard/"+clips[2].ID, "")
	if _, err := os.Stat(thirdFile); !os.IsNotExist(err) {
		t.Fatalf("expected deleted file %s to be removed, err=%v", thirdFile, err)
	}
}
