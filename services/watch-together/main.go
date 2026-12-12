package main

import (
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"time"
)

var release = "dev"

func routes() http.Handler { return routesAt(time.Now) }

func routesAt(now func() time.Time) http.Handler {
	mux := http.NewServeMux()
	key := os.Getenv("WATCH_TOGETHER_KEY")
	single := os.Getenv("WATCH_TOGETHER_SINGLE_NAS") == "1"
	if single && key == "" {
		panic("专用 NAS 模式需要 WATCH_TOGETHER_KEY")
	}
	if key != "" && (len(key) < 16 || len(key) > 128 || !validKey.MatchString(key)) {
		panic("WATCH_TOGETHER_KEY 需为 16 至 128 位字母、数字、下划线或短横线")
	}
	matches := func(r *http.Request) bool {
		return key == "" || subtle.ConstantTimeCompare([]byte(key), []byte(r.Header.Get("X-FNTV-Room-Key"))) == 1
	}
	rooms := &hub{now: now, rooms: make(map[string]*room)}
	mux.HandleFunc("POST /v1/rooms/{op}", func(w http.ResponseWriter, r *http.Request) {
		if !matches(r) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		// 仅在管理员为单台 NAS 显式启用密钥保护后，允许内外网地址共用房间。
		if single {
			r.Header.Set("X-FNTV-Library", singleLibrary)
		}
		rooms.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-FNTV-Room-Key") != "" && !matches(r) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(map[string]any{"service": "fntv-watch-together", "version": 1, "rooms": 1, "photos": 1, "keyRequired": key != "", "release": release})
	})
	return mux
}

func main() {
	addr := flag.String("listen", "127.0.0.1:8787", "HTTP 监听地址")
	flag.Parse()
	server := &http.Server{
		Addr:              *addr,
		Handler:           routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	ln, err := net.Listen("tcp", server.Addr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("一起看服务监听 %s", ln.Addr())
	if dir := os.Getenv("WATCH_TOGETHER_TLS_DIR"); dir != "" {
		server.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
		log.Fatal(server.ServeTLS(ln, dir+"/cert.pem", dir+"/key.pem"))
	}
	log.Fatal(server.Serve(ln))
}
