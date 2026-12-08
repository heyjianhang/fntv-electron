package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHealthContract(t *testing.T) {
	result := httptest.NewRecorder()
	routes().ServeHTTP(result, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if result.Code != http.StatusOK || result.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("健康检查响应异常 %d %v", result.Code, result.Header())
	}
	var health struct {
		Service string
		Version int
	}
	if err := json.NewDecoder(result.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	if health.Service != "fntv-watch-together" || health.Version != 1 {
		t.Fatalf("健康检查标识异常 %+v", health)
	}
}
