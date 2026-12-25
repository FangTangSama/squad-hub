package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	soundboardUploadLimit       = 512 << 10 // 512 KiB (524288 bytes)
	soundboardMultipartOverhead = 64 << 10
	soundboardMaxNameLen        = 32
	soundboardMaxBoardLen       = 24
)

type soundboardClip struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	BoardName string `json:"boardName"`
	Mime      string `json:"mime"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	CreatedBy string `json:"createdBy"`
	CreatedAt int64  `json:"createdAt"`
}

func (h *hub) initSoundboard() error {
	_, err := h.db.Exec(`
		CREATE TABLE IF NOT EXISTS soundboard_clips (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			board_name TEXT NOT NULL DEFAULT '',
			mime TEXT NOT NULL,
			size INTEGER NOT NULL,
			sha256 TEXT NOT NULL,
			file_name TEXT NOT NULL,
			created_by TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)
	`)
	return err
}

func (h *hub) soundboardRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/soundboard", h.auth(h.listSoundboard))
	m.HandleFunc("POST /api/soundboard", h.auth(h.uploadSoundboard))
	m.HandleFunc("GET /api/soundboard/{id}/audio", h.auth(h.readSoundboardAudio))
	m.HandleFunc("PATCH /api/soundboard/{id}", h.auth(h.updateSoundboard))
	m.HandleFunc("DELETE /api/soundboard/{id}", h.auth(h.deleteSoundboard))
}

func validateSoundboardText(raw string, minLen, maxLen int) (string, bool) {
	s := strings.TrimSpace(raw)
	if !utf8.ValidString(s) {
		return "", false
	}
	n := utf8.RuneCountInString(s)
	if n < minLen || n > maxLen {
		return "", false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return "", false
		}
	}
	return s, true
}

func detectSoundboardAudio(data []byte) (mimeType, ext string) {
	if len(data) >= 3 && data[0] == 'I' && data[1] == 'D' && data[2] == '3' {
		return "audio/mpeg", ".mp3"
	}
	if len(data) >= 2 && data[0] == 0xFF && (data[1]&0xE0) == 0xE0 {
		return "audio/mpeg", ".mp3"
	}
	if len(data) >= 4 && data[0] == 'O' && data[1] == 'g' && data[2] == 'g' && data[3] == 'S' {
		return "audio/ogg", ".ogg"
	}
	if len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WAVE" {
		return "audio/wav", ".wav"
	}
	if len(data) >= 4 && data[0] == 0x1A && data[1] == 0x45 && data[2] == 0xDF && data[3] == 0xA3 {
		return "audio/webm", ".webm"
	}
	return "", ""
}

func writeSoundboardFileAtomic(dir, fileName string, data []byte) error {
	tmp, err := os.CreateTemp(dir, ".sound-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err = tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	_ = tmp.Chmod(0600)
	if err = tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmpName, filepath.Join(dir, fileName)); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func (h *hub) removeSoundboardFile(fileName string) {
	if h.available() && filepath.Base(fileName) == fileName && strings.HasPrefix(fileName, "sound-") {
		_ = os.Remove(filepath.Join(h.Storage, fileName))
	}
}

func (h *hub) listSoundboard(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	valid := h.requestKey(r, user)
	h.channels.Unlock()
	if !valid {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	rows, err := h.db.Query(`
		SELECT id, name, board_name, mime, size, sha256, created_by, created_at
		FROM soundboard_clips
		ORDER BY created_at ASC, id ASC
	`)
	if err != nil {
		http.Error(w, "读取声音板失败", 500)
		return
	}
	defer rows.Close()
	clips := []soundboardClip{}
	for rows.Next() {
		var c soundboardClip
		if err := rows.Scan(&c.ID, &c.Name, &c.BoardName, &c.Mime, &c.Size, &c.SHA256, &c.CreatedBy, &c.CreatedAt); err != nil {
			http.Error(w, "读取声音板失败", 500)
			return
		}
		clips = append(clips, c)
	}
	if rows.Err() != nil {
		http.Error(w, "读取声音板失败", 500)
		return
	}
	respond(w, map[string]any{"clips": clips})
}

func (h *hub) uploadSoundboard(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	valid := h.requestKey(r, user)
	h.channels.Unlock()
	if !valid {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, soundboardUploadLimit+soundboardMultipartOverhead)
	if err := r.ParseMultipartForm(soundboardUploadLimit + 32<<10); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "音频文件不能超过 512 KiB", 413)
			return
		}
		http.Error(w, "请使用 multipart/form-data 上传音频", 400)
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	name, ok := validateSoundboardText(r.FormValue("name"), 1, soundboardMaxNameLen)
	if !ok {
		http.Error(w, "音效名称需为 1 至 32 个字符，且不能包含控制字符", 400)
		return
	}
	boardName, ok := validateSoundboardText(r.FormValue("boardName"), 0, soundboardMaxBoardLen)
	if !ok {
		http.Error(w, "分组名称最多 24 个字符，且不能包含控制字符", 400)
		return
	}

	file, _, err := r.FormFile("file")
	if err != nil {
		http.Error(w, "缺少音频文件", 400)
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, soundboardUploadLimit+1))
	if err != nil {
		http.Error(w, "读取音频文件失败", 400)
		return
	}
	if len(data) == 0 {
		http.Error(w, "音频文件不能为空", 400)
		return
	}
	if len(data) > soundboardUploadLimit {
		http.Error(w, "音频文件不能超过 512 KiB", 413)
		return
	}

	mimeType, ext := detectSoundboardAudio(data)
	if mimeType == "" {
		http.Error(w, "仅支持 MP3、OGG、WAV 或 WebM 音频文件", 415)
		return
	}

	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	id := random(12)
	fileName := "sound-" + id + ext
	if err := writeSoundboardFileAtomic(h.Storage, fileName, data); err != nil {
		http.Error(w, "存储盘不可写", 507)
		return
	}

	clip := soundboardClip{
		ID:        id,
		Name:      name,
		BoardName: boardName,
		Mime:      mimeType,
		Size:      int64(len(data)),
		SHA256:    digest,
		CreatedBy: user,
		CreatedAt: time.Now().Unix(),
	}

	h.channels.Lock()
	if !h.requestKey(r, user) {
		h.channels.Unlock()
		h.removeSoundboardFile(fileName)
		http.Error(w, "成员密钥无效", 401)
		return
	}
	_, err = h.db.Exec(
		`INSERT INTO soundboard_clips(id, name, board_name, mime, size, sha256, file_name, created_by, created_at)
		 VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		clip.ID, clip.Name, clip.BoardName, clip.Mime, clip.Size, clip.SHA256, fileName, clip.CreatedBy, clip.CreatedAt,
	)
	h.channels.Unlock()
	if err != nil {
		h.removeSoundboardFile(fileName)
		http.Error(w, "保存音效记录失败", 500)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]any{"clip": clip})
}

func (h *hub) readSoundboardAudio(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	valid := h.requestKey(r, user)
	h.channels.Unlock()
	if !valid {
		http.Error(w, "成员密钥无效", 401)
		return
	}

	id := r.PathValue("id")
	var mimeType, digest, fileName string
	var size int64
	err := h.db.QueryRow(
		`SELECT mime, size, sha256, file_name FROM soundboard_clips WHERE id=?`,
		id,
	).Scan(&mimeType, &size, &digest, &fileName)
	if errors.Is(err, sql.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "读取音效失败", 500)
		return
	}
	if filepath.Base(fileName) != fileName || !strings.HasPrefix(fileName, "sound-") {
		http.NotFound(w, r)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	f, err := os.Open(filepath.Join(h.Storage, fileName))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() != size {
		http.Error(w, "音效文件异常", 500)
		return
	}

	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("ETag", strconv.Quote(digest))
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, fileName, st.ModTime(), f)
}

func (h *hub) updateSoundboard(w http.ResponseWriter, r *http.Request, user string) {
	var in struct {
		Name      *string `json:"name"`
		BoardName *string `json:"boardName"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Name == nil && in.BoardName == nil {
		http.Error(w, "请提供要修改的字段", 400)
		return
	}
	var newName, newBoard string
	if in.Name != nil {
		var ok bool
		newName, ok = validateSoundboardText(*in.Name, 1, soundboardMaxNameLen)
		if !ok {
			http.Error(w, "音效名称需为 1 至 32 个字符，且不能包含控制字符", 400)
			return
		}
	}
	if in.BoardName != nil {
		var ok bool
		newBoard, ok = validateSoundboardText(*in.BoardName, 0, soundboardMaxBoardLen)
		if !ok {
			http.Error(w, "分组名称最多 24 个字符，且不能包含控制字符", 400)
			return
		}
	}

	id := r.PathValue("id")
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	var clip soundboardClip
	err := h.db.QueryRow(
		`SELECT id, name, board_name, mime, size, sha256, created_by, created_at
		 FROM soundboard_clips WHERE id=?`,
		id,
	).Scan(&clip.ID, &clip.Name, &clip.BoardName, &clip.Mime, &clip.Size, &clip.SHA256, &clip.CreatedBy, &clip.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "读取音效失败", 500)
		return
	}
	if clip.CreatedBy != user && !h.manager(user) {
		http.Error(w, "只有上传者、房主或管理员可以修改音效", 403)
		return
	}
	if in.Name != nil {
		clip.Name = newName
	}
	if in.BoardName != nil {
		clip.BoardName = newBoard
	}
	if _, err = h.db.Exec(`UPDATE soundboard_clips SET name=?, board_name=? WHERE id=?`, clip.Name, clip.BoardName, clip.ID); err != nil {
		http.Error(w, "更新音效失败", 500)
		return
	}
	respond(w, map[string]any{"clip": clip})
}

func (h *hub) deleteSoundboard(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	h.channels.Lock()
	if !h.requestKey(r, user) {
		h.channels.Unlock()
		http.Error(w, "成员密钥无效", 401)
		return
	}
	var createdBy, fileName string
	err := h.db.QueryRow(`SELECT created_by, file_name FROM soundboard_clips WHERE id=?`, id).Scan(&createdBy, &fileName)
	if errors.Is(err, sql.ErrNoRows) {
		h.channels.Unlock()
		http.NotFound(w, r)
		return
	}
	if err != nil {
		h.channels.Unlock()
		http.Error(w, "读取音效失败", 500)
		return
	}
	if createdBy != user && !h.manager(user) {
		h.channels.Unlock()
		http.Error(w, "只有上传者、房主或管理员可以删除音效", 403)
		return
	}
	_, err = h.db.Exec(`DELETE FROM soundboard_clips WHERE id=?`, id)
	h.channels.Unlock()
	if err != nil {
		http.Error(w, "删除音效失败", 500)
		return
	}
	h.removeSoundboardFile(fileName)
	w.WriteHeader(http.StatusNoContent)
}
