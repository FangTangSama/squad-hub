package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type item struct {
	ID, Sender, Recipient, Name, SHA string
	Size, Created                    int64
	Ready                            bool
}

const fields = "id,sender,recipient,name,sha,bytes,created,ready"

func (f *item) args() []any {
	return []any{&f.ID, &f.Sender, &f.Recipient, &f.Name, &f.SHA, &f.Size, &f.Created, &f.Ready}
}
func (h *hub) get(id string) (item, error) {
	var f item
	e := h.db.QueryRow("SELECT "+fields+" FROM files WHERE id=?", id).Scan(f.args()...)
	return f, e
}
func (h *hub) list(w http.ResponseWriter, r *http.Request, user string) {
	rows, e := h.db.Query("SELECT "+fields+" FROM files WHERE ready=1 AND (sender=? OR recipient=?) ORDER BY created DESC", user, user)
	if e != nil {
		http.Error(w, "数据库不可用", 500)
		return
	}
	defer rows.Close()
	items := []item{}
	for rows.Next() {
		var v item
		if rows.Scan(v.args()...) != nil {
			http.Error(w, "读取文件列表失败", 500)
			return
		}
		items = append(items, v)
	}
	if rows.Err() != nil {
		http.Error(w, "读取文件列表失败", 500)
		return
	}
	respond(w, map[string]any{"files": items, "storage": h.available()})
}
func (h *hub) create(w http.ResponseWriter, r *http.Request, user string) {
	w.Header().Set("Tus-Resumable", "1.0.0")
	if r.Header.Get("Tus-Resumable") != "1.0.0" {
		http.Error(w, "需要 tus 1.0.0", 412)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	meta := map[string]string{}
	for _, pair := range strings.Split(r.Header.Get("Upload-Metadata"), ",") {
		key, s, _ := strings.Cut(strings.TrimSpace(pair), " ")
		data, e := base64.StdEncoding.DecodeString(s)
		if e != nil || !utf8.Valid(data) {
			http.Error(w, "无效的元数据", 400)
			return
		}
		meta[key] = string(data)
	}
	name, to, digest := meta["filename"], meta["recipient"], meta["sha256"]
	h.channels.Lock()
	memberExists := h.Members[to] != ""
	h.channels.Unlock()
	size, e := strconv.ParseInt(r.Header.Get("Upload-Length"), 10, 64)
	hash, err := hex.DecodeString(digest)
	if e != nil || size < 0 || err != nil || len(hash) != 32 || !memberExists || to == user || name == "" || len(name) > 512 || strings.ContainsAny(name, "/\\") || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		http.Error(w, "文件名、收件人或校验值无效", 400)
		return
	}
	if size > h.effectiveMediaCacheLimit() {
		http.Error(w, "文件超过离线存储上限，请等对方上线后直传", http.StatusRequestEntityTooLarge)
		return
	}
	id := mac(h.Secret, fmt.Sprintf("file\x00%s\x00%s\x00%s\x00%d\x00%s", user, to, name, size, digest))
	l := &h.locks[id[0]%64]
	l.Lock()
	defer l.Unlock()
	_, e = h.db.Exec("INSERT OR IGNORE INTO files(id,sender,recipient,name,sha,bytes,created) VALUES(?,?,?,?,?,?,?)", id, user, to, name, digest, size, time.Now().Unix())
	if e != nil {
		http.Error(w, "登记文件失败", 500)
		return
	}
	f, e := os.OpenFile(filepath.Join(h.Storage, id), os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		http.Error(w, "存储盘不可写", 507)
		return
	}
	defer f.Close()
	if size == 0 && !h.finish(w, f, item{ID: id, SHA: digest}) {
		return
	}
	w.Header().Set("Location", "/api/files/"+id)
	w.WriteHeader(201)
}

// Only verified files become visible. The database stores no untrusted path.
func (h *hub) finish(w http.ResponseWriter, f *os.File, v item) bool {
	sum := sha256.New()
	if n, e := io.Copy(sum, io.NewSectionReader(f, 0, v.Size)); e != nil || n != v.Size {
		http.Error(w, "校验读取失败", 500)
		return false
	}
	if !strings.EqualFold(hex.EncodeToString(sum.Sum(nil)), v.SHA) {
		if e := f.Truncate(0); e != nil {
			http.Error(w, "无法重置文件", 500)
			return false
		}
		http.Error(w, "SHA-256 不一致，请重新选择文件", 422)
		return false
	}
	if _, e := h.db.Exec("UPDATE files SET ready=1 WHERE id=?", v.ID); e != nil {
		http.Error(w, "更新索引失败", 500)
		return false
	}
	h.enforceMediaCache(0, v.ID)
	return true
}
func (h *hub) transfer(w http.ResponseWriter, r *http.Request, user string) {
	w.Header().Set("Tus-Resumable", "1.0.0")
	if r.Header.Get("Tus-Resumable") != "1.0.0" {
		http.Error(w, "需要 tus 1.0.0", 412)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	id := r.PathValue("id")
	l := &h.locks[id[0]%64]
	l.Lock()
	defer l.Unlock()
	v, e := h.get(id)
	if e != nil || v.Sender != user {
		http.NotFound(w, r)
		return
	}
	// An unfinished upload can predate a quota reduction or this check.
	if !v.Ready && v.Size > h.effectiveMediaCacheLimit() {
		http.Error(w, "文件超过离线存储上限，请等对方上线后直传", http.StatusRequestEntityTooLarge)
		return
	}
	f, e := os.OpenFile(filepath.Join(h.Storage, v.ID), os.O_RDWR, 0600)
	if e != nil {
		http.Error(w, "打开文件失败", 500)
		return
	}
	defer f.Close()
	pos, e := f.Seek(0, io.SeekEnd)
	if e != nil || pos > v.Size || v.Ready && pos != v.Size {
		http.Error(w, "存储文件异常", 500)
		return
	}
	w.Header().Set("Upload-Length", fmt.Sprint(v.Size))
	w.Header().Set("Upload-Offset", fmt.Sprint(pos))
	if r.Method == "HEAD" {
		if !v.Ready && pos == v.Size && !h.finish(w, f, v) {
			return
		}
		w.WriteHeader(200)
		return
	}
	if r.Header.Get("Content-Type") != "application/offset+octet-stream" {
		http.Error(w, "无效的数据类型", 415)
		return
	}
	offset, e := strconv.ParseInt(r.Header.Get("Upload-Offset"), 10, 64)
	if e != nil || offset != pos || v.Ready {
		http.Error(w, "进度已变化，请重试", 409)
		return
	}
	if r.ContentLength < 0 || r.ContentLength > v.Size-pos {
		http.Error(w, "无效的分块长度", 413)
		return
	}
	http.NewResponseController(w).SetReadDeadline(time.Now().Add(10 * time.Minute))
	n, e := io.CopyN(f, r.Body, r.ContentLength)
	if e != nil || f.Sync() != nil {
		http.Error(w, "分块写入中断，可续传", 507)
		return
	}
	pos += n
	if pos == v.Size && !h.finish(w, f, v) {
		return
	}
	w.Header().Set("Upload-Offset", fmt.Sprint(pos))
	w.WriteHeader(204)
}

// Verify an existing partial download without sending all those bytes again.
func (h *hub) prefix(w http.ResponseWriter, r *http.Request, user string) {
	v, e := h.get(r.PathValue("id"))
	if e != nil || !v.Ready || (v.Recipient != user && v.Sender != user) {
		http.NotFound(w, r)
		return
	}
	n, e := strconv.ParseInt(r.URL.Query().Get("bytes"), 10, 64)
	if e != nil || n < 0 || n > v.Size {
		http.Error(w, "错误的续传位置", 400)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	f, e := os.Open(filepath.Join(h.Storage, v.ID))
	if e != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	sum := sha256.New()
	if _, e = io.CopyN(sum, f, n); e != nil {
		http.Error(w, "读取失败", 500)
		return
	}
	respond(w, map[string]string{"sha": hex.EncodeToString(sum.Sum(nil))})
}
func (h *hub) ticket(w http.ResponseWriter, r *http.Request, user string) {
	v, e := h.get(r.PathValue("id"))
	if e != nil || !v.Ready || (v.Recipient != user && v.Sender != user) {
		http.NotFound(w, r)
		return
	}
	h.channels.Lock()
	if !h.requestKey(r, user) {
		h.channels.Unlock()
		http.Error(w, "成员密钥无效", 401)
		return
	}
	expiry := fmt.Sprint(time.Now().Add(4 * time.Hour).Unix())
	q := url.Values{"until": {expiry}, "by": {user}, "sig": {h.mediaSignature(v.ID, expiry, h.Members[user])}}
	h.channels.Unlock()
	respond(w, map[string]string{"path": "/media/" + v.ID + "?" + q.Encode()})
}
func (h *hub) mediaSignature(id, until, key string) string {
	return mac(h.Secret, "media:"+id+":"+until+":"+key)
}
func (h *hub) media(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	until := r.URL.Query().Get("until")
	t, e := strconv.ParseInt(until, 10, 64)
	h.channels.Lock()
	key := h.Members[r.URL.Query().Get("by")]
	valid := key != "" && hmac.Equal([]byte(r.URL.Query().Get("sig")), []byte(h.mediaSignature(id, until, key)))
	h.channels.Unlock()
	if e != nil || t <= time.Now().Unix() || !valid {
		http.Error(w, "链接过期或无效", 403)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	v, e := h.get(id)
	if e != nil || !v.Ready {
		http.NotFound(w, r)
		return
	}
	f, e := os.Open(filepath.Join(h.Storage, v.ID))
	if e != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || st.Size() != v.Size {
		http.Error(w, "存储文件异常", 500)
		return
	}
	types := map[string]string{".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4"}
	typ := types[strings.ToLower(filepath.Ext(v.Name))]
	mode := "inline"
	if typ == "" || r.URL.Query().Get("download") != "" {
		typ = "application/octet-stream"
		mode = "attachment"
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(mode, map[string]string{"filename": v.Name}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("ETag", strconv.Quote(v.SHA))
	http.ServeContent(w, r, v.Name, st.ModTime(), f)
}
