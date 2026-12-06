# LabRelay 課堂 UDP 中繼

LabRelay 在同一台 Windows x64 電腦上接收 LabVIEW 的 UDP 電壓資料，轉成網頁 WebSocket 的 JSON。程式只在 `127.0.0.1` 監聽；它不是供其他電腦連線的伺服器。

## 快速開始

1. 把 `LabRelay.exe` 和 `relay.json` 放在同一個資料夾。雙擊執行 exe；保持黑色視窗開啟，關閉視窗即結束程式。程式以 exe 所在目錄尋找設定檔，與目前工作目錄無關。
2. 開啟 [狀態頁](http://localhost:8765/status)，確認程式啟動。狀態頁顯示最近轉送的資料、有效和錯誤封包數、最近一次錯誤、最後有效封包年齡，以及 WebSocket 連線數。
3. 在 LabVIEW 迴圈外用 UDP Open（來源埠 0），迴圈每 20 ms 將一筆資料 UDP Write 到 `127.0.0.1:5005`，停止後 UDP Close。預設資料順序是 AI4、AI5、AI6、AI1，即 X、Y、Z、陀螺儀。DAQmx 若按通道編號排序，送出前需重排。S7 選 AI Units；DAQmx 使用電壓單位 V。
4. 用 Format Into String 的 `%.;%.4f,%.4f,%.4f,%.4f` 強制使用小數點，每個 datagram 一筆，例如 `1.6000,1.6000,1.9000,1.3500`。四個旋鈕也可以取代 DAQmx 先測試。
5. 打開遊戲，確認狀態頁連線數增加，遊戲上的 WS 燈號亮起。遊戲預設連 `ws://localhost:8765/`，換埠用網址參數 `?wsp=埠號`。

啟動失敗時視窗會停住顯示原因（也可用 `start.bat` 啟動）；常見原因是設定檔有誤或 5005、8765 已被其他程式使用。

## 運作方式

中繼器**只搬運、不換算**：UDP 封包（單列 CSV 或 JSON）轉成 WebSocket JSON，CSV 每格自動辨識數字／布林／字串；換算（偏移、增益、公式）全部在網頁 JavaScript（本遊戲是 `src/sensor-map.js`）。

設定檔 `relay.json`：`udp_port`、`http_port`、`timeout_ms`、`allowed_origins`、`static_dir`、`fields`（CSV 欄位名）、`log_level`（info／debug／trace）、`log_file`。完整說明、封包格式、逾時訊息、網頁換算範例與除錯記錄請看 [連線與中繼設定](https://github.com/calebweixun/lv-three-games/blob/main/docs/連線與中繼設定.md)。

網頁連線：預設 `ws://localhost:8765/`，用網址參數 `?wsp=埠號` 換埠。`allowed_origins` 必須包含網頁來源（精確比對，沒有 Origin 的連線會被拒絕）。

除錯：視窗與 `relay.log` 同步記錄；啟動失敗時視窗會停住顯示原因，按 Enter 關閉。

## T-10A 讀值模擬器

在專案根目錄以 Node.js 24 執行。預設每 20 毫秒傳一次（50 Hz）到 `127.0.0.1:5005`，可用 `--host`、`--port` 與 `--rate` 調整。用 `--duration` 設定秒數，或按 Ctrl+C 結束。

```powershell
node relay/tools/sim-t10a.mjs --scenario demo --duration 24
```

- `idle` 模擬水平靜止，三軸約為 1.60、1.60、1.93 V，陀螺儀約為 1.35 V，並加入 ADC 雜訊。
- `demo`（預設）每 24 秒循環，依序平滑改變俯仰、傾斜與轉向，再回到水平。
- `sweep` 同時以不同週期擺動三個指令軸。
- `bad` 每十筆混入一筆壞資料，輪流送出欄位數不足、空封包與多列封包（會被計為錯誤封包），以及含 `NaN` 的封包（新版會把非有限數當成字串轉送，不算錯誤）。
- `dropout` 固定輸出抬頭姿態，每六秒停送一秒，可在狀態頁觀察逾時歸零與恢復。
- `keys` 在互動終端機中用 W/S 控制抬頭／低頭、A/D 左／右傾、Q/E 左／右轉。終端機以按鍵重複推估是否仍按住，放開後會在短暫延遲後回正。

模擬器採用 X 向前、Y 向右、Z 向下的機體座標。抬頭時，向下重力在機體 X 上的投影為負，因此模擬 AI4 使用反向極性，配合網頁 `src/sensor-map.js` 的 pitch 公式（中繼器本身不換算）。AI5、AI6 分別沿機體 Y、Z，AI1 在右轉時升壓。遊戲的 `src/sensor-map.js` 會把這組模擬資料換算成抬頭、右傾、右轉為正值。實機若量到相反極性，修改 `sensor-map.js` 的增益（改負值）。

使用 Node.js 24 在專案根目錄執行 `node relay/tools/e2e.mjs`，可用 UDP 15005 與 HTTP 18080 驗證暫存副本的 `relay/dist/LabRelay.exe`。腳本會在結束後清理暫存副本。

## 編譯與驗證

安裝 Go 後，在 `relay` 資料夾執行：

```powershell
go test ./...
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
$env:CGO_ENABLED = '0'
go build -o dist/LabRelay.exe .
Copy-Item relay.json dist/relay.json
```

編譯依賴 `github.com/gorilla/websocket`；執行編譯好的 exe 不需要安裝 Go。自動測試涵蓋封包解析與型別辨識、錯誤封包、Origin、真實 UDP／WebSocket 傳送和逾時通知。實際感測器電壓、方向、瀏覽器授權及課堂網路環境仍需現場驗證。
