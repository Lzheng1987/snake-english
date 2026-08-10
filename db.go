package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"strings"

	_ "modernc.org/sqlite"
)

// Word 表示一个单词条目
type Word struct {
	Word    string `json:"word"`
	Pos     string `json:"pos"`
	Meaning string `json:"meaning"`
}

// Grade 表示一个词库级别
type Grade struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	Desc  string `json:"desc"`
	Count int    `json:"count"`
	Words []Word `json:"words"`
}

// GradeInfo 是不包含单词列表的词库摘要
type GradeInfo struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	Desc  string `json:"desc"`
	Count int    `json:"count"`
}

// InitDB 初始化 SQLite 数据库。如果数据库为空则从内嵌的 words.js 导入词库数据。
func InitDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open db: %w", err)
	}

	// 限制连接数，避免 SQLite 并发写冲突
	db.SetMaxOpenConns(1)

	// 启用 WAL 模式以获得更好的并发读性能
	if _, err := db.Exec("PRAGMA journal_mode=WAL"); err != nil {
		return nil, fmt.Errorf("set WAL: %w", err)
	}

	if err := createTables(db); err != nil {
		return nil, fmt.Errorf("create tables: %w", err)
	}

	// 检查是否已有数据
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM grades").Scan(&count); err != nil {
		return nil, fmt.Errorf("count grades: %w", err)
	}
	if count > 0 {
		log.Printf("[DB] 数据库已存在数据 (%d 个词库级别)，跳过导入", count)
		return db, nil
	}

	// 首次启动：从内嵌的 words.js 导入
	grades, err := loadEmbeddedGrades()
	if err != nil {
		return nil, fmt.Errorf("load embedded grades: %w", err)
	}
	if err := importGrades(db, grades); err != nil {
		return nil, fmt.Errorf("import grades: %w", err)
	}

	total := 0
	for _, g := range grades {
		total += len(g.Words)
	}
	log.Printf("[DB] 导入完成: %d 个词库级别, 共 %d 个单词", len(grades), total)
	return db, nil
}

func createTables(db *sql.DB) error {
	schema := `
CREATE TABLE IF NOT EXISTS grades (
    key   TEXT PRIMARY KEY,
    name  TEXT NOT NULL,
    desc  TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS words (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    grade_key TEXT NOT NULL,
    word      TEXT NOT NULL,
    pos       TEXT NOT NULL DEFAULT '',
    meaning   TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (grade_key) REFERENCES grades(key)
);
CREATE INDEX IF NOT EXISTS idx_words_grade ON words(grade_key);`
	_, err := db.Exec(schema)
	return err
}

func importGrades(db *sql.DB, grades []Grade) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	stmtG, err := tx.Prepare("INSERT INTO grades(key, name, desc, count) VALUES(?, ?, ?, ?)")
	if err != nil {
		return err
	}
	defer stmtG.Close()

	stmtW, err := tx.Prepare("INSERT INTO words(grade_key, word, pos, meaning) VALUES(?, ?, ?, ?)")
	if err != nil {
		return err
	}
	defer stmtW.Close()

	for _, g := range grades {
		if _, err := stmtG.Exec(g.Key, g.Name, g.Desc, len(g.Words)); err != nil {
			return fmt.Errorf("insert grade %s: %w", g.Key, err)
		}
		for _, w := range g.Words {
			if _, err := stmtW.Exec(g.Key, w.Word, w.Pos, w.Meaning); err != nil {
				return fmt.Errorf("insert word %q: %w", w.Word, err)
			}
		}
	}
	return tx.Commit()
}

// loadEmbeddedGrades 解析内嵌的 words.js，返回词库数据
func loadEmbeddedGrades() ([]Grade, error) {
	data, err := assets.ReadFile("app/src/main/assets/www/words.js")
	if err != nil {
		return nil, err
	}
	return parseWordsJS(string(data))
}

// parseWordsJS 从 words.js 文本中提取 JSON 数组并解析
func parseWordsJS(content string) ([]Grade, error) {
	content = strings.TrimSpace(content)
	start := strings.Index(content, "[")
	if start < 0 {
		return nil, fmt.Errorf("找不到 JSON 数组起始位置")
	}
	end := strings.LastIndex(content, "]")
	if end < 0 || end <= start {
		return nil, fmt.Errorf("找不到 JSON 数组结束位置")
	}
	jsonStr := content[start : end+1]
	var grades []Grade
	if err := json.Unmarshal([]byte(jsonStr), &grades); err != nil {
		return nil, fmt.Errorf("解析 JSON 失败: %w", err)
	}
	return grades, nil
}

// QueryGrades 返回所有词库摘要（不含单词列表）
func QueryGrades(db *sql.DB) ([]GradeInfo, error) {
	rows, err := db.Query("SELECT key, name, desc, count FROM grades ORDER BY key")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var grades []GradeInfo
	for rows.Next() {
		var g GradeInfo
		if err := rows.Scan(&g.Key, &g.Name, &g.Desc, &g.Count); err != nil {
			return nil, err
		}
		grades = append(grades, g)
	}
	return grades, rows.Err()
}

// QueryWords 返回指定词库的所有单词
func QueryWords(db *sql.DB, gradeKey string) ([]Word, error) {
	rows, err := db.Query("SELECT word, pos, meaning FROM words WHERE grade_key = ?", gradeKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var words []Word
	for rows.Next() {
		var w Word
		if err := rows.Scan(&w.Word, &w.Pos, &w.Meaning); err != nil {
			return nil, err
		}
		words = append(words, w)
	}
	return words, rows.Err()
}
