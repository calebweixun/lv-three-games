package main

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type inputConfig struct {
	Name   string  `json:"name"`
	Offset float64 `json:"offset"`
	Gain   float64 `json:"gain"`
}

type outputConfig struct {
	Type    string  `json:"type"`
	Source  string  `json:"source"`
	X       string  `json:"x"`
	Y       string  `json:"y"`
	Z       string  `json:"z"`
	Gain    float64 `json:"gain"`
	Min     float64 `json:"min"`
	Max     float64 `json:"max"`
	Neutral float64 `json:"neutral"`
}

type config struct {
	UDPPort        int                     `json:"udp_port"`
	HTTPPort       int                     `json:"http_port"`
	TimeoutMS      int                     `json:"timeout_ms"`
	AllowedOrigins []string                `json:"allowed_origins"`
	StaticDir      string                  `json:"static_dir"`
	Inputs         []inputConfig           `json:"inputs"`
	Outputs        map[string]outputConfig `json:"outputs"`
}

func finite(n float64) bool { return !math.IsNaN(n) && !math.IsInf(n, 0) }

func (c config) validate() error {
	if c.UDPPort < 1 || c.UDPPort > 65535 || c.HTTPPort < 1 || c.HTTPPort > 65535 || c.TimeoutMS < 1 || c.TimeoutMS > 86400000 {
		return errors.New("埠號須為 1 至 65535，timeout_ms 須為 1 至 86400000")
	}
	if len(c.Inputs) == 0 || len(c.Outputs) == 0 {
		return errors.New("inputs 和 outputs 不可為空")
	}
	names := make(map[string]bool)
	for _, in := range c.Inputs {
		if strings.TrimSpace(in.Name) == "" || names[in.Name] || !finite(in.Offset) || !finite(in.Gain) {
			return fmt.Errorf("輸入欄位設定無效：%q", in.Name)
		}
		names[in.Name] = true
	}
	for name, out := range c.Outputs {
		if strings.TrimSpace(name) == "" || !finite(out.Gain) || !finite(out.Min) || !finite(out.Max) || !finite(out.Neutral) || out.Min > out.Max || out.Neutral < out.Min || out.Neutral > out.Max {
			return fmt.Errorf("輸出欄位設定無效：%q", name)
		}
		switch out.Type {
		case "direct":
			if !names[out.Source] {
				return fmt.Errorf("輸出 %q 的 source 不存在", name)
			}
		case "pitch", "roll":
			if !names[out.X] || !names[out.Y] || !names[out.Z] {
				return fmt.Errorf("輸出 %q 的 x、y、z 必須對應輸入欄位", name)
			}
		default:
			return fmt.Errorf("輸出 %q 的 type 無效", name)
		}
	}
	return nil
}

// 每個 datagram 必須恰好是一列，而且所有欄位都必須是有限數值。
func (c config) convert(packet []byte) (map[string]float64, map[string]float64, error) {
	r := csv.NewReader(bytes.NewReader(packet))
	r.FieldsPerRecord = len(c.Inputs)
	row, err := r.Read()
	if err != nil {
		return nil, nil, err
	}
	if _, err = r.Read(); err != io.EOF {
		return nil, nil, errors.New("每個封包必須恰好一列")
	}
	raw := make(map[string]float64, len(row))
	values := make(map[string]float64, len(row))
	for i, field := range row {
		v, err := strconv.ParseFloat(strings.TrimSpace(field), 64)
		if err != nil || !finite(v) {
			return nil, nil, errors.New("欄位不是有限數字")
		}
		in := c.Inputs[i]
		raw[in.Name] = v
		values[in.Name] = (v - in.Offset) * in.Gain
		if !finite(values[in.Name]) {
			return nil, nil, errors.New("輸入換算超出數值範圍")
		}
	}
	out := make(map[string]float64, len(c.Outputs))
	for name, rule := range c.Outputs {
		var v float64
		switch rule.Type {
		case "direct":
			v = values[rule.Source]
		case "pitch":
			v = math.Atan2(values[rule.X], math.Hypot(values[rule.Y], values[rule.Z])) * 180 / math.Pi
		case "roll":
			v = math.Atan2(values[rule.Y], values[rule.Z]) * 180 / math.Pi
		}
		v *= rule.Gain
		if !finite(v) {
			return nil, nil, errors.New("輸出換算超出數值範圍")
		}
		out[name] = math.Max(rule.Min, math.Min(rule.Max, v))
	}
	return raw, out, nil
}

type relay struct {
	config         config
	mu             sync.Mutex
	raw            map[string]float64
	output         map[string]float64
	last           time.Time
	valid, invalid uint64
	timedOut       bool
	clients        map[*client]bool
}

type client struct {
	conn *websocket.Conn
	send chan []byte
}

func (r *relay) neutral() map[string]float64 {
	out := make(map[string]float64, len(r.config.Outputs))
	for name, rule := range r.config.Outputs {
		out[name] = rule.Neutral
	}
	return out
}

// 每個連線只保留最新訊息，慢速連線不會阻塞資料接收。
func (r *relay) broadcastLocked() {
	data, _ := json.Marshal(r.output)
	for c := range r.clients {
		select {
		case c.send <- data:
		default:
			select {
			case <-c.send:
			default:
			}
			select {
			case c.send <- data:
			default:
			}
		}
	}
}

func (r *relay) accept(packet []byte) {
	raw, out, err := r.config.convert(packet)
	r.mu.Lock()
	defer r.mu.Unlock()
	if err != nil {
		r.invalid++
		return
	}
	r.raw, r.output, r.last = raw, out, time.Now()
	r.valid++
	r.timedOut = false
	r.broadcastLocked()
}

func (r *relay) expire(now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.last.IsZero() && !r.timedOut && now.Sub(r.last) >= time.Duration(r.config.TimeoutMS)*time.Millisecond {
		r.output = r.neutral()
		r.timedOut = true
		r.broadcastLocked()
	}
}

func (r *relay) udpLoop(conn *net.UDPConn) {
	buf := make([]byte, 65536)
	for {
		n, _, err := conn.ReadFromUDP(buf)
		if err != nil {
			log.Printf("UDP 接收結束：%v", err)
			return
		}
		r.accept(buf[:n])
	}
}

func (r *relay) websocket(w http.ResponseWriter, req *http.Request) {
	upgrader := websocket.Upgrader{CheckOrigin: func(req *http.Request) bool {
		origin := req.Header.Get("Origin")
		for _, allowed := range r.config.AllowedOrigins {
			if origin != "" && origin == allowed {
				return true
			}
		}
		return false
	}}
	conn, err := upgrader.Upgrade(w, req, nil)
	if err != nil {
		return
	}
	c := &client{conn: conn, send: make(chan []byte, 1)}
	r.mu.Lock()
	r.clients[c] = true
	data, _ := json.Marshal(r.output)
	c.send <- data
	r.mu.Unlock()
	go func() {
		for data := range c.send {
			if err := conn.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil {
				break
			}
			if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
				break
			}
		}
		conn.Close()
	}()
	conn.SetReadLimit(1024)
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			break
		}
	}
	r.mu.Lock()
	delete(r.clients, c)
	close(c.send)
	r.mu.Unlock()
	conn.Close()
}

var statusPage = template.Must(template.New("status").Parse(`<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="1"><title>LabRelay 狀態</title></head>
<body><main><h1>LabRelay 狀態</h1><p>此頁每秒更新一次。</p><dl><dt>最近原始電壓</dt><dd><pre>{{.Raw}}</pre></dd><dt>目前輸出</dt><dd><pre>{{.Output}}</pre></dd><dt>有效封包</dt><dd>{{.Valid}}</dd><dt>錯誤封包</dt><dd>{{.Invalid}}</dd><dt>最後有效封包時間</dt><dd>{{.Age}}</dd><dt>網頁連線數</dt><dd>{{.Clients}}</dd><dt>接收狀態</dt><dd>{{.State}}</dd></dl></main></body></html>`))

func (r *relay) status(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	raw, _ := json.MarshalIndent(r.raw, "", "  ")
	out, _ := json.MarshalIndent(r.output, "", "  ")
	age, state := "尚未收到", "等待資料"
	if !r.last.IsZero() {
		age = fmt.Sprintf("%.1f 秒前", time.Since(r.last).Seconds())
		if r.timedOut {
			state = "已逾時，使用中立值"
		} else {
			state = "接收中"
		}
	}
	data := struct {
		Raw, Output, Age, State string
		Valid, Invalid          uint64
		Clients                 int
	}{string(raw), string(out), age, state, r.valid, r.invalid, len(r.clients)}
	r.mu.Unlock()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if err := statusPage.Execute(w, data); err != nil {
		log.Printf("狀態頁：%v", err)
	}
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	base := filepath.Dir(exe)
	f, err := os.Open(filepath.Join(base, "relay.json"))
	if err != nil {
		return fmt.Errorf("讀取 relay.json：%w", err)
	}
	defer f.Close()
	var cfg config
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return fmt.Errorf("設定格式：%w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return errors.New("設定檔必須只有一個 JSON 物件")
	}
	if err := cfg.validate(); err != nil {
		return err
	}
	r := &relay{config: cfg, clients: make(map[*client]bool), timedOut: true}
	r.output = r.neutral()
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: cfg.UDPPort})
	if err != nil {
		return fmt.Errorf("UDP 監聽：%w", err)
	}
	defer udp.Close()
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.HTTPPort)))
	if err != nil {
		return fmt.Errorf("HTTP 監聽：%w", err)
	}
	defer listener.Close()
	go r.udpLoop(udp)
	go func() {
		interval := time.Duration(cfg.TimeoutMS) * time.Millisecond / 4
		if interval > 50*time.Millisecond {
			interval = 50 * time.Millisecond
		}
		if interval < time.Millisecond {
			interval = time.Millisecond
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for now := range ticker.C {
			r.expire(now)
		}
	}()
	mux := http.NewServeMux()
	mux.HandleFunc("/status", r.status)
	var static http.Handler
	if cfg.StaticDir != "" {
		dir := cfg.StaticDir
		if !filepath.IsAbs(dir) {
			dir = filepath.Join(base, dir)
		}
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() {
			return fmt.Errorf("靜態目錄不存在：%s", dir)
		}
		static = http.FileServer(http.Dir(dir))
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		if websocket.IsWebSocketUpgrade(req) && req.URL.Path == "/" {
			r.websocket(w, req)
			return
		}
		if static != nil {
			static.ServeHTTP(w, req)
			return
		}
		if req.URL.Path == "/" {
			http.Redirect(w, req, "/status", http.StatusSeeOther)
			return
		}
		http.NotFound(w, req)
	})
	log.Printf("UDP 127.0.0.1:%d，狀態頁 http://localhost:%d/status", cfg.UDPPort, cfg.HTTPPort)
	return http.Serve(listener, mux)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
