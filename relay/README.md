# LabRelay 課堂 UDP 中繼

LabRelay 在同一台 Windows x64 電腦上接收 LabVIEW 的 UDP 電壓資料，轉成網頁 WebSocket 的 JSON。程式只在 `127.0.0.1` 監聽；它不是供其他電腦連線的伺服器。

## 快速開始

1. 把 `LabRelay.exe` 和 `relay.json` 放在同一個資料夾。雙擊執行 exe；保持黑色視窗開啟，關閉視窗即結束程式。程式以 exe 所在目錄尋找設定檔，與目前工作目錄無關。
2. 開啟 [狀態頁](http://localhost:8765/status)，確認程式啟動。狀態頁顯示最近原始電壓、輸出、有效和錯誤封包數、最後有效封包年齡，以及 WebSocket 連線數。
3. 在 LabVIEW 迴圈外用 UDP Open（來源埠 0），迴圈每 20 ms 將一筆資料 UDP Write 到 `127.0.0.1:5005`，停止後 UDP Close。預設資料順序是 AI4、AI5、AI6、AI1，即 X、Y、Z、陀螺儀。DAQmx 若按通道編號排序，送出前需重排。S7 選 AI Units；DAQmx 使用電壓單位 V。
4. 用 Format Into String 的 `%.;%.4f,%.4f,%.4f,%.4f` 強制使用小數點，每個 datagram 一筆，例如 `1.6000,1.6000,1.9000,1.3500`。四個旋鈕也可以取代 DAQmx 先測試。
5. 打開遊戲，確認狀態頁連線數增加，遊戲上的 WS 燈號亮起。遊戲連線網址預設為 `ws://localhost:8765/`，可在遊戲根目錄的 `config.json` 修改。

若啟動後立即關閉，請在命令提示字元切換到 exe 所在目錄，輸入 `LabRelay.exe` 查看錯誤；常見原因是設定檔有誤或 5005、8765 已被其他程式使用。

## 網頁位置

遊戲的 `config.json` 中，`ws_url` 的埠須對應中繼的 `http_port`。中繼的 `allowed_origins` 填遊戲頁面的來源，包含協定、主機與非預設埠，省略路徑和結尾斜線。來源須完全相符，例如 `http://localhost:8765` 與 `http://127.0.0.1:8765` 各自設定。中繼會拒絕沒有 Origin 標頭的 WebSocket 連線。

| 情境 | 遊戲 `config.json` 的 `ws_url` | 中繼 `relay.json` |
|---|---|---|
| 中繼提供本機遊戲 `http://localhost:8765/` | `"ws://localhost:8765/"` | `"http_port": 8765`、`"static_dir": "../.."`、`"allowed_origins": ["http://localhost:8765"]` |
| GitHub Pages 上的 `https://teacher.github.io/lv-three-games/` | `"ws://localhost:8765/"`，中繼在開啟網頁的同一台電腦上執行 | `"http_port": 8765`、`"static_dir": ""`、`"allowed_origins": ["https://teacher.github.io"]` |
| 8765 已被占用，改用 `http://localhost:8766/` | `"ws://localhost:8766/"` | `"http_port": 8766`、`"static_dir": "../.."`、`"allowed_origins": ["http://localhost:8766"]` |

`static_dir` 的範例假設 exe 位於 `relay/dist`，相對路徑以 exe 所在資料夾為準。瀏覽器從 GitHub Pages 的 HTTPS 頁面連線至本機 WebSocket 時，是否允許連線或要求授權，需在課堂使用的瀏覽器實測。

可在遊戲網址加上 `?ws=ws://localhost:8766/` 暫時覆蓋設定檔。設定檔的 `ws_url` 設成空字串且網址沒有有效的 `ws` 參數時，遊戲只使用鍵盤與觸控。重連間隔 `reconnect_ms` 預設 2000 毫秒，有效範圍為 500～30000 毫秒。

## 設定與校正

修改 exe 旁的 `relay.json` 後重新啟動程式。JSON 鍵名區分大小寫；不要加註解或尾逗號。

- `udp_port`、`http_port`：本機 UDP 和 HTTP/WebSocket 埠。
- `timeout_ms`：最後一筆有效封包後的逾時毫秒數；預設 250 ms。逾時只送一次各輸出的 `neutral`，直到新有效封包到達。無效封包不會更新有效時間或輸出。
- `inputs`：依 CSV 的順序排列，每欄 `name` 不可重複，`offset` 和 `gain` 將原始電壓換算為 `(V - offset) × gain`。
- `outputs`：物件的每個鍵就是輸出 JSON 欄名。`type` 為 `direct` 時指定 `source`；`pitch`、`roll` 指定 `x`、`y`、`z` 對應輸入名稱。pitch 是 `atan2(x, hypot(y, z))`，roll 是 `atan2(y, z)`，以度數輸出。結果再乘以輸出 `gain`，限制在 `min` 至 `max`；負 gain 可反轉方向。`neutral` 須在範圍內。遊戲必須保留 pitch、yaw、roll 三個欄名。
- 新增第五個 CSV 欄位：在 `inputs` 陣列尾端加上 `{"name":"extra","offset":0,"gain":1}`，並在 `outputs` 加入 `"extra": {"type":"direct","source":"extra","gain":1,"min":-90,"max":90,"neutral":0}`；重啟即可，不需重新編譯。LabVIEW 同時要送五欄。

範例 offset、gain 是模擬起點，不是板子的校正值。每個加速規軸分別量測相反姿態的正、負 1g 電壓，用兩者中點估算零偏；水平時 Z 軸需保留重力，不要把水平 Z 電壓直接設為零偏。依板子的靈敏度設定輸入 gain（必要時可為負值）；陀螺儀靜止電壓設為 gyro offset，再以 yaw 輸出 gain 將角速度調成遊戲指令。以水平、抬頭、右傾、右轉四種姿態逐一查看方向與輸出，必要時反轉 gain；遊戲的 yaw 是左右移動指令，不是累積航向角。

## T-10A 讀值模擬器

在專案根目錄以 Node.js 24 執行。預設每 20 毫秒傳一次（50 Hz）到 `127.0.0.1:5005`，可用 `--host`、`--port` 與 `--rate` 調整。用 `--duration` 設定秒數，或按 Ctrl+C 結束。

```powershell
node relay/tools/sim-t10a.mjs --scenario demo --duration 24
```

- `idle` 模擬水平靜止，三軸約為 1.60、1.60、1.93 V，陀螺儀約為 1.35 V，並加入 ADC 雜訊。
- `demo`（預設）每 24 秒循環，依序平滑改變俯仰、傾斜與轉向，再回到水平。
- `sweep` 同時以不同週期擺動三個指令軸。
- `bad` 每十筆混入一筆壞資料，輪流送出少欄位、非數字、空封包與多列封包。
- `dropout` 固定輸出抬頭姿態，每六秒停送一秒，可在狀態頁觀察逾時歸零與恢復。
- `keys` 在互動終端機中用 W/S 控制抬頭／低頭、A/D 左／右傾、Q/E 左／右轉。終端機以按鍵重複推估是否仍按住，放開後會在短暫延遲後回正。

模擬器採用 X 向前、Y 向右、Z 向下的機體座標。抬頭時，向下重力在機體 X 上的投影為負，因此模擬 AI4 使用反向極性，配合預設中繼的 pitch 公式。AI5、AI6 分別沿機體 Y、Z，AI1 在右轉時升壓。預設中繼會將這組模擬資料的抬頭、右傾、右轉各轉成正值。實機若量到相反極性，再依校正結果調整對應的 `gain`。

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

編譯依賴 `github.com/gorilla/websocket`；執行編譯好的 exe 不需要安裝 Go。自動測試涵蓋換算、錯誤封包、第五欄、Origin、真實 UDP／WebSocket 傳送和逾時歸零。實際感測器電壓、方向、瀏覽器授權及課堂網路環境仍需現場驗證。
