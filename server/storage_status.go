package main

import "net/http"

func (h *hub) storageStatus(w http.ResponseWriter, r *http.Request, user string) {
	h.channels.Lock()
	allowed := user == h.Owner && h.requestKey(r, user)
	h.channels.Unlock()
	if !allowed {
		http.Error(w, "只有现任房主可以查看磁盘用量", 403)
		return
	}
	if !h.available() {
		http.Error(w, "存储盘未连接", 503)
		return
	}
	total, free, err := storageCapacity(h.Storage)
	if err != nil || !h.available() || total == 0 || free > total {
		http.Error(w, "无法读取存储盘容量", 503)
		return
	}
	used, limit, err := h.mediaCacheUsage()
	if err != nil {
		http.Error(w, "无法读取媒体缓存用量", 503)
		return
	}
	respond(w, map[string]uint64{
		"total":           total,
		"free":            free,
		"mediaCacheUsed":  used,
		"mediaCacheLimit": limit,
	})
}
