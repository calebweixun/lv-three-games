package main

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestParsePacket(t *testing.T) {
	fields := []string{"x", "ok", "name", "gyro"}
	for _, tc := range []struct{ packet, want string }{
		{"1.6,true,hello,-0.5", `{"x":1.6,"ok":true,"name":"hello","gyro":-0.5}`},
		{"1.6,FALSE,\"a,b\",", `{"x":1.6,"ok":false,"name":"a,b","gyro":null}`},
		{" 1,2,3,4\r\n", `{"x":1,"ok":2,"name":3,"gyro":4}`},
		{"1,nan,inf,x", `{"x":1,"ok":"nan","name":"inf","gyro":"x"}`},
		{`{"a": [1, 2, 3], "b": true, "s": "x"}`, `{"a":[1,2,3],"b":true,"s":"x"}`},
		{`[1, "two", false]`, `[1,"two",false]`},
	} {
		got, err := parsePacket([]byte(tc.packet), fields)
		if err != nil || string(got) != tc.want {
			t.Fatalf("%q → %s %v，預期 %s", tc.packet, got, err, tc.want)
		}
	}
	// 未設定 fields：自動命名，不檢查欄位數。
	if got, err := parsePacket([]byte("1,2"), nil); err != nil || string(got) != `{"v0":1,"v1":2}` {
		t.Fatalf("自動命名：%s %v", got, err)
	}
	for _, packet := range []string{"", "  \n", "1,2,3", "1,2,3,4,5", "1,2,3,4\n5,6,7,8", `{"a":`, `[1,2`} {
		if _, err := parsePacket([]byte(packet), fields); err == nil {
			t.Fatalf("錯誤封包未被拒絕：%q", packet)
		}
	}
}

func TestShippedConfig(t *testing.T) {
	data, err := os.ReadFile("relay.json")
	if err != nil {
		t.Fatal(err)
	}
	var cfg config
	if err := json.Unmarshal(data, &cfg); err != nil {
		t.Fatal(err)
	}
	if err := cfg.validate(); err != nil {
		t.Fatal(err)
	}
	if err := (config{UDPPort: 1, HTTPPort: 2, TimeoutMS: 3, Fields: []string{"a", "a"}}).validate(); err == nil {
		t.Fatal("重複欄位名稱未被拒絕")
	}
	if err := (config{UDPPort: 1, HTTPPort: 2, TimeoutMS: 3, LogLevel: "loud"}).validate(); err == nil {
		t.Fatal("無效 log_level 未被拒絕")
	}
}

func TestRelayEndToEnd(t *testing.T) {
	cfg := config{UDPPort: 1, HTTPPort: 2, TimeoutMS: 100, AllowedOrigins: []string{"http://ok.test"}, Fields: []string{"x", "flag"}}
	r := &relay{config: cfg, level: levelTrace, clients: make(map[*client]bool)}
	server := httptest.NewServer(http.HandlerFunc(r.websocket))
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http")
	if c, resp, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": {"https://bad.test"}}); err == nil {
		c.Close()
		t.Fatal("錯誤 Origin 被允許")
	} else if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("錯誤 Origin：%v %v", resp, err)
	}
	if c, _, err := websocket.DefaultDialer.Dial(wsURL, nil); err == nil {
		c.Close()
		t.Fatal("缺少 Origin 被允許")
	}
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": {"http://ok.test"}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	read := func() string {
		t.Helper()
		ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, msg, err := ws.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		return string(msg)
	}
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP("127.0.0.1")})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	go r.udpLoop(udp)
	sender, err := net.DialUDP("udp4", nil, udp.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	defer sender.Close()
	sender.Write([]byte("1.5,true"))
	if got := read(); got != `{"x":1.5,"flag":true}` {
		t.Fatalf("轉送內容：%s", got)
	}
	sender.Write([]byte("oops"))
	time.Sleep(50 * time.Millisecond)
	r.mu.Lock()
	last := r.last
	if r.invalid != 1 || r.valid != 1 || r.lastError == "" {
		t.Fatalf("計數錯誤：valid=%d invalid=%d", r.valid, r.invalid)
	}
	r.mu.Unlock()
	r.expire(last.Add(time.Duration(cfg.TimeoutMS) * time.Millisecond))
	if got := read(); got != timeoutMessage {
		t.Fatalf("逾時訊息：%s", got)
	}
}
