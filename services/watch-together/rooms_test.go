package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const exampleMovie = `{"item":"item_a","media":"file_a","title":"银河","position":12,"paused":true,"rate":1}`
const create = `{"nickname":"小北","avatar":"fox","movie":` + exampleMovie + `}`
const join = `{"nickname":"南方","avatar":"cat"}`

func call(t *testing.T, h http.Handler, op, body, key, scope string, status int) map[string]any {
	t.Helper()
	r := httptest.NewRequest("POST", "/v1/rooms/"+op, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-FNTV-Library", strings.Repeat(scope, 64))
	if key != "" {
		r.Header.Set("Authorization", "Bearer "+key)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s: got %d, want %d, %s", op, w.Code, status, w.Body.String())
	}
	if status != 200 {
		return nil
	}
	var response map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	return response
}

func TestDiscoverAndJoin(t *testing.T) {
	h := routes()
	a := call(t, h, "create", create, "", "a", 200)
	code := a["code"].(string)
	rooms := call(t, h, "list", "{}", "", "a", 200)["rooms"].([]any)
	if len(rooms) != 1 || rooms[0].(map[string]any)["title"] != "银河" {
		t.Fatal("未列出影片")
	}
	for _, field := range []string{"token", "media", "item", "position"} {
		if _, ok := rooms[0].(map[string]any)[field]; ok {
			t.Fatal("列表泄漏", field)
		}
	}
	if len(call(t, h, "list", "{}", "", "b", 200)["rooms"].([]any)) != 0 {
		t.Fatal("跨库可见")
	}
	call(t, h, "join", withCode(code, join), "", "b", 404)
	b := call(t, h, "join", withCode(code, join), "", "a", 200)
	if len(b["members"].([]any)) != 2 || b["token"] == a["token"] || b["position"] != float64(12) {
		t.Fatal("加入未同步")
	}
}
func withCode(code, body string) string { return `{"code":"` + code + `",` + body[1:] }

func TestPrivateRoomControlsAndDeparture(t *testing.T) {
	h := routes()
	a := call(t, h, "create", strings.Replace(create, "{", `{"private":true,`, 1), "", "a", 200)
	code, key := a["code"].(string), a["token"].(string)
	if len(call(t, h, "list", "{}", "", "a", 200)["rooms"].([]any)) != 0 {
		t.Fatal("邀请房间不应出现在列表")
	}
	if call(t, h, "inspect", `{"code":"`+code+`"}`, "", "a", 200)["media"] != "file_a" {
		t.Fatal("预检失败")
	}
	b := call(t, h, "join", withCode(code, join), "", "a", 200)
	control := withCode(code, `{"action":"seek","state":{"position":42,"paused":true,"rate":1},"seq":1}`)
	call(t, h, "control", control, "invalid", "a", 401)
	call(t, h, "control", control, b["token"].(string), "a", 200)
	data := call(t, h, "watch", withCode(code, `{"since":1}`), key, "a", 200)
	if data["position"] != float64(42) || len(data["events"].([]any)) != 2 {
		t.Fatal("未收到加入和跳转事件", data)
	}
	call(t, h, "control", withCode(code, `{"seq":2,"action":"play","state":{"position":42,"paused":false,"rate":1.5}}`), b["token"].(string), "a", 200)
	call(t, h, "control", control, b["token"].(string), "a", 200)
	data = call(t, h, "watch", withCode(code, `{"since":2}`), key, "a", 200)
	if data["paused"] != false || data["position"].(float64) < 42 || data["rate"] != 1.5 {
		t.Fatal("旧指令覆盖新状态")
	}
	quit := `{"code":"` + code + `"}`
	call(t, h, "leave", quit, key, "a", 200)
	call(t, h, "watch", quit, key, "a", 401)
	after := call(t, h, "watch", quit, b["token"].(string), "a", 200)
	if len(after["members"].([]any)) != 1 {
		t.Fatal("房主返回后没有保留其他成员")
	}
	call(t, h, "leave", quit, b["token"].(string), "a", 200)
	call(t, h, "inspect", quit, "", "a", 404)
}

func TestPresenceTimeout(t *testing.T) {
	now := time.Now()
	h := routesAt(func() time.Time { return now })
	a := call(t, h, "create", create, "", "a", 200)
	code := a["code"].(string)
	b := call(t, h, "join", withCode(code, join), "", "a", 200)
	query := `{"code":"` + code + `"}`
	now = now.Add(20 * time.Second)
	call(t, h, "watch", query, b["token"].(string), "a", 200)
	now = now.Add(11 * time.Second)
	after := call(t, h, "watch", query, b["token"].(string), "a", 200)
	if len(after["members"].([]any)) != 1 {
		t.Fatal("过期成员未被移除")
	}
	call(t, h, "watch", query, a["token"].(string), "a", 401)
	now = now.Add(31 * time.Second)
	call(t, h, "inspect", query, "", "a", 404)
}
