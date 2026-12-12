package main

import (
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"time"
)

var release = "dev"

func routes() http.Handler { return routesAt(time.Now) }

func routesAt(now func() time.Time) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("POST /v1/rooms/{op}", &hub{now: now, rooms: make(map[string]*room)})
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(map[string]any{"service": "fntv-watch-together", "version": 1, "rooms": 1, "release": release})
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
	log.Fatal(server.Serve(ln))
}
