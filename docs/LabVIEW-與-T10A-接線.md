# LabVIEW ＋ T-10A：讀取感測器並送出 UDP

這份說明教你在 LabVIEW 讀取 T-10A 的感測器，並每 20 ms 用 UDP 送給 LabRelay，讓網頁遊戲（或你自己的網頁）收到資料。

```
T-10A（USB-6008）──DAQmx──▶ LabVIEW ──UDP 127.0.0.1:5005──▶ LabRelay ──WebSocket──▶ 網頁
```

## 1. 先設定 T-10A 開關

本遊戲使用的是「三軸加速規 + 陀螺儀」，都在 **`S7 = AI Units`** 位置：

| 通道 | 感測器（S7 = AI Units） | 範圍／靜止值 |
|---|---|---|
| `Dev1/ai4` | Unit 3 三軸加速規 **X**（前後） | 0～3.3 V，水平靜止約 1.6 V |
| `Dev1/ai5` | Unit 3 三軸加速規 **Y**（左右） | 0～3.3 V，水平靜止約 1.6 V |
| `Dev1/ai6` | Unit 3 三軸加速規 **Z**（上下） | 0～3.3 V，水平靜止約 1.9 V（受重力） |
| `Dev1/ai1` | Unit 2 陀螺儀 | 0～2.0 V，靜止約 1.35 V，水平左右旋轉約 1.0～1.7 V |

其他可用的感測器（想做自己的遊戲時）：

| 通道 | 說明 | 備註 |
|---|---|---|
| `ai0` | Unit 1 光敏電阻 | 1.0～5.0 V，愈亮電壓愈大 |
| `ai2` | Unit 4 駐極體麥克風 | 0～3.5 V，靜音偏壓約 2.6 V |
| `ai3`、`ai7` | J2 外接端子 | 外接任意 0～10 V 訊號 |
| `P0.4～P0.7` | 四顆按鈕（`S1 = Lines`） | **Active Low**：按下為 `False` |

> 注意開關互斥：`S7 = Project` 時 ai0～ai6 會變成溫度陣列／大按鈕／光閘，加速規與陀螺儀就讀不到了。

## 2. LabVIEW 程式架構

迴圈外「開啟」，迴圈內「讀取 → 組字串 → 送出」，迴圈後「關閉」。

```
┌ 迴圈外 ───────────────────────────────────────────────┐
│ DAQmx Create Virtual Channel（Analog Input > Voltage） │
│   實體通道：Dev1/ai4, Dev1/ai5, Dev1/ai6, Dev1/ai1      │
│   端子配置：RSE、範圍 0～5 V（或預設 ±10 V）            │
│ DAQmx Timing（Sample Clock、200 Hz、Continuous）        │
│ DAQmx Start Task                                        │
│ UDP Open（Local Port = 0）──▶ 取得 connection ID        │
└─────────────────────────────────────────────────────────┘
┌ While 迴圈（每 20 ms 一次）──────────────────────────────┐
│ DAQmx Read（Analog 1D DBL 1Chan NSamp 或 2D，取最新 1 筆）│
│ 取出 4 個值，順序：ai4(X), ai5(Y), ai6(Z), ai1(Gyro)     │
│ Format Into String   格式：%.;%.4f,%.4f,%.4f,%.4f        │
│ UDP Write（Connection ID, Address=127.0.0.1, Port=5005） │
│ Wait (ms) = 20                                           │
└─────────────────────────────────────────────────────────┘
┌ 迴圈後 ─────────────────────────────────────────────────┐
│ UDP Close、DAQmx Stop／Clear Task                        │
└─────────────────────────────────────────────────────────┘
```

### 重點細節

1. **欄位順序必須和 `relay.json` 的 `fields` 一致**。預設 `["x","y","z","gyro"]` 就是 `ai4, ai5, ai6, ai1`。若 DAQmx 把通道依編號排序成 `ai1, ai4, ai5, ai6`，送出前要重排（用 Index Array 各取一個再組字串）。
2. **強制使用小數點**：Format Into String 的格式用 `%.;%.4f,...`，開頭的 `%.;` 讓小數點固定為「.」，避免中文／歐洲地區設定用逗號而破壞 CSV。
3. **一個封包一筆資料**：不要在字串結尾加多列。結尾換行字元可有可無（中繼器會去掉空白與換行）。
4. **每次送一筆就好**，頻率 50 Hz（20 ms）足夠；太快只是增加 CPU。
5. **UDP Open 放在迴圈外**，每次迴圈都 Open 會很慢也可能耗盡埠。
6. 範例封包：`1.6000,1.6000,1.9300,1.3500`。

### 沒有 DAQmx 時先用旋鈕或常數測試

在 LabVIEW 放四個旋鈕（0～3.3），接到 Format Into String，一樣能驅動遊戲，適合先驗證 UDP→網頁這段。

## 3. 想送布林、字串、陣列？

CSV 的每一格會自動辨識型別：

| 封包內容 | 網頁收到 |
|---|---|
| `1.5` | 數字 |
| `true` / `false` | 布林 |
| 其他文字 | 字串 |
| 空白 | `null` |

例如按鈕（Active Low，按下為 False，建議在 LabVIEW 先反相成「按下 = true」）可以加進欄位：`relay.json` 的 `fields` 改 `["x","y","z","gyro","button"]`，封包 `1.6000,1.6000,1.9300,1.3500,true`。

需要陣列或巢狀結構時改送 JSON（用 LabVIEW 的 **Flatten To JSON**，或自己組字串）：

```json
{"axes":[1.6,1.6,1.93],"button":false,"mode":"boost"}
```

以 `{` 或 `[` 開頭的封包會被驗證後原樣轉送，不使用 `fields`。

## 4. 不接硬體先測試

專案內附 T-10A 模擬器，會依實際電壓規格送出 UDP：

```powershell
node relay/tools/sim-t10a.mjs --scenario demo      # 循環展示：抬頭、低頭、左右傾、左右轉
node relay/tools/sim-t10a.mjs --scenario keys      # 用鍵盤手動控制（W/S 抬低頭、A/D 傾斜、Q/E 轉向）
node relay/tools/sim-t10a.mjs --scenario sweep     # 長時間正弦擺動（壓力測試）
node relay/tools/sim-t10a.mjs --scenario bad       # 混入壞資料，測試中繼器的錯誤處理
node relay/tools/sim-t10a.mjs --scenario dropout   # 每 6 秒中斷 1 秒，測試逾時
```

需要 Node.js 24。可用 `--port`、`--host`、`--rate`、`--duration` 調整。

## 5. 方向與校正

- 真實板子的正負號可能與模擬器相反。遊戲開始時會以當下姿態當零點，方向相反請改 `src/sensor-map.js` 的增益（改為負值），不必改中繼器或 LabVIEW。
- 加速規的零偏每片板子略有差異，遊戲的零點校正（開始飛行當下、遊戲中按 **C**）會自動抵消。
- 要自己量零偏：把板子水平靜置，從 LabVIEW 讀取 ai4/ai5/ai6/ai1 的平均值，填入 `sensor-map.js` 頂端的參數。

## 6. 疑難排解

| 現象 | 檢查 |
|---|---|
| 中繼器狀態頁一直「等待資料」 | LabVIEW 是否送到 `127.0.0.1:5005`？UDP Open 是否在迴圈外？防火牆是否攔截？ |
| 錯誤封包數一直增加 | 狀態頁會顯示最近一次錯誤原因；常見是欄位數與 `fields` 不符、小數點是逗號 |
| 資料有進來但網頁沒反應 | 網頁來源是否在 `allowed_origins`？埠是否一致（`?wsp=`）？ |
| 飛機自己飄 | 開始前把板子握在舒服的姿勢再按「開始飛行」；或遊戲中按 C 重新校正 |
| 方向相反 | `src/sensor-map.js` 把對應增益改成負值 |

更多中繼器設定見 [連線與中繼設定](連線與中繼設定.md)。
