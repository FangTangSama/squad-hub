package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const inventoryPage = 20

type inventoryFile struct {
	Name    string `json:"name"`
	Bytes   int64  `json:"bytes"`
	Created int64  `json:"created"`
	State   string `json:"state"`
	id      string
	row     int64
}

type inventorySummary struct {
	Completed int64 `json:"completed"`
	Bytes     int64 `json:"bytes"`
	Pending   int64 `json:"pending"`
}

func (h *hub) inventoryOwner(r *http.Request, user string) bool {
	h.channels.Lock()
	defer h.channels.Unlock()
	return user == h.Owner && h.requestKey(r, user)
}

func (h *hub) offlineInventory(w http.ResponseWriter, r *http.Request, user string) {
	if !h.inventoryOwner(r, user) {
		http.Error(w, "只有现任房主可以查看离线文件清单", 403)
		return
	}
	params := r.URL.Query()
	order := params.Get("order")
	if order != "" && order != "size" {
		http.Error(w, "无效的排序方式", 400)
		return
	}
	var before, size int64
	if raw := params.Get("before"); params.Has("before") {
		if order == "size" {
			prefix, tail, ok := strings.Cut(raw, ".")
			n, err := strconv.ParseInt(prefix, 10, 64)
			if !ok || err != nil || n < 0 {
				http.Error(w, "无效的分页游标", 400)
				return
			}
			size, raw = n, tail
		}
		var err error
		before, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || before <= 0 {
			http.Error(w, "无效的分页游标", 400)
			return
		}
	}

	// Hold the SQLite read snapshot only while getting the optional totals and
	// one page. Never scan the filesystem or keep rows open across I/O.
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		http.Error(w, "读取离线文件清单失败", 503)
		return
	}
	defer tx.Rollback()
	var summary *inventorySummary
	if before == 0 {
		summary = &inventorySummary{}
		err = tx.QueryRowContext(ctx, `SELECT
 (SELECT count(*) FROM files WHERE ready=1),
 (SELECT coalesce(sum(bytes),0) FROM files WHERE ready=1),
 (SELECT count(*) FROM files WHERE ready=0)`).Scan(&summary.Completed, &summary.Bytes, &summary.Pending)
		if err != nil {
			http.Error(w, "读取离线文件统计失败", 503)
			return
		}
	}
	q := `SELECT rowid,id,name,bytes,created FROM files WHERE ready=1`
	args := []any{}
	// Use a deterministic tie-breaker for equal sizes. Never expose a blob ID.
	sortBy := "rowid DESC"
	if order == "size" {
		sortBy = "bytes DESC, rowid DESC"
		if before != 0 {
			q += " AND (bytes,rowid) < (?,?)"
			args = append(args, size, before)
		}
	} else if before != 0 {
		q += " AND rowid < ?"
		args = append(args, before)
	}
	rows, err := tx.QueryContext(ctx, q+" ORDER BY "+sortBy+" LIMIT ?", append(args, inventoryPage+1)...)
	if err != nil {
		http.Error(w, "读取离线文件清单失败", 503)
		return
	}
	defer rows.Close()
	files := make([]inventoryFile, 0, inventoryPage+1)
	for rows.Next() {
		var f inventoryFile
		if err := rows.Scan(&f.row, &f.id, &f.Name, &f.Bytes, &f.Created); err != nil {
			http.Error(w, "读取离线文件清单失败", 503)
			return
		}
		if f.Name == "" || len(f.Name) > 512 || strings.ContainsAny(f.Name, "/\\") || strings.IndexFunc(f.Name, unicode.IsControl) >= 0 {
			f.Name = "（文件名不可显示）"
		}
		files = append(files, f)
	}
	if err := rows.Err(); err != nil {
		http.Error(w, "读取离线文件清单失败", 503)
		return
	}
	rows.Close()
	if err := tx.Commit(); err != nil {
		http.Error(w, "读取离线文件清单失败", 503)
		return
	}

	var next string
	if len(files) > inventoryPage {
		files = files[:inventoryPage]
		last := files[len(files)-1]
		next = strconv.FormatInt(last.row, 10)
		if order == "size" {
			next = strconv.FormatInt(last.Bytes, 10) + "." + next
		}
	}
	mounted := h.available()
	for i := range files {
		if ctx.Err() != nil {
			http.Error(w, "读取离线文件清单超时", 503)
			return
		}
		files[i].State = h.offlineFileState(files[i], mounted)
	}
	if mounted && !h.available() {
		mounted = false
		for i := range files {
			files[i].State = "unknown"
		}
	}
	if !h.inventoryOwner(r, user) {
		http.Error(w, "房主权限已变更", 403)
		return
	}
	respond(w, map[string]any{"files": files, "summary": summary, "next": next, "storage": mounted, "order": order, "sizeOrder": true})
}

// Only inspect authenticated blob IDs in the expected storage volume. No
// content reads, no symlink traversal and no absolute paths in the response.
func (h *hub) offlineFileState(f inventoryFile, mounted bool) string {
	if !mounted {
		return "unknown"
	}
	decoded, err := b64.DecodeString(f.id)
	if err != nil || len(decoded) != 32 || b64.EncodeToString(decoded) != f.id {
		return "unknown"
	}
	info, err := os.Lstat(filepath.Join(h.Storage, f.id))
	if os.IsNotExist(err) {
		return "missing"
	}
	if err != nil {
		return "unknown"
	}
	if !info.Mode().IsRegular() || info.Size() != f.Bytes {
		return "mismatch"
	}
	return "present"
}
