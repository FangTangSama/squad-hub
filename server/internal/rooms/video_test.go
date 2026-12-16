package rooms

import "testing"

func TestOnlyIdentifiedVideoMayBeSuppressed(t *testing.T) {
	for _, item := range []struct {
		t          roomTrack
		screen, ok bool
	}{
		{roomTrack{Sid: "TR_video", Type: float64(1), Source: float64(3)}, true, true},
		{roomTrack{Sid: "TR_camera", Type: "VIDEO", Source: "CAMERA"}, false, true},
		{roomTrack{Sid: "TR_mic", Type: "AUDIO", Source: "MICROPHONE"}, false, false},
		{roomTrack{Sid: "TR_shareaudio", Type: "AUDIO", Source: "SCREEN_SHARE_AUDIO"}, false, false},
		{roomTrack{Sid: "TR_mislabel", Type: "AUDIO", Source: "SCREEN_SHARE"}, false, false},
		{roomTrack{Sid: "TR_unknown", Type: "VIDEO", Source: "UNKNOWN"}, false, false},
		{roomTrack{Sid: "TR_muted", Type: "VIDEO", Source: "CAMERA", Muted: true}, false, false},
		{roomTrack{Sid: "", Type: "VIDEO", Source: "CAMERA"}, false, false},
	} {
		screen, ok := classifyVideo(item.t)
		if screen != item.screen || ok != item.ok {
			t.Fatal("incorrectly selected video candidate")
		}
	}
}
