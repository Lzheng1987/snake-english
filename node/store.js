'use strict';

// store.js - 词库加载与查询。
// 与 Go 版 SQLite 数据库对外提供的数据一致：grades 摘要 + 按级别查询 words。
// Node.js 版直接将内嵌的 words.js 解析到内存，零外部依赖、无需写文件。

const fs = require('fs');
const path = require('path');

// 依次查找词库文件：部署产物（同目录 words.js）与仓库结构（app/src/main/assets/www/words.js）
function findWordsFile() {
  const candidates = [];
  if (process.env.WORDS_FILE) candidates.push(process.env.WORDS_FILE);
  candidates.push(path.join(__dirname, 'words.js'));
  candidates.push(path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'www', 'words.js'));
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  throw new Error('找不到词库文件 words.js，已检查: ' + candidates.join(', '));
}

// parseWordsJS 从 words.js 文本中提取 JSON 数组并解析
function parseWordsJS(content) {
  const start = content.indexOf('[');
  const end = content.lastIndexOf(']');
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('words.js 中找不到词库 JSON 数组');
  }
  const grades = JSON.parse(content.slice(start, end + 1));
  if (!Array.isArray(grades)) {
    throw new Error('words.js 词库数据格式错误');
  }
  return grades;
}

function createStore() {
  const file = findWordsFile();
  const raw = fs.readFileSync(file, 'utf8');
  const rawGrades = parseWordsJS(raw);

  const grades = [];
  const wordsByGrade = new Map();
  let total = 0;

  for (const g of rawGrades) {
    const words = (Array.isArray(g.words) ? g.words : []).map((w) => ({
      word: String(w.word == null ? '' : w.word),
      pos: String(w.pos == null ? '' : w.pos),
      meaning: String(w.meaning == null ? '' : w.meaning),
    }));
    wordsByGrade.set(String(g.key), words);
    grades.push({
      key: String(g.key),
      name: String(g.name == null ? '' : g.name),
      desc: String(g.desc == null ? '' : g.desc),
      count: words.length,
    });
    total += words.length;
  }

  grades.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  return {
    file,
    grades,
    wordsByGrade,
    total,
    queryGrades() {
      return grades;
    },
    queryWords(gradeKey) {
      return wordsByGrade.get(gradeKey) || [];
    },
  };
}

module.exports = { createStore, parseWordsJS };
