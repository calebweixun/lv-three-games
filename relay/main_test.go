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

func TestRelay(t *testing.T) {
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
	for _, tc := range []struct {
		packet, field string
		sign          int
	}{
		{"1.6,1.6,1.9,1.35", "pitch", 0},
		{"1.7,1.6,1.9,1.35", "pitch", 1},
		{"1.6,1.7,1.9,1.35", "roll", 1},
		{"1.6,1.6,1.9,1.45", "yaw", 1},
		{"1.6,1.6,1.9,1.25", "yaw", -1},
	} {
		_, out, err := cfg.convert([]byte(tc.packet))
		if err != nil {
			t.Fatal(err)
		}
		if tc.sign == 0 && out[tc.field] != 0 || tc.sign > 0 && out[tc.field] <= 0 || tc.sign < 0 && out[tc.field] >= 0 {
			t.Fatalf("%s: %v", tc.packet, out)
		}
	}
	for _, packet := range []string{"1,2,3", "1,2,3,NaN", "1,2,3,Inf", "1,2,3,4\n5,6,7,8", "1,2,3,no"} {
		if _, _, err := cfg.convert([]byte(packet)); err == nil {
			t.Fatalf("錯誤封包未被拒絕：%q", packet)
		}
	}
	// 第五欄和新輸出完全由設定決定。
	cfg.Inputs = append(cfg.Inputs, inputConfig{Name: "extra", Gain: 2})
	cfg.Outputs["extra_out"] = outputConfig{Type: "direct", Source: "extra", Gain: 1, Min: -100, Max: 100}
	if err := cfg.validate(); err != nil {
		t.Fatal(err)
	}
	_, out, err := cfg.convert([]byte("1.6,1.6,1.9,1.35,5"))
	if err != nil || out["extra_out"] != 10 {
		t.Fatalf("第五欄：%v %v", out, err)
	}
	cfg.Inputs = cfg.Inputs[:4]
	delete(cfg.Outputs, "extra_out")

	r := &relay{config: cfg, clients: make(map[*client]bool), timedOut: true}
	r.output = r.neutral()
	server := httptest.NewServer(http.HandlerFunc(r.websocket))
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http")
	badHeader := http.Header{"Origin": []string{"https://example.invalid"}}
	if c, resp, err := websocket.DefaultDialer.Dial(wsURL, badHeader); err == nil {
		c.Close()
		t.Fatal("錯誤 Origin 被允許")
	} else if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("錯誤 Origin：%v %v", resp, err)
	}
	header := http.Header{"Origin": []string{cfg.AllowedOrigins[0]}}
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, header)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	read := func() map[string]float64 {
		t.Helper()
		ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		var v map[string]float64
		if err := ws.ReadJSON(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	if read()["yaw"] != 0 {
		t.Fatal("初始輸出非中立值")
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
	if _, err := sender.Write([]byte("1.6,1.6,1.9,1.45")); err != nil {
		t.Fatal(err)
	}
	if read()["yaw"] <= 0 {
		t.Fatal("UDP 未送達 WebSocket")
	}
	r.mu.Lock()
	last := r.last
	r.mu.Unlock()
	r.accept([]byte("bad"))
	r.mu.Lock()
	if r.invalid != 1 || !r.last.Equal(last) {
		t.Fatal("壞包改變有效封包時間")
	}
	r.mu.Unlock()
	r.expire(last.Add(time.Duration(cfg.TimeoutMS) * time.Millisecond))
	if read()["yaw"] != 0 {
		t.Fatal("逾時未歸零")
	}
	r.mu.Lock()
	if !r.timedOut || r.valid != 1 {
		t.Fatal("狀態計數錯誤")
	}
	r.mu.Unlock()
}
