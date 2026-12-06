# LabRelay 課堂 UDP 中繼

LabRelay 在同一台 Windows x64 電腦上接收 LabVIEW 的 UDP 電壓資料，轉成網頁 WebSocket 的 JSON。程式只在 `127.0.0.1` 監聽；它不是供其他電腦連線的伺服器。

## 快速開始

1. 把 `LabRelay.exe` 和 `relay.json` 放在同一個資料夾。雙擊執行 exe；保持黑色視窗開啟，關閉視窗即結束程式。程式以 exe 所在目錄尋找設定檔，與目前工作目錄無關。
2. 開啟 [狀態頁](http://localhost:8765/status)，確認程式啟動。狀態頁顯示最近原始電壓、輸出、有效和錯誤封包數、最後有效封包年齡，以及 WebSocket 連線數。
3. 在 LabVIEW 迴圈外用 UDP Open（來源埠 0），迴圈每 20 ms 將一筆資料 UDP Write 到 `127.0.0.1:5005`，停止後 UDP Close。預設資料順序是 AI4、AI5、AI6、AI1，即 X、Y、Z、陀螺儀。DAQmx 若按通道編號排序，送出前需重排。S7 選 AI Units；DAQmx 使用電壓單位 V。
4. 用 Format Into String 的 `%.;%.4f,%.4f,%.4f,%.4f` 強制使用小數點，每個 datagram 一筆，例如 `1.6000,1.6000,1.9000,1.3500`。四個旋鈕也可以取代 DAQmx 先測試。
5. 打開遊戲，確認狀態頁連線數增加，遊戲上的 WS 燈號亮起。遊戲連線位置固定為 `ws://localhost:8765/`，因此使用本遊戲時 `http_port` 必須保持 8765。

若啟動後立即關閉，請在命令提示字元切換到 exe 所在目錄，輸入 `LabRelay.exe` 查看錯誤；常見原因是設定檔有誤或 5005、8765 已被其他程式使用。

## 網頁位置

- GitHub Pages：在 `allowed_origins` 加入完整來源，例如 `https://teacher.github.io`（只含協定、主機及非預設埠，不含路徑或結尾斜線）。瀏覽器對 HTTPS 網頁連接本機 WebSocket 的限制或首次授權，應在學校電腦實測。不要加入不信任的來源。
- 本機網頁：把 `static_dir` 設為遊戲根目錄的路徑，例如 exe 放在 `relay/dist`、遊戲檔在專案根目錄時，設定 `"static_dir": "../.."`，重啟後到 `http://localhost:8765/`。相對路徑以 exe 所在資料夾為準；空字串關閉靜態網頁。本機遊戲的 Three.js 仍需透過 CDN 載入。
- `allowed_origins` 為精確比對；`http://localhost:8765` 和 `http://127.0.0.1:8765` 不同。沒有 Origin 的 WebSocket 連線也會被拒絕。`/status` 永遠可在本機瀏覽器查看。

## 設定與校正

修改 exe 旁的 `relay.json` 後重新啟動程式。JSON 鍵名區分大小寫；不要加註解或尾逗號。

- `udp_port`、`http_port`：本機 UDP 和 HTTP/WebSocket 埠。
- `timeout_ms`：最後一筆有效封包後的逾時毫秒數；預設 250 ms。逾時只送一次各輸出的 `neutral`，直到新有效封包到達。無效封包不會更新有效時間或輸出。
- `inputs`：依 CSV 的順序排列，每欄 `name` 不可重複，`offset` 和 `gain` 將原始電壓換算為 `(V - offset) × gain`。
- `outputs`：物件的每個鍵就是輸出 JSON 欄名。`type` 為 `direct` 時指定 `source`；`pitch`、`roll` 指定 `x`、`y`、`z` 對應輸入名稱。pitch 是 `atan2(x, hypot(y, z))`，roll 是 `atan2(y, z)`，以度數輸出。結果再乘以輸出 `gain`，限制在 `min` 至 `max`；負 gain 可反轉方向。`neutral` 須在範圍內。遊戲必須保留 pitch、yaw、roll 三個欄名。
- 新增第五個 CSV 欄位：在 `inputs` 陣列尾端加上 `{"name":"extra","offset":0,"gain":1}`，並在 `outputs` 加入 `"extra": {"type":"direct","source":"extra","gain":1,"min":-90,"max":90,"neutral":0}`；重啟即可，不需重新編譯。LabVIEW 同時要送五欄。

範例 offset、gain 是模擬起點，不是板子的校正值。每個加速規軸分別量測相反姿態的正、負 1g 電壓，用兩者中點估算零偏；水平時 Z 軸需保留重力，不要把水平 Z 電壓直接設為零偏。依板子的靈敏度設定輸入 gain（必要時可為負值）；陀螺儀靜止電壓設為 gyro offset，再以 yaw 輸出 gain 將角速度調成遊戲指令。以水平、抬頭、右傾、右轉四種姿態逐一查看方向與輸出，必要時反轉 gain；遊戲的 yaw 是左右移動指令，不是累積航向角。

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
