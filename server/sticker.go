package main

import (
	"bytes"
	"encoding/binary"
	"image/png"
)

const stickerLimit = 160 << 10

func validSticker(data []byte) bool {
	if len(data) > stickerLimit {
		return false
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 320 || cfg.Height > 320 {
		return false
	}
	// Go's PNG decoder otherwise ignores animation chunks and trailing bytes.
	for off := 8; off+12 <= len(data); {
		n := binary.BigEndian.Uint32(data[off:])
		if n > uint32(len(data)-off-12) {
			return false
		}
		kind := string(data[off+4 : off+8])
		off += 12 + int(n)
		switch kind {
		case "acTL", "fcTL", "fdAT":
			return false
		case "IEND":
			if off != len(data) {
				return false
			}
			_, err = png.Decode(bytes.NewReader(data))
			return err == nil
		}
	}
	return false
}
