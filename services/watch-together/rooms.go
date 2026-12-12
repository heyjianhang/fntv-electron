package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image/jpeg"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

type profile struct {
	Nickname string `json:"nickname"`
	Avatar   string `json:"avatar"`
}
type member struct {
	profile
	ID    string `json:"id"`
	photo string
	token string
	seen  time.Time
	seq   uint64
}
type playback struct {
	Position float64 `json:"position"`
	Paused   bool    `json:"paused"`
	Rate     float64 `json:"rate"`
}
type movie struct {
	Item  string `json:"item"`
	Media string `json:"media"`
	Title string `json:"title"`
	playback
}
type summary struct {
	Code    string   `json:"code"`
	Title   string   `json:"title"`
	Members []member `json:"members"`
}
type room struct {
	movie
	code, library string
	members       []member
	private       bool
	updated       time.Time
	version       uint64
	changes       chan struct{}
	events        []activity
}
type hub struct {
	sync.Mutex
	now   func() time.Time
	rooms map[string]*room
}
type request struct {
	profile
	Member  string   `json:"member"`
	Code    string   `json:"code"`
	Movie   movie    `json:"movie"`
	Private bool     `json:"private"`
	Since   uint64   `json:"since"`
	Seq     uint64   `json:"seq"`
	Action  string   `json:"action"`
	State   playback `json:"state"`
}

const singleLibrary = "0000000000000000000000000000000000000000000000000000000000000000"

var validKey = regexp.MustCompile("^[a-zA-Z0-9_-]+$")
var libraryID = regexp.MustCompile("^[0-9a-f]{64}$")
var guid = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")
var avatarID = regexp.MustCompile("^(initial|fox|panda|cat|penguin|koala|frog)$")

const jpegPrefix = "data:image/jpeg;base64,"

// 只接收客户端裁切后的缩略图。重新编码以丢弃元数据和附加内容。
func normalizePhoto(input string) string {
	if len(input) > 16384 || !strings.HasPrefix(input, jpegPrefix) {
		return ""
	}
	b, err := base64.StdEncoding.Strict().DecodeString(input[len(jpegPrefix):])
	if err != nil {
		return ""
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width != 96 || cfg.Height != 96 {
		return ""
	}
	img, err := jpeg.Decode(bytes.NewReader(b))
	if err != nil {
		return ""
	}
	var out bytes.Buffer
	if jpeg.Encode(&out, img, &jpeg.Options{Quality: 82}) != nil {
		return ""
	}
	return jpegPrefix + base64.StdEncoding.EncodeToString(out.Bytes())
}

func validText(s string, limit int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= limit && !strings.ContainsFunc(s, func(c rune) bool {
		return unicode.IsControl(c) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)
	})
}
func (p playback) valid() bool {
	return p.Position >= 0 && p.Position <= 604800 && p.Rate >= 0.1 && p.Rate <= 8
}
func secret(n int) []byte { b := make([]byte, n); rand.Read(b); return b }

func (h *hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	lib := r.Header.Get("X-FNTV-Library")
	op := r.PathValue("op")
	input := request{}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24576))
	decoder.DisallowUnknownFields()
	if !libraryID.MatchString(lib) || r.Header.Get("Content-Type") != "application/json" || decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF {
		w.WriteHeader(400)
		return
	}
	auth := r.Header.Get("Authorization")
	key := ""
	if strings.HasPrefix(auth, "Bearer ") {
		key = strings.TrimPrefix(auth, "Bearer ")
	}
	result, status := h.handle(op, lib, input, key)
	if wait, ok := result.(chan struct{}); ok {
		select {
		case <-wait:
		case <-time.After(4 * time.Second):
		case <-r.Context().Done():
			return
		}
		result, status = h.handle("snapshot", lib, input, key)
	}
	w.WriteHeader(status)
	if result != nil {
		json.NewEncoder(w).Encode(result)
	}
}

func (h *hub) handle(op, lib string, in request, key string) (any, int) {
	h.Lock()
	defer h.Unlock()
	now := h.now()
	h.expire(now)
	if op == "list" {
		list := make([]summary, 0)
		for _, room := range h.rooms {
			if room.library == lib && !room.private {
				list = append(list, summary{room.code, room.Title, append([]member(nil), room.members...)})
			}
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Code < list[j].Code })
		return map[string]any{"rooms": list}, 200
	}
	current := h.rooms[in.Code]
	if op != "create" && (current == nil || current.library != lib) {
		return nil, 404
	}
	if op == "avatar" {
		for _, m := range current.members {
			if m.ID == in.Member && m.photo != "" {
				return map[string]string{"image": m.photo}, 200
			}
		}
		return nil, 404
	}
	if op == "inspect" {
		return map[string]string{"item": current.Item, "media": current.Media}, 200
	}
	if op != "create" && op != "join" {
		return current.act(op, in, key, now)
	}
	photo := ""
	if !avatarID.MatchString(in.Avatar) {
		photo = normalizePhoto(in.Avatar)
		if photo == "" {
			return nil, 400
		}
		in.Avatar = "photo"
	}
	if !validText(in.Nickname, 64) {
		return nil, 400
	}
	if op == "create" {
		m := in.Movie
		if !guid.MatchString(m.Item) || !guid.MatchString(m.Media) || !validText(m.Title, 200) || !m.playback.valid() {
			return nil, 400
		}
		if len(h.rooms) >= 128 {
			return nil, 429
		}
		code := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(secret(8))
		if h.rooms[code] != nil {
			return nil, 409
		}
		current = &room{movie: m, code: code, library: lib, private: in.Private, updated: now, changes: make(chan struct{})}
		h.rooms[code] = current
	}
	if len(current.members) >= 32 {
		return nil, 409
	}
	me := member{profile: in.profile, photo: photo, ID: hex.EncodeToString(secret(8)), token: hex.EncodeToString(secret(32)), seen: now}
	current.members = append(current.members, me)
	current.record(me, "join", 0)
	result := current.snapshot(current.version, now)
	result["token"] = me.token
	result["id"] = me.ID
	return result, 200
}

type activity struct {
	Version  uint64  `json:"version"`
	Actor    member  `json:"actor"`
	Action   string  `json:"action"`
	Position float64 `json:"position"`
}

func (r *room) record(m member, action string, pos float64) {
	m.photo = ""
	r.version++
	if len(r.events) >= 32 {
		r.events = r.events[1:]
	}
	r.events = append(r.events, activity{r.version, m, action, pos})
	close(r.changes)
	r.changes = make(chan struct{})
}

func (r *room) position(now time.Time) float64 {
	pos := r.Position
	if !r.Paused {
		pos += now.Sub(r.updated).Seconds() * r.Rate
	}
	return pos
}

func (r *room) snapshot(since uint64, now time.Time) map[string]any {
	pos := r.position(now)
	events := make([]activity, 0)
	for _, e := range r.events {
		if e.Version > since {
			events = append(events, e)
		}
	}
	return map[string]any{"code": r.code, "members": append([]member(nil), r.members...), "version": r.version,
		"position": pos, "paused": r.Paused, "rate": r.Rate, "events": events, "private": r.private}
}

func (r *room) act(op string, in request, key string, now time.Time) (any, int) {
	for i := range r.members {
		m := &r.members[i]
		if m.token != key {
			continue
		}
		m.seen = now
		switch op {
		case "watch", "snapshot":
			if op == "watch" && in.Since == r.version {
				return r.changes, 200
			}
			return r.snapshot(in.Since, now), 200
		case "leave":
			r.remove(i)
			return struct{}{}, 200
		case "control":
			switch in.Action {
			case "play", "pause", "seek", "rate", "ended":
			default:
				return nil, 400
			}
			if !in.State.valid() || in.Seq == 0 {
				return nil, 400
			}
			if in.Seq > m.seq {
				if in.Action == "seek" && in.State.Position < r.position(now) {
					in.Action = "rewind"
				}
				m.seq = in.Seq
				r.playback = in.State
				r.updated = now
				r.record(*m, in.Action, in.State.Position)
			}
			return r.snapshot(in.Since, now), 200
		default:
			return nil, 404
		}
	}
	return nil, 401
}

func (r *room) remove(i int) {
	r.record(r.members[i], "leave", 0)
	r.members = append(r.members[:i], r.members[i+1:]...)
}

// 心跳由长轮询维持。客户端崩溃、掉线或休眠后，过期成员不能继续控制播放。
func (h *hub) expire(now time.Time) {
	for code, r := range h.rooms {
		for i := len(r.members) - 1; i >= 0; i-- {
			if now.Sub(r.members[i].seen) > 30*time.Second {
				r.remove(i)
			}
		}
		if len(r.members) == 0 {
			delete(h.rooms, code)
		}
	}
}
