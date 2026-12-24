package main

import (
	"database/sql"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
)

//go:embed all:web
//go:embed app/src/main/assets/www/words.js
var assets embed.FS

const (
	port   = ":10004"
	dbFile = "snake_english.db"
)

func main() {
	// 初始化内嵌 SQLite 数据库
	db, err := InitDB(dbFile)
	if err != nil {
		log.Fatalf("[FATAL] 初始化数据库失败: %v", err)
	}
	defer db.Close()

	// API 路由
	http.HandleFunc("/api/grades", handleGrades(db))
	http.HandleFunc("/api/words", handleWords(db))
	// 双人对战信令（WebRTC P2P，服务器仅中转握手信息）
	http.HandleFunc("/ws", handleSignaling)

	// 静态资源（HTML / CSS / JS 全部内嵌）
	staticSub, err := fs.Sub(assets, "web")
	if err != nil {
		log.Fatalf("[FATAL] 无法访问静态资源: %v", err)
	}
	http.Handle("/", http.FileServer(http.FS(staticSub)))

	log.Printf("[SERVER] 贪吃蛇学英语服务已启动: http://localhost%s", port)
	if err := http.ListenAndServe(port, nil); err != nil {
		log.Fatalf("[FATAL] 服务启动失败: %v", err)
	}
}

// handleGrades 返回所有词库级别摘要
func handleGrades(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		grades, err := QueryGrades(db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, grades)
	}
}

// handleWords 返回指定词库级别的所有单词
func handleWords(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		grade := r.URL.Query().Get("grade")
		if grade == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 grade 参数"})
			return
		}
		words, err := QueryWords(db, grade)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, words)
	}
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
