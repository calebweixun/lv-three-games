// 感測器資料換算（網頁端）。
//
// 中繼器（LabRelay）只把 LabVIEW 送來的資料「原樣」轉成 JSON，不做任何換算；
// 偏移、增益、公式都寫在這裡，改這個檔案就能適應不同的感測器或自訂欄位。
//
// 輸入 data：中繼器送來的一則訊息（物件、陣列、數字、布林、字串都可能，視 LabVIEW 送的內容而定）。
//   預設（T-10A）：{ "x": 1.6, "y": 1.6, "z": 1.93, "gyro": 1.35 }，單位 V，欄位名稱來自 relay.json 的 fields。
// 回傳：{ pitch, roll, yaw }（度；yaw 是左右移動指令），資料不適用時回傳 null（該則訊息會被忽略）。

// ---- T-10A 校正參數（實機量測後改這裡）----
const ACCEL_OFFSET = { x: 1.6, y: 1.6, z: 1.6 }; // 加速規零偏（V）
const ACCEL_GAIN = { x: 1, y: 1, z: 1 };         // 加速規縮放，負值可反轉方向
const GYRO_OFFSET = 1.35;                        // 陀螺儀靜止電壓（V）
const GYRO_GAIN = 1;
const YAW_SCALE = 180;                           // 陀螺儀 → yaw 指令的倍率，負值可反轉
const LIMIT = 90;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const isNum = v => typeof v === 'number' && Number.isFinite(v);

export function mapSensor(data) {
  if (!data || typeof data !== 'object') return null;

  // 已經是姿態資料（例如其他程式直接送 pitch/roll/yaw）就直接使用。
  if (isNum(data.pitch) && isNum(data.roll) && isNum(data.yaw)) {
    return { pitch: data.pitch, roll: data.roll, yaw: data.yaw };
  }

  // 範例：布林、字串、陣列欄位也能在這裡使用，例如
  //   if (data.button === true) { ... }         // 布林
  //   const level = data.axes?.[2];             // 陣列
  //   if (data.mode === 'boost') { ... }        // 字串

  if (![data.x, data.y, data.z, data.gyro].every(isNum)) return null;
  const ax = (data.x - ACCEL_OFFSET.x) * ACCEL_GAIN.x;
  const ay = (data.y - ACCEL_OFFSET.y) * ACCEL_GAIN.y;
  const az = (data.z - ACCEL_OFFSET.z) * ACCEL_GAIN.z;
  const gyro = (data.gyro - GYRO_OFFSET) * GYRO_GAIN;
  const deg = 180 / Math.PI;
  return {
    pitch: clamp(Math.atan2(ax, Math.hypot(ay, az)) * deg, -LIMIT, LIMIT),
    roll: clamp(Math.atan2(ay, az) * deg, -LIMIT, LIMIT),
    yaw: clamp(gyro * YAW_SCALE, -LIMIT, LIMIT),
  };
}
