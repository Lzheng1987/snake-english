package main

// room.go - 双人对战房间管理 + WebRTC 信令中转。
// 游戏数据经 WebRTC DataChannel 在两端浏览器间 P2P 直传，
// 服务器仅在建立连接阶段转发 SDP Offer/Answer 与 ICE Candidate。

import (
	"encoding/json"
	"fmt"
	"log"
	"math/rand"
	"net/http"
	"sync"
	"time"
)

// sigMsg 信令通道上的 JSON 消息
// 客户端 -> 服务端: {t:"create"} {t:"join",code} {t:"sig",d:{kind,data}}
// 服务端 -> 客户端: {t:"created",code} {t:"joined",code} {t:"peer-join"}
//                  {t:"sig",d:{kind,data}} {t:"peer-left"} {t:"err",msg}
type sigMsg struct {
	T    string          `json:"t"`
	Code string          `json:"code,omitempty"`
	D    json.RawMessage `json:"d,omitempty"`
}

func (c *wsConn) writeJSON(v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.writeFrame(1, data)
}

// wsClient 一条信令连接（一个玩家）
type wsClient struct {
	ws   *wsConn
	role string // host | guest
	room *room
}

// room 一个对战房间
type room struct {
	code    string
	created time.Time
	mu      sync.Mutex
	host    *wsClient
	guest   *wsClient
}

var (
	roomsMu sync.Mutex
	rooms   = map[string]*room{}
)

// handleSignaling /ws 入口
func handleSignaling(w http.ResponseWriter, r *http.Request) {
	ws, err := upgradeWS(w, r)
	if err != nil {
		log.Printf("[WS] 升级失败: %v", err)
		return
	}
	log.Printf("[WS] 信令连接建立: %s", r.RemoteAddr)
	cl := &wsClient{ws: ws}
	stop := make(chan struct{})
	go ws.pingLoop(stop)
	defer func() {
		close(stop)
		cl.leaveRoom()
		_ = ws.conn.Close()
		log.Printf("[WS] 信令断开: %s", r.RemoteAddr)
	}()
	for {
		data, err := ws.readMessage()
		if err != nil {
			return
		}
		var m sigMsg
		if err := json.Unmarshal(data, &m); err != nil {
			_ = ws.writeJSON(map[string]string{"t": "err", "msg": "bad json"})
			continue
		}
		switch m.T {
		case "create":
			cl.createRoom()
		case "join":
			cl.joinRoom(m.Code)
		case "sig":
			cl.relaySig(m.D)
		default:
			_ = ws.writeJSON(map[string]string{"t": "err", "msg": "unknown type"})
		}
	}
}

// createRoom 创建房间，生成唯一 4 位房间号
func (c *wsClient) createRoom() {
	c.leaveRoom()
	roomsMu.Lock()
	var code string
	for {
		code = fmt.Sprintf("%d", 1000+rand.Intn(9000))
		if _, ok := rooms[code]; !ok {
			break
		}
	}
	r := &room{code: code, created: time.Now()}
	rooms[code] = r
	roomsMu.Unlock()

	r.mu.Lock()
	c.room = r
	c.role = "host"
	r.host = c
	r.mu.Unlock()
	_ = c.ws.writeJSON(map[string]any{"t": "created", "code": code})
	log.Printf("[ROOM] 房间 %s 已创建", code)
}

// joinRoom 凭房间号加入
func (c *wsClient) joinRoom(code string) {
	c.leaveRoom()
	roomsMu.Lock()
	r := rooms[code]
	roomsMu.Unlock()
	if r == nil {
		_ = c.ws.writeJSON(map[string]string{"t": "err", "msg": "房间不存在，请核对房间号"})
		return
	}
	r.mu.Lock()
	if r.host == nil || r.guest != nil {
		r.mu.Unlock()
		_ = c.ws.writeJSON(map[string]string{"t": "err", "msg": "房间已满或已失效"})
		return
	}
	r.guest = c
	r.mu.Unlock()

	c.room = r
	c.role = "guest"
	_ = c.ws.writeJSON(map[string]any{"t": "joined", "code": code})
	if r.host != nil {
		_ = r.host.ws.writeJSON(map[string]string{"t": "peer-join"})
	}
	log.Printf("[ROOM] 房间 %s 对手已加入", code)
}

// relaySig 将 SDP / ICE 消息原样转发给对手
func (c *wsClient) relaySig(d json.RawMessage) {
	r := c.room
	if r == nil || len(d) == 0 {
		return
	}
	r.mu.Lock()
	var peer *wsClient
	if r.host == c {
		peer = r.guest
	} else if r.guest == c {
		peer = r.host
	}
	r.mu.Unlock()
	if peer != nil {
		_ = peer.ws.writeJSON(map[string]json.RawMessage{"t": json.RawMessage(`"sig"`), "d": d})
	}
}

// leaveRoom 离开房间并通知对手
func (c *wsClient) leaveRoom() {
	r := c.room
	if r == nil {
		return
	}
	c.room = nil
	r.mu.Lock()
	var peer *wsClient
	if r.host == c {
		r.host = nil
		peer = r.guest
	} else if r.guest == c {
		r.guest = nil
		peer = r.host
	}
	empty := r.host == nil && r.guest == nil
	r.mu.Unlock()
	if empty {
		roomsMu.Lock()
		if rooms[r.code] == r {
			delete(rooms, r.code)
		}
		roomsMu.Unlock()
	}
	if peer != nil {
		_ = peer.ws.writeJSON(map[string]string{"t": "peer-left"})
	}
}

// roomJanitor 兜底清理僵尸房间
func roomJanitor() {
	for range time.Tick(2 * time.Minute) {
		roomsMu.Lock()
		for code, r := range rooms {
			r.mu.Lock()
			empty := r.host == nil && r.guest == nil
			r.mu.Unlock()
			if empty && time.Since(r.created) > 10*time.Minute {
				delete(rooms, code)
			}
		}
		roomsMu.Unlock()
	}
}

func init() { go roomJanitor() }
