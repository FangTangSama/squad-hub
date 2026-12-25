package main

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

const (
	defaultMediaCacheLimit int64 = 10 << 30
	maxMediaCacheGiB             = 1 << 20
)

func (h *hub) effectiveMediaCacheLimit() int64 {
	if h.mediaCacheLimit > 0 {
		return h.mediaCacheLimit
	}
	return defaultMediaCacheLimit
}

func (h *hub) initMediaCache() error {
	rows, err := h.db.Query(`PRAGMA table_info(chat_media)`)
	if err != nil {
		return err
	}
	cols := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, kind string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &kind, &notnull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		cols[name] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	migrations := []struct {
		col string
		sql string
	}{
		{"expired", `ALTER TABLE chat_media ADD COLUMN expired INTEGER NOT NULL DEFAULT 0`},
		{"poster", `ALTER TABLE chat_media ADD COLUMN poster TEXT NOT NULL DEFAULT ''`},
		{"poster_bytes", `ALTER TABLE chat_media ADD COLUMN poster_bytes INTEGER NOT NULL DEFAULT 0`},
		{"duration", `ALTER TABLE chat_media ADD COLUMN duration INTEGER NOT NULL DEFAULT 0`},
	}
	for _, m := range migrations {
		if cols[m.col] {
			continue
		}
		if _, err := h.db.Exec(m.sql); err != nil {
			return err
		}
	}
	_, err = h.db.Exec(`CREATE INDEX IF NOT EXISTS chat_media_active ON chat_media(expired)`)
	return err
}

func (h *hub) mediaCacheUsage() (uint64, uint64, error) {
	var used int64
	err := h.db.QueryRow(`SELECT
 COALESCE((SELECT SUM(bytes + poster_bytes) FROM chat_media WHERE expired=0), 0) +
 COALESCE((SELECT SUM(bytes) FROM files WHERE ready=1), 0)`).Scan(&used)
	if err != nil {
		return 0, 0, err
	}
	if used < 0 {
		used = 0
	}
	return uint64(used), uint64(h.effectiveMediaCacheLimit()), nil
}

func (h *hub) removeOfflineFile(id string) {
	if h.available() && id != "" && id != "." && id != ".." && !strings.HasPrefix(id, ".") && filepath.Base(id) == id {
		_ = os.Remove(filepath.Join(h.Storage, id))
	}
}

// Evict oldest media across chat attachments (public + DM) and completed
// offline files until total active bytes fit within the rolling cache limit.
// Never holds a database transaction or channel lock across disk deletes.
func (h *hub) enforceMediaCache(keepChatMsg int64, keepFileID string) {
	limit := h.effectiveMediaCacheLimit()
	if limit <= 0 || !h.available() {
		return
	}
	h.cacheMu.Lock()
	defer h.cacheMu.Unlock()

	for {
		if !h.available() {
			return
		}
		var total int64
		err := h.db.QueryRow(`SELECT
 COALESCE((SELECT SUM(bytes + poster_bytes) FROM chat_media WHERE expired=0), 0) +
 COALESCE((SELECT SUM(bytes) FROM files WHERE ready=1), 0)`).Scan(&total)
		if err != nil || total <= limit {
			return
		}

		var (
			hasChat       bool
			chatMsgID     int64
			chatChannel   string
			chatCreatedMs int64
			chatObject    string
			chatPoster    string
		)
		err = h.db.QueryRow(`SELECT a.message, m.channel, m.created, a.object, COALESCE(a.poster,'')
 FROM chat_media a
 JOIN messages m ON m.id = a.message
 WHERE a.expired = 0 AND a.message <> ?
 ORDER BY m.created ASC, a.message ASC
 LIMIT 1`, keepChatMsg).Scan(&chatMsgID, &chatChannel, &chatCreatedMs, &chatObject, &chatPoster)
		if err == nil {
			hasChat = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return
		}

		var (
			hasFile        bool
			fileRowID      int64
			fileID         string
			fileCreatedSec int64
		)
		err = h.db.QueryRow(`SELECT rowid, id, created
 FROM files
 WHERE ready = 1 AND id <> ?
 ORDER BY created ASC, rowid ASC
 LIMIT 1`, keepFileID).Scan(&fileRowID, &fileID, &fileCreatedSec)
		if err == nil {
			hasFile = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return
		}

		if !hasChat && !hasFile {
			return
		}

		if hasChat && (!hasFile || chatCreatedMs <= fileCreatedSec*1000) {
			if !h.evictChatMedia(chatMsgID, chatChannel, chatObject, chatPoster) {
				return
			}
		} else {
			res, err := h.db.Exec(`DELETE FROM files WHERE id=? AND ready=1`, fileID)
			if err != nil {
				return
			}
			if n, _ := res.RowsAffected(); n > 0 {
				h.removeOfflineFile(fileID)
			}
		}
	}
}

func (h *hub) evictChatMedia(msgID int64, channelID, object, poster string) bool {
	h.channels.Lock()
	tx, err := h.db.Begin()
	if err != nil {
		h.channels.Unlock()
		return false
	}
	res, err := tx.Exec(`UPDATE chat_media SET expired=1, poster='', poster_bytes=0 WHERE message=? AND expired=0`, msgID)
	var changed int64
	if err == nil {
		changed, _ = res.RowsAffected()
	}
	isDM := strings.HasPrefix(channelID, "dm-")
	var dmFirst, dmSecond string
	if err == nil && changed > 0 {
		if isDM {
			_ = tx.QueryRow(`SELECT first, second FROM direct_dialogs WHERE id=?`, channelID).Scan(&dmFirst, &dmSecond)
			_, err = tx.Exec(`UPDATE direct_dialogs SET changes=changes+1 WHERE id=?`, channelID)
		} else {
			_, err = tx.Exec(`UPDATE channels SET changes=changes+1 WHERE id=?`, channelID)
		}
	}
	if err != nil {
		_ = tx.Rollback()
		h.channels.Unlock()
		return false
	}
	if err = tx.Commit(); err != nil {
		h.channels.Unlock()
		return false
	}
	if changed > 0 {
		if isDM {
			if dmFirst != "" || dmSecond != "" {
				h.channels.directChanged(dmFirst, dmSecond)
			}
		} else {
			h.channels.changed()
		}
	}
	h.channels.Unlock()
	if changed > 0 {
		h.removeChatObject(object)
		h.removeChatPoster(poster)
	}
	return true
}
