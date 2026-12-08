package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"time"
)

var release = "dev"

func routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(map[string]any{"service": "fntv-watch-together", "version": 1, "release": release})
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
	}
	log.Printf("一起看服务监听 %s", *addr)
	log.Fatal(server.ListenAndServe())
}
