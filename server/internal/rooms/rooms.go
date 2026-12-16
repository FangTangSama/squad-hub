// Package rooms provides local-only, authenticated LiveKit state queries.
package rooms

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

var local = &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func ReadJSON(req *http.Request, out any) error {
	resp, err := local.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return errors.New("health check returned " + resp.Status)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out)
}

// Authenticate against the local LiveKit API without forwarding credentials.
func roomRPC(ctx context.Context, dir, room, method string, input map[string]any, out any) error {
	var cfg struct{ Key, Secret string }
	data, err := os.ReadFile(filepath.Join(dir, "hub.json"))
	if err != nil || json.Unmarshal(data, &cfg) != nil || cfg.Key == "" || cfg.Secret == "" {
		return errors.New("missing local LiveKit configuration")
	}
	grant := map[string]any{"roomList": true}
	if room != "" {
		grant = map[string]any{"roomAdmin": true, "room": room}
		input["room"] = room
	}
	body, _ := json.Marshal(input)
	now := time.Now().Unix()
	payload, _ := json.Marshal(map[string]any{"iss": cfg.Key, "sub": "squadhub-launcher", "nbf": now - 5, "exp": now + 30, "video": grant})
	enc := base64.RawURLEncoding.EncodeToString
	token := enc([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + enc(payload)
	mac := hmac.New(sha256.New, []byte(cfg.Secret))
	mac.Write([]byte(token))
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://127.0.0.1:7880/twirp/livekit.RoomService/"+method, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token+"."+enc(mac.Sum(nil)))
	req.Header.Set("Content-Type", "application/json")
	return ReadJSON(req, out)
}

func roomQuery(dir, room string, out any) error {
	method := "ListRooms"
	if room != "" {
		method = "ListParticipants"
	}
	return roomRPC(context.Background(), dir, room, method, map[string]any{}, out)
}

type Activity struct {
	Online int
	Voice  int
	Live   int
	Data   map[string]string
}

type participant struct {
	Identity string
	Sid      string
	Tracks   []roomTrack
}

// ParticipantSID identifies this specific voice connection, not a later rejoin.
func ParticipantSID(dir, room, user string) (string, error) {
	var list struct{ Participants []participant }
	if err := roomQuery(dir, room, &list); err != nil {
		return "", err
	}
	for _, p := range list.Participants {
		if p.Identity == user {
			return p.Sid, nil
		}
	}
	return "", nil
}

// ParticipantSIDs reports active data-room identities for ephemeral presence.
func ParticipantSIDs(dir, room string) (map[string]string, error) {
	var list struct{ Participants []participant }
	if err := roomQuery(dir, room, &list); err != nil {
		return nil, err
	}
	result := make(map[string]string, len(list.Participants))
	for _, p := range list.Participants {
		if p.Identity != "" && p.Sid != "" {
			result[p.Identity] = p.Sid
		}
	}
	return result, nil
}

func Inspect(dir string) (Activity, error) {
	return inspect(func(name string, result any) error { return roomQuery(dir, name, result) })
}

func inspect(query func(string, any) error) (Activity, error) {
	var result struct{ Rooms []struct{ Name string } }
	var status Activity
	if err := query("", &result); err != nil {
		return status, err
	}
	users := make(map[string]bool)
	status.Data = make(map[string]string)
	for _, room := range result.Rooms {
		if room.Name == "" {
			return status, errors.New("unknown room")
		}
		// ListRooms counts can lag behind joins. Always ask for actual participants,
		// including muted microphones, listeners and private media rooms.
		var list struct{ Participants []participant }
		if err := query(room.Name, &list); err != nil {
			return status, err
		}
		for _, p := range list.Participants {
			if p.Identity == "" || p.Sid == "" {
				return status, errors.New("incomplete participant")
			}
			users[p.Identity] = true
			if room.Name == "squad-files" {
				status.Data[p.Identity] = p.Sid
				continue
			}
			status.Voice++
			for _, track := range p.Tracks {
				switch track.Source {
				case "CAMERA", "SCREEN_SHARE", float64(1), float64(3):
					status.Live++
				default:
					continue
				}
				break
			}
		}
	}
	status.Online = len(users)
	return status, nil
}
