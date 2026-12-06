# 卡通飛行遊戲 × LabVIEW T-10A 體感操控

一個用 **Three.js** 寫的卡通 Low-poly 3D 飛行遊戲，用來示範「**LabVIEW + T-10A 感測器 → 網頁遊戲**」的整合。
為「虛擬儀控」課程製作：學生用 T-10A 的加速規與陀螺儀，像開真飛機一樣傾斜板子來閃避障礙；也能依照本專案的方法，**自己做一個接上 T-10A 的網頁遊戲**。

> **線上玩：<https://calebweixun.github.io/lv-three-games/>**（鍵盤、手機觸控即可玩；體感需另外執行中繼器）
>
> **中繼器下載：[Releases](https://github.com/calebweixun/lv-three-games/releases)**（`LabRelay-windows-amd64.zip`）

## 目錄

1. [專案特色](#專案特色)
2. [系統架構](#系統架構)
3. [玩家怎麼玩](#玩家怎麼玩)
4. [用 T-10A 體感操控：5 步驟](#用-t-10a-體感操控5-步驟)
5. [沒有硬體也能測試](#沒有硬體也能測試)
6. [LabRelay 中繼器](#labrelay-中繼器)
7. [做你自己的遊戲](#做你自己的遊戲)
8. [修改本遊戲的感測器換算](#修改本遊戲的感測器換算)
9. [疑難排解](#疑難排解)
10. [開發者資訊](#開發者資訊)

---

## 專案特色

- **純靜態網頁**：沒有 npm、沒有打包工具，Three.js 以 CDN 載入；學校電腦（有還原卡）也只要開瀏覽器。
- **三種操控**：鍵盤、手機觸控搖桿、T-10A 體感（WebSocket）。三者可同時使用，每個軸取幅度最大者。
- **彈性的中繼器 LabRelay**：LabVIEW 用 UDP 送資料，LabRelay 原樣轉成 WebSocket JSON；CSV 的數字、布林、字串自動辨識，欄位名稱可自訂，完整除錯記錄。
- **換算在網頁**：偏移、增益、公式都寫在網頁 JavaScript，改公式不必動中繼器。
- **可擴充**：附最小範例（單一 HTML 檔）與模擬器，沒有硬體也能開發。
- 遊戲本身：3 種難度、血量與道具、追蹤飛彈、亂流天氣、暫停、零點校正、本機排行榜。

## 系統架構

```
 ┌─────────┐  DAQmx   ┌──────────┐   UDP（CSV 字串）   ┌──────────┐  WebSocket JSON   ┌──────────────┐
 │  T-10A  │ ───────▶ │ LabVIEW  │ ─────────────────────▶ │ LabRelay │ ────────────────▶ │  網頁（JS）   │
 │ 加速規  │   USB    │ 每 20ms  │  127.0.0.1:5005        │ 只轉送   │  ws://localhost   │ 換算＋遊戲邏輯│
 │ 陀螺儀  │          │ 讀取送出 │                        │ 不換算   │  :8765            │              │
 └─────────┘          └──────────┘                        └──────────┘                   └──────────────┘
```

- **為什麼需要中繼器？** 瀏覽器不能收 UDP，也不能直接連 LabVIEW；LabRelay 把 UDP 轉成瀏覽器能收的 WebSocket。
- **為什麼中繼器不換算？** 讓中繼器永遠簡單穩定；公式放網頁，學生改完重新整理就生效，也不需要重新編譯任何東西。
- 中繼器只在本機（`127.0.0.1`）監聽，並以 `allowed_origins` 白名單限制哪些網頁能連。

## 玩家怎麼玩

### 操控

| 方式 | 操作 |
|---|---|
| 鍵盤 | **W / S**（或 ↑ / ↓）上升／下降　**A / D**（或 ← / →）左右移動　**Q / E** 左右傾斜機身 |
| 手機觸控 | 按住螢幕任意處並拖曳：左右移動、上下升降（出現虛擬搖桿） |
| T-10A 體感 | 前後傾斜板子＝升降；左右傾斜＝機身傾斜並輕微橫移；水平左右旋轉（陀螺儀）＝左右移動 |

其他按鍵：**Esc / P** 暫停（可繼續或回主選單）、**C** 以目前板子姿態重新校正零點。

### 規則

- **血量**：簡單 5 顆心、普通 3 顆、困難 2 顆。被撞到扣 1 顆並有 1.5 秒無敵（閃爍）；血量歸零遊戲結束。
- **道具**：⭐ 金幣（+500 分）、🔵 渦輪環（5 秒加速、時間分數加倍）、🟢 護盾（擋一次撞擊）、❤️ 愛心（回 1 顆血，血量不滿才會出現）。
- **障礙**：烏雲（會閃電）、熱氣球（左右擺動）、岩石、鳥群、**追蹤飛彈**。
- **追蹤飛彈**：會朝你目前位置轉向，快撞到前 0.8 秒才鎖定方向，所以要在最後一刻橫移閃開。**停在原地不動也會被派飛彈追**，無法掛機。
- **亂流**（普通起）：天色變灰、視線變差、機身被亂推、操控變遲鈍並伴隨雜訊聲；困難更頻繁、更久、更猛。簡單沒有亂流。
- **難度會隨時間上升**：速度、障礙密度、組合波（保證有缺口可穿過）；每 15 秒升 1 級（LV）。
- **得分**：存活時間＋金幣；難度倍率 簡單 ×0.8、普通 ×1、困難 ×1.5。
- **排行榜**：結束後輸入名字儲存在瀏覽器（localStorage），也可下載 `leaderboard.json`。
- 結束後回主選單，可切換難度再開始；難度設定會記住。

### 零點校正（體感）

遊戲在你按下「開始飛行」的當下，以感測器目前姿態當作搖桿中心，之後只回應相對變化——所以不必把板子放得多水平，也不受陀螺儀靜止電壓誤差影響。遊戲中隨時按 **C** 重新校正，畫面上會顯示提示。

## 用 T-10A 體感操控：5 步驟

需要：Windows、LabVIEW（含 DAQmx）、T-10A。

1. **下載中繼器**：到 [Releases](https://github.com/calebweixun/lv-three-games/releases) 下載 zip，解壓縮到任意資料夾。
2. **啟動中繼器**：雙擊 `start.bat`（或 `LabRelay.exe`）。出現黑色視窗並顯示「UDP 127.0.0.1:5005，狀態頁 …」即成功；若顯示錯誤（例如埠被占用），視窗會停住讓你閱讀，按 Enter 關閉。
3. **LabVIEW 讀取並送出 UDP**：T-10A 把 `S7` 撥到 **AI Units**，讀 `ai4、ai5、ai6、ai1`（加速規 XYZ + 陀螺儀），每 20 ms 送一筆 CSV 到 `127.0.0.1:5005`，例如 `1.6000,1.6000,1.9300,1.3500`。完整程式架構見 **[LabVIEW 與 T-10A 接線](docs/LabVIEW-與-T10A-接線.md)**。
4. **確認收到資料**：開啟 <http://localhost:8765/status>，看到「接收中」與最新的 `{"x":…,"y":…,"z":…,"gyro":…}` 即可。
5. **開遊戲**：開啟 [線上遊戲](https://calebweixun.github.io/lv-three-games/)（用 Chrome 或 Edge），主選單的「感測器（WebSocket）」燈號亮起，握好板子按「開始飛行」。

> **瀏覽器限制**：HTTPS 網頁連 `ws://localhost` 依各瀏覽器規則處理——Chrome、Edge、Firefox 一般允許（localhost 視為安全來源），Safari 通常會擋；上課前請在教室使用的瀏覽器先實測。手機無法連到電腦上的中繼器，手機只用觸控。
>
> **8765 埠被占用？** 改 `relay.json` 的 `http_port`（例如 8766），遊戲網址加 `?wsp=8766`。

## 沒有硬體也能測試

專案附 T-10A 模擬器（Node.js 24），依真實電壓規格（加速規 0～3.3 V、陀螺儀靜止 1.35 V）送 UDP：

```powershell
# 終端機 1：啟動中繼器（或雙擊 start.bat）
# 終端機 2：
node relay/tools/sim-t10a.mjs --scenario demo     # 自動循環動作
node relay/tools/sim-t10a.mjs --scenario keys     # 用鍵盤手動模擬：W/S 抬低頭、A/D 傾斜、Q/E 轉向
```

情境還有 `idle`、`sweep`、`bad`（壞資料）、`dropout`（斷線），細節見 [LabVIEW 與 T-10A 接線](docs/LabVIEW-與-T10A-接線.md#4-不接硬體先測試)。

## LabRelay 中繼器

### 它做什麼

收 LabVIEW 的 UDP 封包 → 辨識型別 → 原樣轉成一行 JSON → 廣播給所有已連線的網頁。**不做任何換算。**

### 封包格式

**CSV 單列**（最簡單）：依 `fields` 命名，每格自動辨識型別。

```
LabVIEW 送：1.6000,1.6000,1.9300,true,hello
fields：["x","y","z","button","mode"]
網頁收到：{"x":1.6,"y":1.6,"z":1.93,"button":true,"mode":"hello"}
```

| 格內容 | 型別 |
|---|---|
| `1.5` | 數字 |
| `true` / `false` | 布林 |
| 空白 | `null` |
| 其他 | 字串（可用雙引號包含逗號） |

**JSON**（進階，非 LabVIEW 用途）：LabVIEW 一律送上面的 CSV 字串，不需要產生 JSON。中繼器另外也接受以 `{` 或 `[` 開頭的 JSON 封包並原樣轉送（不使用 `fields`），方便其他程式（例如 Python 腳本）送入陣列或巢狀資料。

**逾時**：超過 `timeout_ms` 沒收到有效封包，網頁會收到一次 `{"_timeout":true}`（保留名稱）。

### relay.json 設定

與 `LabRelay.exe` 放同一資料夾，修改後重新啟動。

```json
{
  "udp_port": 5005,
  "http_port": 8765,
  "timeout_ms": 250,
  "allowed_origins": ["http://localhost:8765", "http://127.0.0.1:8765", "https://calebweixun.github.io"],
  "static_dir": "",
  "fields": ["x", "y", "z", "gyro"],
  "log_level": "info",
  "log_file": "relay.log"
}
```

| 欄位 | 說明 |
|---|---|
| `udp_port` | 接收 LabVIEW 的 UDP 埠（只監聽 127.0.0.1） |
| `http_port` | WebSocket 與狀態頁的埠；網頁用 `?wsp=` 對應 |
| `timeout_ms` | 超時未收到資料就通知網頁歸零 |
| `allowed_origins` | **允許連線的網頁來源**（協定＋主機＋非預設埠，完全相符，不含路徑；沒有 Origin 的連線一律拒絕） |
| `static_dir` | 填資料夾路徑時中繼器同時當網頁伺服器（本機開發用）；相對路徑以 exe 所在資料夾為準 |
| `fields` | CSV 每欄的名稱，順序必須與 LabVIEW 送出相同；留空則自動命名 `v0`、`v1`… |
| `log_level` | `info`（預設）、`debug`（每秒取樣封包）、`trace`（每一筆） |
| `log_file` | 記錄檔名（與 exe 同資料夾）；`none` 不寫檔 |

### 除錯

- **狀態頁** <http://localhost:8765/status>：最近轉送的資料、有效／錯誤封包數、最近一次錯誤、UDP 來源、網頁連線數。
- **記錄**：同時輸出到視窗與 `relay.log`，包含：啟動設定、第一個 UDP 封包來源、網頁連線／斷線（含 Origin）、被拒絕的 Origin 與處理建議、無效封包內容、逾時與恢復、每 10 秒統計、長時間無資料時的檢查提示。
- 啟動失敗（埠被占用、JSON 格式錯誤）時視窗會停住顯示原因。

完整說明（含網頁端範例、常見問題）：**[連線與中繼設定](docs/連線與中繼設定.md)**。

### 為什麼 `allowed_origins` 很重要

網頁上任何人的 JavaScript 都可能試圖連你電腦上的 `ws://localhost`，白名單確保只有你信任的網頁能讀到感測器資料。常見來源寫法：

| 網頁位置 | `allowed_origins` 要加 |
|---|---|
| 本專案線上版 | `https://calebweixun.github.io` |
| 自己的 GitHub Pages | `https://你的帳號.github.io` |
| VS Code Live Server | `http://127.0.0.1:5500` 與 `http://localhost:5500`（兩個分開寫） |
| 中繼器自己提供的網頁（`static_dir`） | `http://localhost:8765` |
| 直接雙擊開 HTML（`file://`） | **不支援**（Origin 為 null）；請改用上列任一種 |

## 做你自己的遊戲

只要網頁能開 WebSocket，任何框架（Canvas、Three.js、Phaser、p5.js、純 DOM）都能接 T-10A。

### 最小範例

[`examples/minimal-game.html`](examples/minimal-game.html) 是單一檔案、約 100 行的完整範例：用傾斜板子控制一顆小球，含連線、逾時處理、電壓換算、零點校正（按 C）、死區與鍵盤備援。

線上直接看：<https://calebweixun.github.io/lv-three-games/examples/minimal-game.html>（需先啟動中繼器；此網頁來源已在預設白名單內）。

### 接收資料的核心程式

```js
const ws = new WebSocket('ws://localhost:8765/');
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d._timeout) return;                 // LabVIEW 停止送資料：視為歸零／離線
  // d 的欄位就是 relay.json 的 fields，例如 d.x、d.y、d.z、d.gyro
  const pitch = Math.atan2(d.x - 1.6, Math.hypot(d.y - 1.6, d.z - 1.6)) * 180 / Math.PI;
  // ……把數值用在你的遊戲裡
};
ws.onclose = () => setTimeout(connect, 2000);   // 自動重連
```

### 建議的做法

1. **先收資料，再換算**：保留原始電壓，換算寫成獨立函式（見最小範例第 3 段），方便調整。
2. **一定要做零點校正**：用「開始遊戲當下的姿態」當中心，比假設板子水平穩健。
3. **加死區**：±3° 以內視為 0，避免手抖。
4. **處理 `_timeout` 與斷線**：感測器離線時要歸零，不要讓角色卡在最後一個值。
5. **保留鍵盤備援**：沒接硬體也能除錯。

### 在本機開發自己的遊戲

- **方法 A：Live Server**。VS Code 安裝 Live Server，開啟你的 HTML；把 `http://127.0.0.1:5500`、`http://localhost:5500` 加進 `allowed_origins`。
- **方法 B：中繼器兼當網頁伺服器**。把 `relay.json` 的 `static_dir` 設為你的專案資料夾（例如 `"C:/我的遊戲"`），開 `http://localhost:8765/你的檔案.html`，來源已在白名單內。
- **發布**：放到自己的 GitHub Pages，並把 `https://你的帳號.github.io` 加進 `allowed_origins`。

### 不同的感測器、不同的欄位

LabVIEW 想多送光敏電阻、麥克風或按鈕？只要：

1. LabVIEW 多送一欄（欄位順序要固定）。
2. `relay.json` 的 `fields` 加上名稱。
3. 網頁用 `d.名稱` 取值。

中繼器不需要重新編譯，也不需要知道這些欄位的意義。

## 修改本遊戲的感測器換算

所有換算都在 [`src/sensor-map.js`](src/sensor-map.js)：

```js
export function mapSensor(data) { /* 輸入中繼器的一則資料，回傳 { pitch, roll, yaw }；回傳 null 代表忽略 */ }
```

頂端的參數可依實機調整：

| 參數 | 說明 |
|---|---|
| `ACCEL_OFFSET` | 加速規零偏（V）；預設各軸 1.6 |
| `ACCEL_GAIN` | 加速規縮放；**改成負值可反轉方向** |
| `GYRO_OFFSET`、`GYRO_GAIN` | 陀螺儀靜止電壓與縮放 |
| `YAW_SCALE` | 陀螺儀轉成「左右移動」指令的倍率；負值反轉 |

若收到的資料已含數值的 `pitch`、`roll`、`yaw`（例如把 `fields` 設為這三欄，或由其他程式送 JSON），遊戲會直接使用，不經換算。檔案內有布林／字串／陣列欄位的使用範例。

## 疑難排解

| 現象 | 原因與處理 |
|---|---|
| 雙擊 `LabRelay.exe` 閃退 | 舊版（v1.0.0）會閃退；新版錯誤會停住顯示。最常見是 8765 埠被占用——改 `http_port`，網址加 `?wsp=新埠` |
| 遊戲的 WS 燈號不亮 | 中繼器沒開、埠不一致（`?wsp=`）、`allowed_origins` 沒有網頁來源（看中繼器記錄的「拒絕 WebSocket 連線」）、用了 Safari |
| 狀態頁一直「等待資料」 | LabVIEW 沒送到 `127.0.0.1:5005`；UDP Open 要放迴圈外；檢查防火牆 |
| 錯誤封包數增加 | 狀態頁顯示原因；常見是欄位數與 `fields` 不符、小數點用了逗號（Format Into String 用 `%.;`） |
| 飛機自己漂移 | 開始前把板子握在舒服的姿勢再按開始；遊戲中按 C 重新校正 |
| 方向相反 | `src/sensor-map.js` 把對應的增益改成負值 |
| 亂流太難 | 調 `src/main.js` 的 `DIFFICULTY[...].turbulence` |

## 開發者資訊

### 檔案結構

```
index.html, style.css      主頁面與樣式（三個畫面：主選單、飛行 HUD、結算；暫停與提示）
config.json                遊戲設定（預設 WebSocket 埠 ws_port）
src/
  main.js                  遊戲狀態機（menu → play ⇄ paused → gameover → menu）、難度表、亂流
  world.js                 Three.js 場景、飛機模型、追尾鏡頭、天空與霧
  spawner.js               障礙物與道具生成、追蹤飛彈、碰撞、粒子
  input.js                 鍵盤 + 觸控搖桿 + WebSocket 合併；零點校正
  sensor-map.js            ★ 感測器資料換算（學生最常改的檔案）
  ui.js, audio.js, leaderboard.js
examples/minimal-game.html 最小的 T-10A 網頁遊戲範例
relay/                     LabRelay（Go）原始碼、設定檔、模擬器與端對端測試
docs/                      連線與中繼設定、LabVIEW 與 T-10A 接線
tests/                     遊戲邏輯與連線設定的單元測試
SPEC.md                    模組介面契約與設計細節
```

### 在本機執行遊戲

ES modules 不能用 `file://` 開，需要簡單的靜態伺服器：

```powershell
python -m http.server 8000       # 或 npx serve、VS Code Live Server
# 開啟 http://localhost:8000/
```

要連中繼器，把 `http://localhost:8000` 加進 `relay.json` 的 `allowed_origins`。

### 測試

```powershell
Get-ChildItem src/*.js | ForEach-Object { node --check $_.FullName }   # 語法檢查
node --experimental-vm-modules tests/game-v2.test.mjs               # 難度、生成、飛彈、防掛機
node --experimental-vm-modules tests/config-ws.test.mjs             # WebSocket 設定、換算、零點校正
node relay/tools/e2e.mjs                                            # 中繼器端對端（用暫存副本與 15005／18080 埠）
cd relay; go test ./...                                             # 中繼器單元測試（需安裝 Go）
```

### 編譯中繼器

需要 Go（依賴 `gorilla/websocket`）：

```powershell
cd relay
$env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
go build -ldflags="-s -w" -o dist/LabRelay.exe .
```

### 技術細節

- **Three.js 0.160.0**，以 importmap 從 CDN 載入；座標：飛機固定在 z = 0、朝 −Z 前進（在 X/Y 平面上移動），世界往 +Z 移動；碰撞為球形距離（含高速的掃掠檢測）。
- **輸入合併**：三個來源各自換成 pitch／yaw／roll 指令（度），每軸取絕對值最大者，再以指數平滑；預設死區 3°。`yaw` 是「左右移動指令」而不是航向角。
- **連線設定優先順序**：`?wsp=埠` > `?ws=完整網址` > `config.json` 的 `ws_url` > `ws_port` > 預設 `ws://localhost:8765/`。
- **效能**：粒子池、模型共用幾何與材質；行動裝置自動關閉抗鋸齒並限制像素比。
- 各模組介面與設計細節見 [SPEC.md](SPEC.md)。

---

## 授權

本專案以 [MIT 授權](LICENSE) 釋出：可自由使用、修改、散布與用於課程，請保留版權聲明。

使用到的第三方元件：[Three.js](https://threejs.org/)（MIT，執行時由 CDN 載入）、[gorilla/websocket](https://github.com/gorilla/websocket)（BSD-2-Clause，編譯進 `LabRelay.exe`）。

課程用專案，歡迎修改後做成自己的遊戲；若發現問題，請開 Issue。
