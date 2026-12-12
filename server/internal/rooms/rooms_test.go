package rooms

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestActivity(t *testing.T) {
	data := map[string]string{
		"":            `{"rooms":[{"name":"squad-files","numParticipants":2},{"name":"private","numParticipants":0}]}`,
		"squad-files": `{"participants":[{"identity":"chat","sid":"a"},{"identity":"listener","sid":"b"}]}`,
		"private":     `{"participants":[{"identity":"listener","sid":"c"},{"identity":"host","sid":"d","tracks":[{"source":"SCREEN_SHARE"},{"source":"SCREEN_SHARE_AUDIO"}]}]}`,
	}
	query := func(name string, out any) error {
		if data[name] == "" {
			return errors.New("missing room")
		}
		return json.Unmarshal([]byte(data[name]), out)
	}
	s, err := inspect(query)
	if err != nil || s.Online != 3 || s.Voice != 2 || s.Live != 1 || s.Data["chat"] != "a" {
		t.Fatal(s, err)
	}
	delete(data, "private")
	if _, err := inspect(query); err == nil {
		t.Fatal("unexpected idle on query failure")
	}
	data["private"] = "{}"
	if s, err = inspect(query); err != nil || s.Voice != 0 || s.Online != 2 {
		t.Fatal(s, err)
	}
}
