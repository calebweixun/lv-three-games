// LabRelay：把 LabVIEW 送來的 UDP 資料「原樣」轉成 WebSocket JSON。
//
// 設計原則：中繼器只負責搬運與型別辨識，不做任何數值換算；
// 換算（偏移、增益、公式）全部交給網頁端的 JavaScript。
package main

import (
	"bufio"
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

const timeoutMessage = `{"_timeout":true}`

// 記錄等級：info（預設）< debug < trace。
const (
	levelInfo = iota
	levelDebug
	levelTrace
)

type config struct {
	UDPPort        int      `json:"udp_port"`
	HTTPPort       int      `json:"http_port"`
	TimeoutMS      int      `json:"timeout_ms"`
	AllowedOrigins []string `json:"allowed_origins"`
	StaticDir      string   `json:"static_dir"`
	Fields         []string `json:"fields"`
	LogLevel       string   `json:"log_level"`
	LogFile        string   `json:"log_file"`
}

func (c config) level() int {
	switch c.LogLevel {
	case "debug":
		return levelDebug
	case "trace":
		return levelTrace
	}
	return levelInfo
}

func (c config) validate() error {
	if c.UDPPort < 1 || c.UDPPort > 65535 || c.HTTPPort < 1 || c.HTTPPort > 65535 {
		return errors.New("udp_port、http_port 須為 1 至 65535")
	}
	if c.TimeoutMS < 1 || c.TimeoutMS > 86400000 {
		return errors.New("timeout_ms 須為 1 至 86400000")
	}
	switch c.LogLevel {
	case "", "info", "debug", "trace":
	default:
		return fmt.Errorf("log_level 只能是 info、debug 或 trace，目前是 %q", c.LogLevel)
	}
	seen := make(map[string]bool)
	for _, name := range c.Fields {
		if strings.TrimSpace(name) == "" || seen[name] {
			return fmt.Errorf("fields 的欄位名稱不可空白或重複：%q", name)
		}
		seen[name] = true
	}
	return nil
}

func finite(n float64) bool { return !math.IsNaN(n) && !math.IsInf(n, 0) }

// parsePacket 把一個 UDP 封包轉成一行 JSON，不做任何數值換算。
//
//  1. 以 { 或 [ 開頭：視為 JSON，驗證後原樣轉送（可含布林、字串、陣列、巢狀物件）。
//  2. 其他：視為單列 CSV，欄位依 fields 命名（未設定則為 v0、v1…）。
//     每格自動辨識型別：數字、true/false、空白（null），其餘為字串。
func parsePacket(packet []byte, fields []string) ([]byte, error) {
	text := bytes.TrimSpace(bytes.TrimPrefix(packet, []byte("\xef\xbb\xbf")))
	if len(text) == 0 {
		return nil, errors.New("空封包")
	}
	if text[0] == '{' || text[0] == '[' {
		var out bytes.Buffer
		if err := json.Compact(&out, text); err != nil {
			return nil, fmt.Errorf("JSON 格式錯誤：%w", err)
		}
		return out.Bytes(), nil
	}
	r := csv.NewReader(bytes.NewReader(text))
	if len(fields) > 0 {
		r.FieldsPerRecord = len(fields)
	} else {
		r.FieldsPerRecord = -1
	}
	row, err := r.Read()
	if err != nil {
		var pe *csv.ParseError
		if errors.As(err, &pe) && errors.Is(pe.Err, csv.ErrFieldCount) {
			return nil, fmt.Errorf("欄位數不符：封包有 %d 欄，relay.json 的 fields 設定了 %d 欄", len(strings.Split(string(text), ",")), len(fields))
		}
		return nil, fmt.Errorf("CSV 格式錯誤：%w", err)
	}
	if _, err = r.Read(); err != io.EOF {
		return nil, errors.New("每個封包必須恰好一列")
	}
	var out bytes.Buffer
	out.WriteByte('{')
	for i, cell := range row {
		name := fmt.Sprintf("v%d", i)
		if len(fields) > 0 {
			name = fields[i]
		}
		if i > 0 {
			out.WriteByte(',')
		}
		key, _ := json.Marshal(name)
		out.Write(key)
		out.WriteByte(':')
		out.Write(typedValue(cell))
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

func typedValue(cell string) []byte {
	s := strings.TrimSpace(cell)
	switch strings.ToLower(s) {
	case "":
		return []byte("null")
	case "true":
		return []byte("true")
	case "false":
		return []byte("false")
	}
	if v, err := strconv.ParseFloat(s, 64); err == nil && finite(v) {
		return []byte(strconv.FormatFloat(v, 'g', -1, 64))
	}
	b, _ := json.Marshal(s)
	return b
}

type relay struct {
	config     config
	level      int
	mu         sync.Mutex
	latest     []byte
	last       time.Time
	valid      uint64
	invalid    uint64
	lastError  string
	lastErrAt  time.Time
	timedOut   bool
	everData   bool
	udpSource  string
	clients    map[*client]bool
	badLogged  uint64
	badLogTime time.Time
	badSkipped uint64
	traceTime  time.Time
}

type client struct {
	conn *websocket.Conn
	send chan []byte
}

func (r *relay) logf(level int, format string, args ...any) {
	if level <= r.level {
		log.Printf(format, args...)
	}
}

func snippet(packet []byte) string {
	const max = 120
	if len(packet) > max {
		return fmt.Sprintf("%q…（共 %d 位元組）", packet[:max], len(packet))
	}
	return fmt.Sprintf("%q", packet)
}

// 每個連線只保留最新訊息，慢速連線不會阻塞資料接收。
func (r *relay) broadcastLocked(data []byte) {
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

func (r *relay) accept(packet []byte, from *net.UDPAddr) {
	data, err := parsePacket(packet, r.config.Fields)
	r.mu.Lock()
	defer r.mu.Unlock()
	src := from.String()
	if src != r.udpSource {
		if r.udpSource == "" {
			r.logf(levelInfo, "收到第一個 UDP 封包，來源 %s", src)
		} else {
			r.logf(levelInfo, "UDP 來源改變：%s → %s", r.udpSource, src)
		}
		r.udpSource = src
	}
	if err != nil {
		r.invalid++
		r.lastError, r.lastErrAt = err.Error(), time.Now()
		// 錯誤記錄限流：前 20 筆全記，之後每秒最多一筆並附上略過數。
		if r.badLogged < 20 || time.Since(r.badLogTime) >= time.Second {
			skipped := ""
			if r.badSkipped > 0 {
				skipped = fmt.Sprintf("（期間另有 %d 筆錯誤未顯示）", r.badSkipped)
			}
			log.Printf("丟棄無效封包：%v｜內容 %s%s", err, snippet(packet), skipped)
			r.badLogged++
			r.badLogTime, r.badSkipped = time.Now(), 0
		} else {
			r.badSkipped++
		}
		return
	}
	if r.timedOut && r.everData {
		r.logf(levelInfo, "資料恢復傳送")
	}
	r.valid++
	r.everData, r.timedOut = true, false
	r.latest, r.last = data, time.Now()
	if r.level >= levelTrace {
		log.Printf("[trace] 封包 %s → %s", snippet(packet), data)
	} else if r.level >= levelDebug && time.Since(r.traceTime) >= time.Second {
		r.traceTime = time.Now()
		log.Printf("[debug] 取樣封包（每秒一筆）：%s → %s", snippet(packet), data)
	}
	r.broadcastLocked(data)
}

func (r *relay) expire(now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.last.IsZero() && !r.timedOut && now.Sub(r.last) >= time.Duration(r.config.TimeoutMS)*time.Millisecond {
		r.timedOut = true
		r.logf(levelInfo, "逾時：超過 %d ms 沒收到有效封包，已通知網頁歸零（{\"_timeout\":true}）", r.config.TimeoutMS)
		r.broadcastLocked([]byte(timeoutMessage))
	}
}

func (r *relay) udpLoop(conn *net.UDPConn) {
	buf := make([]byte, 65536)
	for {
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			log.Printf("UDP 接收結束：%v", err)
			return
		}
		r.accept(buf[:n], from)
	}
}

// 定期統計，並在長時間沒資料時提示檢查項目。
func (r *relay) statsLoop() {
	var lastValid, lastInvalid uint64
	idleTicks := 0
	for range time.Tick(10 * time.Second) {
		r.mu.Lock()
		valid, invalid, clients, ever := r.valid, r.invalid, len(r.clients), r.everData
		r.mu.Unlock()
		dv, di := valid-lastValid, invalid-lastInvalid
		lastValid, lastInvalid = valid, invalid
		switch {
		case dv+di > 0:
			idleTicks = 0
			log.Printf("統計（近 10 秒）：有效 %d 筆（約 %.0f Hz）、錯誤 %d 筆、網頁連線 %d", dv, float64(dv)/10, di, clients)
		case !ever:
			idleTicks++
			if idleTicks%3 == 1 {
				log.Printf("仍在等待 UDP 資料：請確認 LabVIEW 送往 127.0.0.1:%d、防火牆未攔截、封包為單列 CSV 或 JSON", r.config.UDPPort)
			}
		}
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
		if origin == "" {
			log.Printf("拒絕 WebSocket 連線：缺少 Origin 標頭（來源 %s）", req.RemoteAddr)
		} else {
			log.Printf("拒絕 WebSocket 連線：Origin %q 不在 allowed_origins；若這是你的網頁，請把它加進 relay.json 的 allowed_origins（目前：%v）", origin, r.config.AllowedOrigins)
		}
		return false
	}}
	conn, err := upgrader.Upgrade(w, req, nil)
	if err != nil {
		r.logf(levelDebug, "[debug] WebSocket 升級失敗：%v", err)
		return
	}
	started := time.Now()
	c := &client{conn: conn, send: make(chan []byte, 1)}
	r.mu.Lock()
	r.clients[c] = true
	if r.latest != nil && !r.timedOut {
		c.send <- r.latest
	}
	count := len(r.clients)
	r.mu.Unlock()
	log.Printf("網頁已連線：%s｜Origin %s｜目前 %d 個連線", req.RemoteAddr, req.Header.Get("Origin"), count)
	go func() {
		for data := range c.send {
			if err := conn.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil {
				break
			}
			if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
				r.logf(levelDebug, "[debug] 寫入 WebSocket 失敗：%v", err)
				break
			}
		}
		conn.Close()
	}()
	conn.SetReadLimit(1024)
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			r.logf(levelDebug, "[debug] WebSocket 讀取結束：%v", err)
			break
		}
	}
	r.mu.Lock()
	delete(r.clients, c)
	close(c.send)
	count = len(r.clients)
	r.mu.Unlock()
	conn.Close()
	log.Printf("網頁已斷線：%s｜連線 %.0f 秒｜剩 %d 個連線", req.RemoteAddr, time.Since(started).Seconds(), count)
}

var statusPage = template.Must(template.New("status").Parse(`<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="1"><title>LabRelay 狀態</title></head>
<body><main><h1>LabRelay 狀態</h1><p>此頁每秒更新一次。</p><dl><dt>最近轉送的資料</dt><dd><pre>{{.Latest}}</pre></dd><dt>有效封包</dt><dd>{{.Valid}}</dd><dt>錯誤封包</dt><dd>{{.Invalid}}</dd><dt>最近一次錯誤</dt><dd>{{.LastError}}</dd><dt>最後有效封包時間</dt><dd>{{.Age}}</dd><dt>UDP 來源</dt><dd>{{.Source}}</dd><dt>網頁連線數</dt><dd>{{.Clients}}</dd><dt>接收狀態</dt><dd>{{.State}}</dd><dt>記錄檔</dt><dd>{{.LogFile}}</dd></dl></main></body></html>`))

func (r *relay) status(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	latest := "（尚未收到）"
	if r.latest != nil {
		var pretty bytes.Buffer
		if json.Indent(&pretty, r.latest, "", "  ") == nil {
			latest = pretty.String()
		}
	}
	age, state := "尚未收到", "等待資料"
	if !r.last.IsZero() {
		age = fmt.Sprintf("%.1f 秒前", time.Since(r.last).Seconds())
		if r.timedOut {
			state = "已逾時，網頁已收到歸零通知"
		} else {
			state = "接收中"
		}
	}
	lastErr := "無"
	if r.lastError != "" {
		lastErr = fmt.Sprintf("%s（%.0f 秒前）", r.lastError, time.Since(r.lastErrAt).Seconds())
	}
	source := r.udpSource
	if source == "" {
		source = "尚未收到"
	}
	data := struct {
		Latest, Age, State, LastError, Source, LogFile string
		Valid, Invalid                                  uint64
		Clients                                         int
	}{latest, age, state, lastErr, source, logFileLabel, r.valid, r.invalid, len(r.clients)}
	r.mu.Unlock()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if err := statusPage.Execute(w, data); err != nil {
		log.Printf("狀態頁：%v", err)
	}
}

var logFileLabel = "（未啟用）"

// setupLog 同時寫到命令列視窗與記錄檔。檔案超過 5 MB 就從頭覆寫。
func setupLog(base, name string) {
	log.SetFlags(log.Ldate | log.Ltime | log.Lmicroseconds)
	if name == "none" {
		return
	}
	if name == "" {
		name = "relay.log"
	}
	path := name
	if !filepath.IsAbs(path) {
		path = filepath.Join(base, path)
	}
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if info, err := os.Stat(path); err == nil && info.Size() > 5<<20 {
		flags = os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	}
	f, err := os.OpenFile(path, flags, 0o644)
	if err != nil {
		log.Printf("無法開啟記錄檔 %s：%v（只輸出到視窗）", path, err)
		return
	}
	log.SetOutput(io.MultiWriter(os.Stderr, f))
	logFileLabel = path
}

func loadConfig(base string) (config, error) {
	cfg := config{UDPPort: 5005, HTTPPort: 8765, TimeoutMS: 250}
	path := filepath.Join(base, "relay.json")
	f, err := os.Open(path)
	if err != nil {
		return cfg, fmt.Errorf("讀取 %s 失敗：%w（relay.json 必須與 LabRelay.exe 放在同一個資料夾）", path, err)
	}
	defer f.Close()
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		hint := ""
		if strings.Contains(err.Error(), "unknown field") {
			hint = "（若是舊版的 inputs/outputs 設定，新版已移除，換算改在網頁 JS 進行，請改用 fields，詳見 docs）"
		}
		return cfg, fmt.Errorf("relay.json 格式錯誤：%w%s", err, hint)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return cfg, errors.New("relay.json 必須只有一個 JSON 物件")
	}
	return cfg, cfg.validate()
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	base := filepath.Dir(exe)
	cfg, cfgErr := loadConfig(base)
	setupLog(base, cfg.LogFile)
	log.Printf("==== LabRelay 啟動｜%s ====", exe)
	if cfgErr != nil {
		return cfgErr
	}
	log.Printf("設定：UDP %d｜HTTP/WS %d｜逾時 %d ms｜fields %v｜允許來源 %v｜記錄等級 %s",
		cfg.UDPPort, cfg.HTTPPort, cfg.TimeoutMS, cfg.Fields, cfg.AllowedOrigins, map[int]string{0: "info", 1: "debug", 2: "trace"}[cfg.level()])
	r := &relay{config: cfg, level: cfg.level(), clients: make(map[*client]bool)}
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: cfg.UDPPort})
	if err != nil {
		return fmt.Errorf("UDP 埠 %d 無法監聽：%w（可能已被其他程式占用，請改 relay.json 的 udp_port）", cfg.UDPPort, err)
	}
	defer udp.Close()
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(cfg.HTTPPort)))
	if err != nil {
		return fmt.Errorf("HTTP 埠 %d 無法監聽：%w（可能已被其他程式占用，請改 relay.json 的 http_port，並在網址加 ?wsp=新埠）", cfg.HTTPPort, err)
	}
	defer listener.Close()
	go r.udpLoop(udp)
	go r.statsLoop()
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
			return fmt.Errorf("static_dir 指定的資料夾不存在：%s", dir)
		}
		static = http.FileServer(http.Dir(dir))
		log.Printf("同時提供網頁：%s", dir)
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
		log.Printf("錯誤：%v", err)
		// 雙擊執行時視窗會在結束後立刻關閉，先停住讓使用者看到錯誤。
		fmt.Fprintln(os.Stderr, "\n程式已停止。按 Enter 鍵關閉視窗…")
		bufio.NewReader(os.Stdin).ReadString('\n')
		os.Exit(1)
	}
}
