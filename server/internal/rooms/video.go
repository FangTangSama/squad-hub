package rooms

import (
	"context"
	"errors"
	"strings"
)

type roomTrack struct {
	Sid    string
	Type   any
	Source any
	Muted  bool
	Width  uint32
	Height uint32
}

type Video struct {
	Room, User, Session, Track string
	Screen                     bool
	Pixels                     uint64
}

func classifyVideo(t roomTrack) (screen, valid bool) {
	if t.Muted || !strings.HasPrefix(t.Sid, "TR_") || (t.Type != "VIDEO" && t.Type != float64(1)) {
		return false, false
	}
	switch t.Source {
	case "SCREEN_SHARE", float64(3):
		return true, true
	case "CAMERA", float64(1):
		return false, true
	}
	return false, false
}

func listParticipants(ctx context.Context, dir, room string) ([]participant, error) {
	var list struct{ Participants []participant }
	err := roomRPC(ctx, dir, room, "ListParticipants", map[string]any{}, &list)
	return list.Participants, err
}

func VideoTracks(ctx context.Context, dir string, allowed func(string) bool) ([]Video, error) {
	var found struct{ Rooms []struct{ Name string } }
	if e := roomRPC(ctx, dir, "", "ListRooms", map[string]any{}, &found); e != nil {
		return nil, e
	}
	result := []Video{}
	for _, room := range found.Rooms {
		if !allowed(room.Name) {
			continue
		}
		if e := ctx.Err(); e != nil {
			return nil, e
		}
		peers, e := listParticipants(ctx, dir, room.Name)
		if e != nil {
			return nil, e
		}
		for _, p := range peers {
			if p.Identity == "" || !strings.HasPrefix(p.Sid, "PA_") {
				continue
			}
			for _, t := range p.Tracks {
				if screen, valid := classifyVideo(t); valid {
					result = append(result, Video{room.Name, p.Identity, p.Sid, t.Sid, screen, uint64(t.Width) * uint64(t.Height)})
				}
			}
		}
	}
	return result, nil
}

// RoomService's mutation names this exact track SID. The same account may
// have already rejoined; recheck the session and typed source before acting.
// Never modify a participant permission, remove a user or touch an audio track.
func MuteVerifiedVideo(ctx context.Context, dir string, v Video) error {
	peers, e := listParticipants(ctx, dir, v.Room)
	if e != nil {
		return e
	}
	for _, p := range peers {
		if p.Identity != v.User || p.Sid != v.Session {
			continue
		}
		for _, t := range p.Tracks {
			screen, valid := classifyVideo(t)
			if t.Sid != v.Track || !valid || screen != v.Screen {
				continue
			}
			var result struct{ Track roomTrack }
			e := roomRPC(ctx, dir, v.Room, "MutePublishedTrack", map[string]any{"identity": v.User, "track_sid": v.Track, "muted": true}, &result)
			if e == nil && (result.Track.Sid != v.Track || !result.Track.Muted) {
				return errors.New("mute not confirmed")
			}
			return e
		}
	}
	return errors.New("stale or unidentified video track")
}
