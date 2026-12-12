package main

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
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
	imageLimit = 24 << 20
	videoLimit = 128 << 20
)

type chatMedia struct {
	Name      string `json:"name"`
	Mime      string `json:"mime"`
	Size      int64  `json:"size"`
	object    string
	committed bool
}

// Never serve a user-supplied MIME type or treat an upload name as a path.
func chatType(data []byte) string {
	kind := http.DetectContentType(data)
	switch kind {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4":
		return kind
	case "video/webm":
		if bytes.Contains(data, []byte("webm")) {
			return kind
		}
	}
	if len(data) >= 12 && string(data[4:8]) == "ftyp" {
		switch string(data[8:12]) {
		case "qt  ":
			return "video/quicktime"
		case "M4V ", "avc1", "isom", "iso2":
			return "video/mp4"
		}
	}
	return ""
}

func (h *hub) removeChatObject(object string) {
	if h.available() && filepath.Base(object) == object && strings.HasPrefix(object, "chat-") {
		_ = os.Remove(filepath.Join(h.Storage, object))
	}
}

// Check access both before accepting bytes and when publishing the message.
// No channel lock or database transaction is held during the transfer.
func (h *hub) uploadChatMedia(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	_, ok := h.permitted(w, r, user, "text")
	h.channels.Unlock()
	if !ok {
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	if r.ContentLength > videoLimit+65536 {
		http.Error(w, "视频不能超过 128 MiB", 413)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(10 * time.Minute))
	r.Body = http.MaxBytesReader(w, r.Body, videoLimit+65536)
	form, err := r.MultipartReader()
	bad := func() { http.Error(w, "需要消息和一个媒体附件", 400) }
	if err != nil {
		bad()
		return
	}
	part, err := form.NextRawPart()
	if err != nil || part.FormName() != "message" {
		bad()
		return
	}
	data, err := io.ReadAll(io.LimitReader(part, 32769))
	var in chatInput
	if err != nil || len(data) > 32768 || json.Unmarshal(data, &in) != nil {
		bad()
		return
	}
	part, err = form.NextRawPart()
	if err != nil || part.FormName() != "file" {
		bad()
		return
	}
	name := part.FileName()
	if name == "" || len(name) > 512 || !utf8.ValidString(name) || strings.ContainsAny(name, "/\\") || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		http.Error(w, "文件名无效", 400)
		return
	}
	head, err := io.ReadAll(io.LimitReader(part, 512))
	if err != nil {
		bad()
		return
	}
	a := chatMedia{Name: name, Mime: chatType(head), object: "chat-" + random(24)}
	if a.Mime == "" {
		http.Error(w, "仅支持 PNG、JPEG、WebP、GIF 和 MP4、M4V、MOV、WebM 视频", 415)
		return
	}
	limit := int64(videoLimit)
	if strings.HasPrefix(a.Mime, "image/") {
		limit = imageLimit
	}
	f, err := os.OpenFile(filepath.Join(h.Storage, a.object), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		http.Error(w, "存储盘不可写", 507)
		return
	}
	defer func() {
		if !a.committed {
			h.removeChatObject(a.object)
		}
	}()
	a.Size, err = io.Copy(f, io.LimitReader(io.MultiReader(bytes.NewReader(head), part), limit+1))
	if err == nil && a.Size <= limit {
		err = f.Sync()
	}
	closeErr := f.Close()
	if a.Size > limit {
		http.Error(w, "图片上限 24 MiB，视频上限 128 MiB", 413)
		return
	}
	if err != nil || closeErr != nil {
		http.Error(w, "附件写入中断，请重试", 507)
		return
	}
	if _, err = form.NextRawPart(); err != io.EOF {
		bad()
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	h.saveChat(w, r, user, in, &a)
}

func (h *hub) readChatMedia(w http.ResponseWriter, r *http.Request, user string) {
	var a chatMedia
	h.channels.Lock()
	c, ok := h.permitted(w, r, user, "text")
	if !ok {
		h.channels.Unlock()
		return
	}
	id, err := strconv.ParseInt(r.PathValue("message"), 10, 64)
	if err == nil {
		err = h.db.QueryRow(`SELECT a.object,a.name,a.mime,a.bytes FROM chat_media a
   JOIN messages m ON m.id=a.message WHERE m.channel=? AND m.id=?`, c.ID, id).Scan(&a.object, &a.Name, &a.Mime, &a.Size)
	}
	h.channels.Unlock()
	if err != nil || filepath.Base(a.object) != a.object || !strings.HasPrefix(a.object, "chat-") {
		http.NotFound(w, r)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	f, err := os.Open(filepath.Join(h.Storage, a.object))
	if err != nil {
		http.Error(w, "附件已不可用", 404)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() != a.Size {
		http.Error(w, "附件不完整", 500)
		return
	}
	w.Header().Set("Content-Type", a.Mime)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": a.Name}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	http.ServeContent(w, r, a.Name, st.ModTime(), f)
}
