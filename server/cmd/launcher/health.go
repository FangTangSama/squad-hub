package main

import (
	"net/http"
	"squadhub/internal/rooms"
)

func online(dir string) (bool, error) {
	state, err := rooms.Inspect(dir)
	return state.Online > 0, err
}

func healthy(dir, version string) bool {
	req, _ := http.NewRequest("GET", "http://127.0.0.1:7460/health/ready", nil)
	var response struct{ Version string }
	if rooms.ReadJSON(req, &response) != nil || response.Version != version {
		return false
	}
	_, err := online(dir)
	return err == nil
}
