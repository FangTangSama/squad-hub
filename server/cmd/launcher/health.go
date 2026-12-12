package main

import (
	"bytes"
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

func readJSON(req *http.Request, out any) error {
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

// Authenticate against the local LiveKit API. Count the data room too:
// a listener, a file transfer or a chat-only user can all be disrupted.
func online(dir string) (bool, error) {
	var cfg struct{ Key, Secret string }
	data, err := os.ReadFile(filepath.Join(dir, "hub.json"))
	if err != nil || json.Unmarshal(data, &cfg) != nil || cfg.Key == "" || cfg.Secret == "" {
		return false, errors.New("missing local LiveKit configuration")
	}
	now := time.Now().Unix()
	payload, _ := json.Marshal(map[string]any{"iss": cfg.Key, "sub": "squadhub-launcher", "nbf": now - 5, "exp": now + 30, "video": map[string]bool{"roomList": true}})
	enc := base64.RawURLEncoding.EncodeToString
	token := enc([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + enc(payload)
	mac := hmac.New(sha256.New, []byte(cfg.Secret))
	mac.Write([]byte(token))
	req, _ := http.NewRequest("POST", "http://127.0.0.1:7880/twirp/livekit.RoomService/ListRooms", bytes.NewBufferString("{}"))
	req.Header.Set("Authorization", "Bearer "+token+"."+enc(mac.Sum(nil)))
	req.Header.Set("Content-Type", "application/json")
	var result struct {
		Rooms []struct {
			Participants int `json:"num_participants"`
			Camel        int `json:"numParticipants"`
		}
	}
	if err := readJSON(req, &result); err != nil {
		return false, err
	}
	for _, r := range result.Rooms {
		if r.Participants > 0 || r.Camel > 0 {
			return true, nil
		}
	}
	return false, nil
}

func healthy(dir, version string) bool {
	req, _ := http.NewRequest("GET", "http://127.0.0.1:7460/health/ready", nil)
	var response struct{ Version string }
	if readJSON(req, &response) != nil || response.Version != version {
		return false
	}
	_, err := online(dir)
	return err == nil
}
