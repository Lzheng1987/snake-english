# 🐍 贪吃蛇学英语 (Snake English) - Web 版

> 在游戏中记忆单词，让学习变得有趣又高效

将经典贪吃蛇游戏与英语单词学习深度融合的 Web 应用，提供 **Go** 与 **Node.js** 两套服务端实现，功能与接口完全一致。Go 版内嵌 SQLite 数据库与 HTML/CSS/JS 前端资源，编译为单一可执行文件；Node.js 版零外部依赖，兼容 Node.js 20。

---

## ✨ 核心特性

- 🎮 **三种游戏模式**：基础 / 进阶 / 大师，循序渐进强化记忆
- 📚 **七级分级词库**：L0-L6，约 12000 词，从日常高频词到学术词汇
- 🗄️ **内嵌 SQLite 数据库**：Go 版词库持久化存储，启动时自动初始化
- 📦 **单一二进制**：Go 版 HTML/CSS/JS/词库数据全部内嵌，编译后只需一个可执行文件
- 🌐 **零外部依赖**：Go 版无需 CGO；Node.js 版仅使用内置模块，兼容 Node.js 20

---

## 🚀 快速开始

### 环境要求

- Go 1.22+

### 编译运行

```bash
# 1. 下载依赖
go mod tidy

# 2. 编译
go build -o snake-english.exe .

# 3. 运行
./snake-english.exe
```

或直接运行（不编译）：

```bash
go run .
```

启动后访问：**http://localhost:10004**

### Node.js 版运行

环境要求：Node.js 20+（零外部依赖，无需 `npm install`）

```bash
node node/server.js
```

默认监听 `0.0.0.0:10004`，可通过环境变量覆盖：

```bash
PORT=8080 node node/server.js
```

Node.js 版复用 `web/` 前端资源与 `app/src/main/assets/www/words.js` 词库，启动时直接加载到内存，提供与 Go 版一致的 `/api/grades`、`/api/words` 接口及 `/ws` 双人对战信令服务。

### API 接口

| 接口 | 说明 |
|------|------|
| `GET /api/grades` | 获取所有词库级别摘要 |
| `GET /api/words?grade=L0` | 获取指定词库的所有单词 |

---

## 📂 项目结构

```
snake-english-web/
├── main.go                              # HTTP 服务 + API 路由 + 内嵌资源
├── db.go                                # SQLite 数据库初始化与查询
├── go.mod                               # Go 模块定义
├── web/                                 # 内嵌前端资源 (go:embed)
│   ├── index.html                       # 游戏主页面
│   ├── style.css                        # 样式表
│   ├── game.js                          # 游戏核心逻辑
│   └── product.html                     # 产品介绍页
├── app/src/main/assets/www/words.js     # 词库源数据 (go:embed，首次启动导入到 SQLite)
├── node/                                # Node.js 版服务端 (零外部依赖)
│   ├── server.js                        # HTTP 服务 + API 路由 + 静态资源
│   ├── store.js                         # 词库加载与查询 (内存存储)
│   ├── room.js                          # 双人对战房间管理与信令中转
│   ├── ws.js                            # 最小化 WebSocket 服务端实现
│   ├── package.json
│   └── package-lock.json
├── LICENSE
└── README.md
```

---

## 🛠 技术栈

| 层级 | 技术 | 说明 |
|------|------|------|
| 后端 | Go + net/http / Node.js 20 | 标准库 HTTP 服务器，端口 10004 |
| 数据库 | SQLite (modernc.org/sqlite) / 内存 | Go 版持久化；Node.js 版启动时加载词库到内存 |
| 前端 | HTML5 Canvas + 原生 JS | 16×16 网格，逐帧渲染 |
| 资源嵌入 | go:embed | Go 版将 HTML/CSS/JS/词库全部内嵌 |

---

## 🎮 游戏模式

### 基础模式
- 字母逐个出现在游戏区
- 按单词字母顺序吃掉字母
- 适合零基础入门

### 进阶模式
- 单词所有字母一次性散落在游戏区
- 必须按顺序吃掉字母，顺序错误立即失败
- 新单词出现 5 秒后字母平滑隐藏

### 大师模式
- 全程隐藏英文（显示 `?`）
- 游戏失败后揭示当前单词正确字母
- 适合高级学习者和考前冲刺

---

## 📚 词库分级

| 级别 | 名称 | 词汇量 | 内容描述 |
|------|------|--------|----------|
| L0 | 零基础启蒙 | ~300 词 | 数字、颜色、动物、家庭成员、日常动作 |
| L1 | 初级入门 (A1) | ~500 词 | 衣食住行基础名词，简单形容词 |
| L2 | 初级进阶 (A2) | ~800 词 | 日常社交、情绪、出行、购物 |
| L3 | 中级基础 (B1) | ~1600 词 | 观点表达、校园、工作、健康 |
| L4 | 中级高阶 (B2) | ~2300 词 | 议论文常用词、学术基础词汇 |
| L5 | 高级 (C1) | ~3000 词 | 学术词汇、书面同义替换 |
| L6 | 精通 (C2) | ~3500 词 | 地道书面词、文学词汇 |

**累计约 12000 词**，首次启动时自动从内嵌的 `words.js` 导入到 SQLite 数据库。

---

## 📄 License

MIT License - 详见 [LICENSE](LICENSE)
