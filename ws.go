package main

// ws.go - 最小化 WebSocket (RFC 6455) 服务端实现，仅用于双人对战信令通道。
// 支持文本帧、Ping/Pong、Close，客户端消息恒为掩码文本小帧，满足信令场景。

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

type wsConn struct {
	conn net.Conn
	br   *bufio.Reader
	wmu  sync.Mutex
}

// upgradeWS 完成 HTTP -> WebSocket 协议升级
func upgradeWS(w http.ResponseWriter, r *http.Request) (*wsConn, error) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
		!strings.Contains(strings.ToLower(r.Header.Get("Connection")), "upgrade") {
		http.Error(w, "expected websocket upgrade", http.StatusBadRequest)
		return nil, errors.New("not a websocket request")
	}
	key := r.Header.Get("Sec-WebSocket-Key")
	if key == "" {
		http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
		return nil, errors.New("missing Sec-WebSocket-Key")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return nil, errors.New("hijack unsupported")
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return nil, err
	}
	sum := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := conn.Write([]byte(resp)); err != nil {
		conn.Close()
		return nil, err
	}
	return &wsConn{conn: conn, br: rw.Reader}, nil
}

// readMessage 读取一条完整文本消息；连接关闭返回 io.EOF
func (c *wsConn) readMessage() ([]byte, error) {
	for {
		var hdr [2]byte
		if _, err := io.ReadFull(c.br, hdr[:]); err != nil {
			return nil, err
		}
		opcode := hdr[0] & 0x0f
		masked := hdr[1]&0x80 != 0
		ln := uint64(hdr[1] & 0x7f)
		switch ln {
		case 126:
			var ext [2]byte
			if _, err := io.ReadFull(c.br, ext[:]); err != nil {
				return nil, err
			}
			ln = uint64(ext[0])<<8 | uint64(ext[1])
		case 127:
			var ext [8]byte
			if _, err := io.ReadFull(c.br, ext[:]); err != nil {
				return nil, err
			}
			ln = 0
			for _, b := range ext {
				ln = ln<<8 | uint64(b)
			}
		}
		if ln > 1<<20 {
			return nil, errors.New("websocket payload too large")
		}
		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(c.br, mask[:]); err != nil {
				return nil, err
			}
		}
		payload := make([]byte, ln)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return nil, err
		}
		if masked {
			for i := range payload {
				payload[i] ^= mask[i%4]
			}
		}
		switch opcode {
		case 1: // 文本帧
			return payload, nil
		case 8: // Close
			_ = c.writeFrame(8, nil)
			return nil, io.EOF
		case 9: // Ping -> Pong
			_ = c.writeFrame(10, payload)
		default: // Pong / Binary / 分片：忽略
		}
	}
}

// writeFrame 发送一帧（服务端帧不加掩码）
func (c *wsConn) writeFrame(opcode byte, data []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	defer func() { _ = c.conn.SetWriteDeadline(time.Time{}) }()
	ln := len(data)
	first := byte(0x80 | opcode)
	var hdr []byte
	switch {
	case ln < 126:
		hdr = []byte{first, byte(ln)}
	case ln < 65536:
		hdr = []byte{first, 126, byte(ln >> 8), byte(ln)}
	default:
		hdr = []byte{first, 127, 0, 0, 0, 0,
			byte(ln >> 24), byte(ln >> 16), byte(ln >> 8), byte(ln)}
	}
	buf := append(hdr, data...)
	_, err := c.conn.Write(buf)
	return err
}

// pingLoop 周期性 Ping 以探活，客户端浏览器会自动 Pong
func (c *wsConn) pingLoop(stop <-chan struct{}) {
	t := time.NewTicker(20 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			if err := c.writeFrame(9, []byte("ping")); err != nil {
				return
			}
		}
	}
}
