package main

import (
	"bytes"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"mime"
	"net/http"
	"strings"
)

const avatarUploadLimit = 1 << 20
const avatarSize = 128

// Normalize before storage: no original metadata or alternate file formats
// are ever returned to browsers.
func normalizeAvatar(data []byte, format string) ([]byte, error) {
	cfg, found, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || found != format || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 1024 || cfg.Height > 1024 {
		return nil, io.ErrUnexpectedEOF
	}
	src, found, err := image.Decode(bytes.NewReader(data))
	if err != nil || found != format || src.Bounds().Dx() != cfg.Width || src.Bounds().Dy() != cfg.Height {
		return nil, io.ErrUnexpectedEOF
	}
	size := min(cfg.Width, cfg.Height)
	x0, y0 := (cfg.Width-size)/2, (cfg.Height-size)/2
	dst := image.NewNRGBA(image.Rect(0, 0, avatarSize, avatarSize))
	for y := 0; y < avatarSize; y++ {
		for x := 0; x < avatarSize; x++ {
			srcX, srcY := x0+(2*x+1)*size/(2*avatarSize), y0+(2*y+1)*size/(2*avatarSize)
			dst.Set(x, y, src.At(src.Bounds().Min.X+srcX, src.Bounds().Min.Y+srcY))
		}
	}
	var out bytes.Buffer
	err = png.Encode(&out, dst)
	return out.Bytes(), err
}

func (h *hub) changeAvatar(w http.ResponseWriter, r *http.Request, user string) {
	var pngImage []byte
	if r.Method == "POST" {
		kind, _, e := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if e != nil || (kind != "image/png" && kind != "image/jpeg") {
			http.Error(w, "请选择 PNG 或 JPEG 图片", 415)
			return
		}
		if r.ContentLength > avatarUploadLimit {
			http.Error(w, "头像图片不能超过 1 MiB", 413)
			return
		}
		data, e := io.ReadAll(http.MaxBytesReader(w, r.Body, avatarUploadLimit))
		if e != nil {
			http.Error(w, "头像图片超过 1 MiB 或读取失败", 413)
			return
		}
		pngImage, e = normalizeAvatar(data, kind[len("image/"):])
		if e != nil {
			http.Error(w, "头像图片无效或超过 1024 × 1024", 422)
			return
		}
	}
	h.channels.Lock()
	defer h.channels.Unlock()
	if !h.requestKey(r, user) {
		http.Error(w, "成员密钥无效", 401)
		return
	}
	var err error
	if r.Method == "DELETE" {
		_, err = h.db.Exec("DELETE FROM member_avatars WHERE member=?", user)
	} else {
		_, err = h.db.Exec("INSERT INTO member_avatars(member,revision,image) VALUES(?,?,?) ON CONFLICT(member) DO UPDATE SET revision=excluded.revision,image=excluded.image", user, random(12), pngImage)
	}
	if err != nil {
		http.Error(w, "无法保存头像", 503)
		return
	}
	h.channels.changed()
	w.WriteHeader(204)
}

func (h *hub) readAvatar(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	member := r.PathValue("member")
	if !h.requestKey(r, user) {
		h.channels.Unlock()
		http.Error(w, "成员密钥无效", 401)
		return
	}
	if h.Members[member] == "" {
		h.channels.Unlock()
		http.NotFound(w, r)
		return
	}
	var data []byte
	err := h.db.QueryRow("SELECT image FROM member_avatars WHERE member=? AND revision=?", member, r.PathValue("revision")).Scan(&data)
	h.channels.Unlock()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if r.Method != "HEAD" {
		w.Write(data)
	}
}

func (h *hub) avatarVersions() (map[string]string, error) {
	result := map[string]string{}
	args := make([]any, 0, len(h.Members))
	for user := range h.Members {
		args = append(args, user)
	}
	if len(args) == 0 {
		return result, nil
	}
	rows, err := h.db.Query("SELECT member,revision FROM member_avatars WHERE member IN ("+strings.Repeat("?,", len(args)-1)+"?)", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var user, revision string
		if err := rows.Scan(&user, &revision); err != nil {
			return nil, err
		}
		result[user] = revision
	}
	return result, rows.Err()
}
