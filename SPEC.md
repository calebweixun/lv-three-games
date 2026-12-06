# SPEC：卡通飛行模擬器（本機版）

## 目錄與檔案所有權

```
index.html            W3   importmap + 畫面骨架（canvas、menu、hud、gameover 三層）
style.css             W3
leaderboard.json      W3   初始內容 []
src/world.js          W1   場景、天空、雲、地面/島嶼、飛機模型、追尾攝影機、震動
src/main.js           W1   遊戲主迴圈、狀態機、飛行物理、計分、Buff 計時；組裝所有模組
src/spawner.js        W2   障礙物/道具生成、移動、碰撞、移除、粒子特效
src/audio.js          W2   WebAudio 合成音效（不使用音檔）
src/input.js          W3   觸控搖桿 + 鍵盤 + WebSocket + lerp 平滑
src/ui.js             W3   三個畫面切換、HUD、連線燈號
src/leaderboard.js    W3   排行榜存取（fetch → 失敗退回 localStorage）、下載 JSON
```

Three.js：`import * as THREE from 'three'`，index.html 的 importmap 指向
`https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js`。

## 座標與單位

- 飛機固定在 z = 0，朝 **-Z** 前進；實際上是世界朝 +Z 迎面而來（物件每幀 `z += speed*dt`）。
- 飛行通道：`BOUNDS = { x: 14, y: 8 }`（x ∈ [-14,14]，y ∈ [-8,8]，飛機中心 y 基準 0）。
- 生成距離 `SPAWN_Z = -220`；物件 `z > 20`（攝影機後方）即 `scene.remove` 並 dispose。
- 基本前進速度 `BASE_SPEED = 30`（單位/秒）；渦輪期間 `BASE_SPEED * 1.6`。

## 輸入契約（src/input.js）

```js
export function createInput(options?) -> {   // options：onCalibrate(ok) 為正式用回呼，其餘僅供測試注入
  get(): { pitch, yaw, roll },   // 已平滑；單位「度」，範圍 -90..90
  wsState(): 'connected'|'connecting'|'disconnected',
  wsRaw(): { pitch, yaw, roll } | null,  // 最後一筆經 sensor-map 換算後的 WS 值（供燈號區顯示）；逾時為 null
  calibrate(): boolean,          // 以最近 0.5 秒（至少 3 筆）平均姿態為感測器零點；樣本不足回傳 false
  setEnabled(bool),              // false 時 get() 回傳 0,0,0（主畫面忽略輸入）
}
```
- 鍵盤：W/↑ = pitch +（機頭上仰），S/↓ = pitch −；A/← = yaw −（向左），D/→ = yaw +；Q = roll −，E = roll +。
  按住時目標值 ±45°，放開回 0；以 lerp 平滑（係數約 6/秒，用 dt 計算）。
- WebSocket：連線位置與重連間隔見附錄。中繼器轉送的是 LabVIEW 的**原始資料**（例如 `{"x":1.6,"y":1.6,"z":1.93,"gyro":1.35}`，單位 V），
  由 `src/sensor-map.js` 的 `mapSensor()` 換算成 `{pitch,yaw,roll}`（度）；若訊息本身已含 pitch/roll/yaw 則直接使用。
  斷線後自動重連，不影響鍵盤。換算結果相對零點、clamp 到 ±90，死區 ±3°，lerp 平滑。
- 觸控：浮動搖桿，拖曳半徑 60 CSS px 為滿量 ±45°。遊戲啟用輸入時即可使用。
- **鍵盤、WS 與觸控搖桿同時有輸入時，每軸取絕對值最大者。**
- **語意（重要）**：`yaw` 是「左右移動指令」，不是機頭角度。Yaw 的 WS 來源是陀螺儀**角速度**，
  由 `sensor-map.js` 換算成 ±90 的指令值；遊戲端把 yaw/45（clamp ±1）當作橫向速度比例。
- 連線失敗不得拋出未捕捉例外（console 靜默處理）。

## 飛行物理（在 src/main.js）

每幀以 `inp = input.get()`：
- `vy = clamp(inp.pitch/45, -1, 1) * 14`；`vx = (clamp(inp.yaw/45,-1,1) * 16) + clamp(inp.roll/45,-1,1) * 4`。
- 位置積分後 clamp 在 BOUNDS 內。
- 視覺姿態（對 plane group 的 rotation，用 lerp 平滑）：機頭 pitch = 輸入 pitch 的 0.5 倍（弧度換算）；
  heading（rotation.y）= −vx 方向的小角度（約 ±25°）；roll = 輸入 roll 的 0.8 倍 + 依 vx 的側傾（約 ±35°）。
- 放開鍵盤時姿態平滑回正（由 input 的 lerp 自然完成）。

## 世界（src/world.js）

```js
export function createWorld(canvas) -> {
  scene, camera, renderer, plane,        // plane 為 THREE.Group，main 直接設 position / rotation
  update(dt, speed),                     // 螺旋槳旋轉、雲與地面捲動、攝影機平滑追尾（lerp 延遲）
  setFov(fov),                           // 平滑漸變由 main 呼叫端處理，此處直接設並 updateProjectionMatrix
  setShield(bool),                       // 飛機外圍綠色半透明護盾球顯示/隱藏
  shake(intensity, duration),            // 攝影機震動
  render(),
  resize(),                              // 監聽 window resize 自行處理亦可，但需對外提供
}
```
- 風格：明亮飽和卡通 Low-poly。`flatShading: true`、`MeshLambertMaterial`/`MeshToonMaterial`，色彩飽和。
- 背景：藍天漸層（大型 BackSide 球 + vertex color，或 CanvasTexture 背景），Fog 淡藍。
- 遠處飄浮方塊雲（BoxGeometry 組合）、飛過的近景雲層、地面格線或 low-poly 島嶼，皆隨 speed 往 +Z 捲動並循環回收。
- 飛機：機身（CapsuleGeometry/CylinderGeometry）、機翼、尾翼（垂直+水平）、前方螺旋槳（持續旋轉）、
  可愛風格（大圓頭、紅白配色）。模型機頭朝 **-Z**。
- 攝影機：第三人稱，位置約 plane + (0, 3, 11)，對 plane 位置做 lerp 跟隨（延遲感），lookAt 飛機前方。

## 生成與碰撞（src/spawner.js）

```js
export function createSpawner(scene) -> {
  update(dt, speed, elapsed, planePos) -> events[],   // elapsed：本局秒數，用於調整生成頻率
  consume(obstacleHandle),                            // 護盾擋下撞擊：移除該障礙並噴爆破粒子
  reset(),                                            // 清空所有物件（scene.remove + dispose）
}
// events 元素：
//  { type: 'hit',    kind: 'cloud'|'balloon'|'rock'|'bird', handle }
//  { type: 'pickup', kind: 'coin'|'turbo'|'shield', position: THREE.Vector3 }
```
障礙物（碰到 `hit`）：
1. `cloud` 烏雲：深灰蓬鬆（多顆 Icosahedron），間歇閃電特效（黃白發光線段/閃爍光）。
2. `balloon` 熱氣球：大型、慢速（相對速度 ×0.6）、橫向微擺。
3. `rock` 浮空岩石（高速，相對速度 ×1.5）；`bird` 鳥群可作為同類的變體（三隻一組，擺翼）。
道具（`pickup`，接取後立刻移除並噴粒子）：
1. `coin` 金星：金色、自發光、旋轉。
2. `turbo` 渦輪環：藍色發光 TorusGeometry，穿過即觸發。
3. `shield` 護盾泡泡：綠色半透明球。
- 生成：每隔 `interval` 秒在 SPAWN_Z、隨機 (x,y)∈BOUNDS 生成；`interval` 由約 1.1s 隨 elapsed 緩降到 0.55s。
  約 65% 障礙、35% 道具（道具中 coin 較多）。**道具不得生成在障礙物同一位置重疊**。
- 碰撞：使用球體距離（各物件給 `radius`；飛機半徑約 1.1），不得每幀 new 大量物件；
  只對 `z` 在 [-6, 6] 的物件做檢測以省效能。
- 回收：`z > 20` 時 `scene.remove` + 釋放 geometry/material（共用的 geometry/material 不得重複 dispose 後再使用；
  請在建立時快取共用資源，單一物件移除時只 remove 不 dispose 共用資源，`reset()` 與模組層級才 dispose）。
- 粒子：小型 Points 或小方塊粒子池，自行在 `update` 中推進；金色（coin）、藍色（turbo）、綠色（shield）、灰橘（爆破）。

## 音效（src/audio.js）

```js
export function unlockAudio()            // 使用者首次點擊時呼叫（解除瀏覽器自動播放限制）
export function playSfx(name)            // 'coin'|'turbo'|'shield'|'shieldBreak'|'crash'|'click'
export function setMuted(bool)
```
以 `AudioContext` 振盪器合成，不載入任何音檔；`unlockAudio` 之前呼叫 `playSfx` 必須安全無動作。

## UI（src/ui.js）

```js
export function createUI() -> {
  showScreen('menu'|'play'|'gameover'),
  updateHud({ score, speed, timeSec, turbo: {remaining,total}|null, shield: bool }),
  setWsStatus(state, raw),               // state 同 input.wsState()；raw 同 input.wsRaw()
  showGameOver({ score, timeSec }),      // 填入結果、清空名字輸入框
  renderLeaderboard(entries, highlightIndex?),   // 前 10：名次、名字、分數
  getDifficulty(), setDifficulty(key), onDifficulty(cb /* cb(key) */),
  onStart(cb), onBackToMenu(cb), onSave(cb /* cb(name) */),
  onDownload(cb),                        // 「下載 leaderboard.json」按鈕
}
```
- 三畫面疊在 `<canvas id="game">` 上：**menu**（標題「卡通飛行員」、操作說明、WS 狀態、醒目「開始飛行」）、
  **play**（頂部分數、右上速度、Buff 倒數條：渦輪有條、護盾顯示圖示；角落 WS 燈號＋三軸即時數值）、
  **gameover**（最終得分、存活時間、名字輸入、「儲存成績」、排行榜、「回主選單」、「下載 leaderboard.json」）。
- WS 燈號與數值在 menu 與 play 都要看得到。
- 現代感 CSS：圓角卡片、半透明毛玻璃、粗圓體字（使用系統字型堆疊，不載入外部字型），
  手機寬度也不破版；所有按鈕有 hover/focus 狀態；對比度足夠。
- 名字輸入需 trim、限 12 字、空白時預設「匿名」。

## 排行榜（src/leaderboard.js）

```js
export async function loadBoard() -> entries[]              // [{name,score,timeSec,date}] 已排序，最多 10 筆
export async function saveScore(name, score, timeSec) -> { entries, index }  // index：新成績名次，未進榜 -1
export function downloadJson()                               // 下載目前榜單成 leaderboard.json
export function storageMode() -> 'server'|'local'
```
- 讀取順序：`fetch('./leaderboard.json')`（有伺服器/GitHub Pages 的種子檔）與 `localStorage('lv_flight_board')` 合併排序；
- 寫入：先嘗試 `POST /api/leaderboard`（若有伺服器），失敗則寫 localStorage；兩者都不得讓遊戲拋錯。
- `file://` 開啟時 fetch 會失敗，要靜默退回 localStorage。所有 localStorage 存取包 try/catch。

## 主迴圈與狀態（src/main.js）

狀態：`menu` → `play` → `gameover` → `play`。
- `menu`：飛機自動平穩巡航（輕微上下浮動），input.setEnabled(false)，世界捲動、不生成物件。
- `play`：input.setEnabled(true)；spawner 運作；分數 `score += 10 * dt * (turbo ? 2 : 1)`（每秒基礎 10 分）＋ 道具加分；
  coin：+500 分、音效；turbo：5 秒（重複吃則重置為 5 秒），速度 ×1.6、FOV 平滑 70→90，期間時間分數 ×2；
  shield：持有後抵擋一次 hit（呼叫 `spawner.consume(handle)`，播 shieldBreak，護盾消失）。
- 無護盾 hit：`world.shake(1.2, 0.5)`、crash 音效、切到 `gameover`，延遲約 0.6 秒才顯示畫面（讓震動可見）。
- `gameover` → 「回主選單」：重設世界與 Buff 後回到 `menu`，玩家可更改難度，再按「開始飛行」進入 `play`。UI 透過 `onBackToMenu(cb)` 註冊回呼。
- 儲存成績 → `saveScore` → `renderLeaderboard(entries, index)`；進入 gameover 時就先 `loadBoard` 顯示榜單。
- 首次使用者點擊（開始按鈕）時呼叫 `unlockAudio()`。
- 速度顯示以 `Math.round(speed * 3.6)` km/h 風格即可。
- 使用 `requestAnimationFrame`，dt 上限 0.05 秒（分頁切換後不要暴衝）。
- main.js 只負責組裝；不得在其中塞入模型或 DOM 結構細節。

## 驗收（協調者會做）

`node --check` 全部通過；以瀏覽器開啟（本機靜態伺服器）無 console 錯誤；鍵盤可完整玩完一局並存榜。

## 附錄：主選單操作提示

- 瀏覽器內建的傾斜操控（DeviceOrientation）已移除（iOS 不支援）。
- 主選單依指標能力顯示觸控搖桿或鍵盤與感測器提示。瀏覽器同時回報粗略與精細指標時，會顯示兩種提示的精簡版。
- 感測器提示燈與 WebSocket 狀態面板共用連線狀態。

## 附錄：遊戲 WebSocket 連線設定

遊戲從根目錄的 `config.json` 讀取 `ws_port`（預設 8765）、`ws_url`（進階）與 `reconnect_ms`。連線網址依序取有效的 `?wsp=埠號`（連 `ws://localhost:埠號/`）、`?ws=ws://…`、設定檔的 `ws_url`、設定檔的 `ws_port`、預設的 `ws://localhost:8765/`。`ws_url` 為空字串且沒有有效的查詢參數時，遊戲停用 WebSocket。

中繼器只原樣轉送資料（CSV 單列或 JSON，型別自動辨識），不做換算；收到的每則訊息由 `src/sensor-map.js` 的 `mapSensor(data)` 換算成 `{pitch, roll, yaw}`（回傳 null 代表忽略），逾時訊息 `{"_timeout":true}` 會使感測器指令歸零。開始遊戲時呼叫 `input.calibrate()`（取最近 0.5 秒平均姿態為零點，按 C 可重新校正），感測器指令為相對零點的變化量。

`reconnect_ms` 預設為 2000 毫秒，數值限制在 500～30000 毫秒。從 `file://` 開啟、讀取或解析失敗時，遊戲會靜默使用預設設定。鍵盤與觸控可在設定載入期間使用。

## 附錄：攻擊行為、暫停與提示

- **追蹤飛彈（missile）**：障礙生成時依難度的 `startMissile`→`maxMissile` 機率改為飛彈。飛彈邊飛邊以不超過 `homingSpeed`（easy 7、normal 9、hard 11 單位/秒）的橫向速度追向飛機位置，距離飛機剩 0.8 秒時鎖定方向不再轉向。
- **防掛機**：玩家停在 2.5 單位範圍內超過 1.8 秒，就在附近派出一顆飛彈，之後每 1 秒再派一顆，直到玩家移動。
- **暫停**：Esc、P 或 HUD 暫停鈕切換；分頁切到背景自動暫停。暫停畫面可「繼續飛行」或「回主選單」。狀態機新增 `paused`。
- **提示（toast）**：`ui.showToast(text)`；按 C 校正時顯示結果，開始遊戲且有感測器資料時顯示已校正。

## 附錄：亂流與飛彈頻率（難度表）

- `DIFFICULTY[*].turbulence`：`{minGap, maxGap, duration, strength, sluggish, kick, fogFar}`。簡單為 `null`（無亂流）；普通每 12～20 秒一陣、6 秒、推擠強度 10；困難每 7～11 秒一陣、9 秒、強度 16。亂流同時：霧拉近變灰、天空與光線變暗（`world.setStorm(level, fogFar)`，普通 fogFar 150、困難 105）、操控靈敏度降低（`sluggish` 普通 0.3、困難 0.5）、每 0.7～1.6 秒一次突發猛推（`kick`）。亂流期間 `audio.setStorm(level)` 播放循環噪音（低頻轟隆聲＋忽強忽弱的風聲），隨淡入淡出變化，暫停或結束時關閉。亂流期間飛機被兩組不同頻率的正弦推擠（x 為主、y 約 0.7 倍），伴隨側傾與鏡頭抖動，前後 0.6 秒淡入淡出，開始時顯示「⚠ 亂流來襲！」。
- 飛彈機率（`startMissile`→`maxMissile`）：簡單 0.2→0.45、普通 0.35→0.65、困難 0.5→0.8；`salvo` 為連射機率（再多一顆稍後 18 單位出現的飛彈）：簡單 0.1、普通 0.3、困難 0.5。
