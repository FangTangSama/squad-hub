package main

import (
	"database/sql"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

func (h *hub) mentionable(c channel, author string) []string {
	var names []string
	for name := range h.Members {
		if name != author && h.allowed(c, name) {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	return names
}

func mentionBoundary(r rune, before bool) bool {
	if unicode.IsSpace(r) || strings.ContainsRune("，。！？、；：（）【】「」“”‘’", r) {
		return true
	}
	if before {
		return strings.ContainsRune("([{", r)
	}
	return strings.ContainsRune(".,!?;:)]}", r)
}

// Derive recipients from the actual saved text and current permissions. Positions
// are Unicode code point offsets, independent of UTF-8 or UTF-16 storage.
func (h *hub) setMentions(tx *sql.Tx, c channel, author string, id int64, text string) error {
	if _, err := tx.Exec("DELETE FROM mentions WHERE message=?", id); err != nil {
		return err
	}
	if !strings.Contains(text, "@") {
		return nil
	}
	names := h.mentionable(c, author)
	slices.SortFunc(names, func(a, b string) int { return len(b) - len(a) })
	pos := 0
	var prev rune
	for len(text) > 0 {
		r, n := utf8.DecodeRuneInString(text)
		if r == '@' && (pos == 0 || mentionBoundary(prev, true)) {
			for _, name := range names {
				tail, ok := strings.CutPrefix(text[1:], name)
				if !ok {
					continue
				}
				next, _ := utf8.DecodeRuneInString(tail)
				if tail != "" && !mentionBoundary(next, false) {
					continue
				}
				if _, err := tx.Exec("INSERT INTO mentions(message,pos,target,channel) VALUES(?,?,?,?)", id, pos, name, c.ID); err != nil {
					return err
				}
				n += len(name)
				pos += utf8.RuneCountInString(name)
				break
			}
		}
		prev = r
		pos++
		text = text[n:]
	}
	return nil
}
