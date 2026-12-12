package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http/httptest"
	"strings"
	"testing"
)

func portrait(t *testing.T, side int) string {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, side, side)), nil); err != nil {
		t.Fatal(err)
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b.Bytes())
}

func TestAvatarVisibilityAndLimits(t *testing.T) {
	h := routes()
	for _, invalid := range []string{"photo", "https://bad.invalid/image", "data:image/svg+xml;base64,PHN2Zz4=", portrait(t, 512), "data:image/jpeg;base64,/9j/"} {
		call(t, h, "create", strings.Replace(create, "fox", invalid, 1), "", "a", 400)
	}
	p := portrait(t, 96)
	a := call(t, h, "create", strings.Replace(create, "fox", p, 1), "", "a", 200)
	query := `{"code":"` + a["code"].(string) + `","member":"` + a["id"].(string) + `"}`
	call(t, h, "avatar", query, "", "b", 404)
	got := call(t, h, "avatar", query, "", "a", 200)
	if !strings.HasPrefix(got["image"].(string), "data:image/jpeg;base64,/9j/") {
		t.Fatal("头像格式错误")
	}
	list := call(t, h, "list", "{}", "", "a", 200)
	summary, _ := json.Marshal(list)
	if strings.Contains(string(summary), "base64") || !strings.Contains(string(summary), `"avatar":"photo"`) {
		t.Fatal("列表应只包含头像标记")
	}
	call(t, h, "leave", query, a["token"].(string), "a", 200)
	call(t, h, "avatar", query, "", "a", 404)
}

func TestGuardedRooms(t *testing.T) {
	t.Setenv("WATCH_TOGETHER_KEY", strings.Repeat("x", 32))
	t.Setenv("WATCH_TOGETHER_SINGLE_NAS", "1")
	h := routes()
	call(t, h, "list", "{}", "", "a", 403)
	for _, op := range []string{"create", "join", "inspect", "avatar", "watch", "control", "leave"} {
		r := httptest.NewRequest("POST", "/v1/rooms/"+op, strings.NewReader("{}"))
		r.Header.Set("X-FNTV-Room-Key", strings.Repeat("y", 32))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatal(op, w.Code)
		}
	}
}
