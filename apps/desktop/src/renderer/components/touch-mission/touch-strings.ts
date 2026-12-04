import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export interface TouchMissionStrings {
  railLabel: string;
  launcherButton: string;
  exitTouchMode: string;
  connectedLabel: string;
  disconnectedLabel: string;
  armedLabel: string;
  disarmedLabel: string;
  statsSummary: (count: number, distM: number, timeS: number) => string;
  downloadFc: string;
  downloading: string;
  toolPan: string;
  toolTapAdd: string;
  toolDrawPath: string;
  toolCrosshair: string;
  undo: string;
  redo: string;
  resetNorth: string;
  zoomIn: string;
  zoomOut: string;
  fitMission: string;
  centerVehicle: string;
  autoTakeoffRtl: string;
  addAtCrosshair: (altM: number) => string;
  defaultAltLabel: string;
  drawHint: string;
  crosshairHint: string;
  tapAddHint: string;
  previewTitle: (count: number, distM: number) => string;
  densitySparse: string;
  densityBalanced: string;
  densityDetailed: string;
  splineOn: string;
  splineOff: string;
  redraw: string;
  applyRoute: string;
  cmdWp: string;
  cmdSpline: string;
  cmdLoiter: string;
  cmdTakeoff: string;
  cmdLand: string;
  cmdRtl: string;
  moveEarlier: string;
  moveLater: string;
  deleteWp: string;
  clearMission: string;
  confirmClear: string;
  emptyMissionHint: string;
  slideToUpload: (count: number) => string;
  uploading: string;
  offlineSyncHint: string;
  previewModeBanner: string;
  dragWaypointLabel: (num: number) => string;
  uploadSuccess: string;
  uploadFailed: string;
  downloadSuccess: (count: number) => string;
  downloadFailed: string;
  safetyAddedTakeoffRtl: string;
  safetyAlreadyComplete: string;
  layerCycleTip: string;
  layerNames: Record<string, string>;
  lanButton: string;
  lanTitle: string;
  lanDesc: string;
  lanRunning: string;
  lanStopped: string;
  lanStart: string;
  lanStop: string;
  lanClients: (n: number) => string;
  lanCopy: string;
  lanCopied: string;
  lanScanHint: string;
  collapseDock: string;
  expandDock: string;
  lanRemoteConnected: (host: string) => string;
  lanRemoteConnecting: string;
  lanRemoteOffline: string;
  checkButton: string;
  checkStop: string;
  checkSafetyMargin: string;
  checkSafetyMarginTitle: string;
  checkSafetyMarginDesc: string;
  checkRunNow: string;
  checkNeedWaypoints: string;
  checkLoadingTerrain: string;
  checkScanningProgress: (legLabel: string, pct: number, marginM: number) => string;
  checkProbeClearance: (clearanceM: number) => string;
  checkProbeDanger: (clearanceM: number) => string;
  checkElevationUnavailable: string;
  checkHazardTitle: (wpNum: number) => string;
  checkHazardSegment: (fromNum: number, toNum: number) => string;
  checkHazardKindTerrain: string;
  checkHazardKindBuilding: string;
  checkMetricFlightAlt: string;
  checkMetricObstacleTop: string;
  checkMetricClearance: string;
  checkObstacleDetail: (terrainM: number, buildingM: number) => string;
  checkClearanceVsMargin: (clearanceM: number, marginM: number) => string;
  checkAutoRaise: (wpNum: number, newAltM: number, deltaM: number) => string;
  checkContinueScan: string;
  checkEditWp: string;
  checkPassTitle: string;
  checkPassSummary: (minClearanceM: number, marginM: number, hasBuildings: boolean) => string;
  checkRecheck: string;
  checkDismiss: string;
  rcButton: string;
  rcTitle: string;
  rcSubtitle: string;
  rcInputOn: string;
  rcInputOff: string;
  rcConnected: (name: string) => string;
  rcWaiting: string;
  rcDeviceLabel: string;
  rcDeviceCustom: string;
  rcDeviceXbox: string;
  rcDeviceSteamDeck: string;
  rcStickModeLabel: string;
  rcMode2: string;
  rcMode1: string;
  rcLeftStick: string;
  rcRightStick: string;
  rcMode2Left: string;
  rcMode2Right: string;
  rcMode1Left: string;
  rcMode1Right: string;
  rcTakeControl: string;
  rcReleaseControl: string;
  rcControllingFps: (fps: number) => string;
  rcHintXbox: string;
  rcHintSteamDeck: string;
  rcRoll: string;
  rcPitch: string;
  rcThrottle: string;
  rcYaw: string;
}

const ZH_TW: TouchMissionStrings = {
  railLabel: '觸控導航', // i18n-exempt
  launcherButton: '觸控導航模式', // i18n-exempt
  exitTouchMode: '返回標準版', // i18n-exempt
  connectedLabel: '已連線', // i18n-exempt
  disconnectedLabel: '未連線', // i18n-exempt
  armedLabel: '解鎖', // i18n-exempt
  disarmedLabel: '上鎖', // i18n-exempt
  statsSummary: (count, distM, timeS) =>
    `${count} 航點 · ${distM >= 1000 ? `${(distM / 1000).toFixed(2)} km` : `${Math.round(distM)} m`} · ~${Math.round(timeS)}s`, // i18n-exempt
  downloadFc: '下載任務', // i18n-exempt
  downloading: '下載中…', // i18n-exempt
  toolPan: '平移', // i18n-exempt
  toolTapAdd: '點按加點', // i18n-exempt
  toolDrawPath: '手繪航線', // i18n-exempt
  toolCrosshair: '準心放點', // i18n-exempt
  undo: '復原', // i18n-exempt
  redo: '重做', // i18n-exempt
  resetNorth: '正北', // i18n-exempt
  zoomIn: '放大', // i18n-exempt
  zoomOut: '縮小', // i18n-exempt
  fitMission: '全覽', // i18n-exempt
  centerVehicle: '飛機', // i18n-exempt
  autoTakeoffRtl: '補起降', // i18n-exempt
  addAtCrosshair: (altM) => `＋ 在準心放點 (${altM}m)`, // i18n-exempt
  defaultAltLabel: '預設高', // i18n-exempt
  drawHint: '單指直接在地圖上劃出飛行路線', // i18n-exempt
  crosshairHint: '移動地圖對準目標後點擊下方放點（支援雙擊上下滑縮放）', // i18n-exempt
  tapAddHint: '點擊地圖新增航點，按住航點可拖曳（上方顯示防遮擋放大座標）', // i18n-exempt
  previewTitle: (count, distM) =>
    `手繪預覽 · ${count} 個航點 (${Math.round(distM)} m)`, // i18n-exempt
  densitySparse: '精簡', // i18n-exempt
  densityBalanced: '標準', // i18n-exempt
  densityDetailed: '細緻', // i18n-exempt
  splineOn: 'Spline 曲線', // i18n-exempt
  splineOff: '直線航點', // i18n-exempt
  redraw: '重畫', // i18n-exempt
  applyRoute: '套用航線', // i18n-exempt
  cmdWp: '航點', // i18n-exempt
  cmdSpline: '曲線', // i18n-exempt
  cmdLoiter: '盤旋', // i18n-exempt
  cmdTakeoff: '起飛', // i18n-exempt
  cmdLand: '降落', // i18n-exempt
  cmdRtl: '返航', // i18n-exempt
  moveEarlier: '前移', // i18n-exempt
  moveLater: '後移', // i18n-exempt
  deleteWp: '刪除', // i18n-exempt
  clearMission: '清空', // i18n-exempt
  confirmClear: '確定清空?', // i18n-exempt
  emptyMissionHint: '點擊地圖或用「手繪航線」劃出第一條飛行路徑', // i18n-exempt
  slideToUpload: (count) => `向右滑動上傳 ${count} 個任務點至飛控`, // i18n-exempt
  uploading: '正在上傳至飛控…', // i18n-exempt
  offlineSyncHint: '離線規劃中 · 航點已即時同步至標準任務規劃', // i18n-exempt
  previewModeBanner: '瀏覽器手勢預覽模式（使用線上圖磚）', // i18n-exempt
  dragWaypointLabel: (num) => `WP #${num}`, // i18n-exempt
  uploadSuccess: '任務已成功上傳至飛控', // i18n-exempt
  uploadFailed: '任務上傳失敗，請檢查連線', // i18n-exempt
  downloadSuccess: (count) => `已從飛控下載 ${count} 個項目`, // i18n-exempt
  downloadFailed: '下載飛控任務失敗', // i18n-exempt
  safetyAddedTakeoffRtl: '已補齊起飛與返航指令', // i18n-exempt
  safetyAlreadyComplete: '任務已包含起飛與返航/降落', // i18n-exempt
  layerCycleTip: '切換圖資', // i18n-exempt
  layerNames: {
    googleSat: 'Google 衛星', // i18n-exempt
    satellite: 'Esri 衛星', // i18n-exempt
    osm: '街道地圖', // i18n-exempt
    dark: '深色地圖', // i18n-exempt
    terrain: '地形等高', // i18n-exempt
  },
  lanButton: '無線連線', // i18n-exempt
  lanTitle: 'Wi-Fi 觸控裝置連線（手機 / 平板 / 掌機）', // i18n-exempt
  lanDesc: '在相同 Wi-Fi 下用 iPhone、Android、iPad、Steam Deck 或 ROG Ally 瀏覽器開啟下方網址，即可自動進入觸控導航並即時同步任務與飛控上傳。', // i18n-exempt
  lanRunning: '服務運行中', // i18n-exempt
  lanStopped: '已停止', // i18n-exempt
  lanStart: '啟動服務', // i18n-exempt
  lanStop: '停止服務', // i18n-exempt
  lanClients: (n) => `已連線裝置：${n}`, // i18n-exempt
  lanCopy: '複製網址', // i18n-exempt
  lanCopied: '已複製', // i18n-exempt
  lanScanHint: '使用手機或平板相機掃描，即可直接開啟觸控導航', // i18n-exempt
  collapseDock: '收合面板', // i18n-exempt
  expandDock: '展開航點與上傳', // i18n-exempt
  lanRemoteConnected: (host) => `Wi-Fi 已連線主機 (${host})`, // i18n-exempt
  lanRemoteConnecting: '正在連線至 Mac 主機…', // i18n-exempt
  lanRemoteOffline: '主機未連線 · 目前為離線預覽模式', // i18n-exempt
  checkButton: 'Check', // i18n-exempt
  checkStop: '停止', // i18n-exempt
  checkSafetyMargin: '安全邊界', // i18n-exempt
  checkSafetyMarginTitle: '3D 地景碰撞安全邊界', // i18n-exempt
  checkSafetyMarginDesc: '檢查航線與 3D DEM 地形及建物高度的最小垂直淨空（預設 15m）。', // i18n-exempt
  checkRunNow: '立即開始檢查', // i18n-exempt
  checkNeedWaypoints: '請先在地圖上新增至少 1 個航點再進行檢查', // i18n-exempt
  checkLoadingTerrain: '正在載入 3D 地形與建物高度資料…', // i18n-exempt
  checkScanningProgress: (legLabel, pct, marginM) =>
    `3D 碰撞檢查中 · ${legLabel} (${pct}%) · 邊界 ${marginM}m`, // i18n-exempt
  checkProbeClearance: (clearanceM) => `淨空 +${Math.round(clearanceM)}m`, // i18n-exempt
  checkProbeDanger: (clearanceM) =>
    clearanceM < 0 ? `穿地 ${Math.round(clearanceM)}m` : `淨空僅 ${Math.round(clearanceM)}m`, // i18n-exempt
  checkElevationUnavailable: '無法取得 3D 地形高度資料，請確認網路連線或離線地形快取', // i18n-exempt
  checkHazardTitle: (wpNum) => `碰撞危險警報 · 停在 WP #${wpNum}`, // i18n-exempt
  checkHazardSegment: (fromNum, toNum) =>
    fromNum === toNum ? `WP #${fromNum}` : `WP #${fromNum} → #${toNum}`, // i18n-exempt
  checkHazardKindTerrain: '3D 地形碰撞', // i18n-exempt
  checkHazardKindBuilding: '3D 建物碰撞', // i18n-exempt
  checkMetricFlightAlt: '航線高度 (MSL)', // i18n-exempt
  checkMetricObstacleTop: '3D 障礙頂部', // i18n-exempt
  checkMetricClearance: '實際淨空', // i18n-exempt
  checkObstacleDetail: (terrainM, buildingM) =>
    buildingM > 0
      ? `${Math.round(terrainM + buildingM)}m (地${Math.round(terrainM)}+建${Math.round(buildingM)})`
      : `${Math.round(terrainM)}m (地形)`, // i18n-exempt
  checkClearanceVsMargin: (clearanceM, marginM) =>
    `${clearanceM >= 0 ? '+' : ''}${Math.round(clearanceM)}m / 需 ${marginM}m`, // i18n-exempt
  checkAutoRaise: (wpNum, newAltM, deltaM) => `抬升 WP #${wpNum} 至 ${newAltM}m (+${deltaM}m)`, // i18n-exempt
  checkContinueScan: '繼續檢查', // i18n-exempt
  checkEditWp: '停在此航點調整', // i18n-exempt
  checkPassTitle: '3D 地景碰撞檢查通過', // i18n-exempt
  checkPassSummary: (minClearanceM, marginM, hasBuildings) =>
    `最低淨空 +${Math.round(minClearanceM)}m（安全邊界 ${marginM}m）· ${hasBuildings ? '已檢查 3D 地形與建物' : '已檢查 3D 地形'}`, // i18n-exempt
  checkRecheck: '重新檢查', // i18n-exempt
  checkDismiss: '關閉', // i18n-exempt
  rcButton: 'RC', // i18n-exempt
  rcTitle: '掌機遙控器設定 (DJI 風格)', // i18n-exempt
  rcSubtitle: '搖桿專用於飛行控制，觸控螢幕與觸控板負責 GCS 導航。', // i18n-exempt
  rcInputOn: '已開啟', // i18n-exempt
  rcInputOff: '已關閉', // i18n-exempt
  rcConnected: (name) => `已偵測：${name}`, // i18n-exempt
  rcWaiting: '請撥動任一搖桿或按鍵喚醒控制器…', // i18n-exempt
  rcDeviceLabel: '掌機 / 控制器設備', // i18n-exempt
  rcDeviceCustom: '自訂 / 遙控器', // i18n-exempt
  rcDeviceXbox: 'Xbox / ROG Ally', // i18n-exempt
  rcDeviceSteamDeck: 'Steam Deck / Controller', // i18n-exempt
  rcStickModeLabel: '遙控模式', // i18n-exempt
  rcMode2: '美國手 (Mode 2)', // i18n-exempt
  rcMode1: '日本手 (Mode 1)', // i18n-exempt
  rcLeftStick: '左搖桿', // i18n-exempt
  rcRightStick: '右搖桿', // i18n-exempt
  rcMode2Left: '油門 ↑↓ · 偏航 ←→', // i18n-exempt
  rcMode2Right: '俯仰 ↑↓ · 橫滾 ←→', // i18n-exempt
  rcMode1Left: '俯仰 ↑↓ · 偏航 ←→', // i18n-exempt
  rcMode1Right: '油門 ↑↓ · 橫滾 ←→', // i18n-exempt
  rcTakeControl: '接管飛控搖桿', // i18n-exempt
  rcReleaseControl: '釋放回接收機', // i18n-exempt
  rcControllingFps: (fps) => `RC 控制中 (${fps} Hz)`, // i18n-exempt
  rcHintXbox: 'ROG Ally：請透過 Armoury Crate 切換為「手把模式 (Gamepad)」。', // i18n-exempt
  rcHintSteamDeck: 'Steam Deck 桌面模式：長按右上 ≡ 鍵 2–3 秒切換至 Gamepad 模式；Game Mode 請套用 Gamepad with Mouse Trackpad。', // i18n-exempt
  rcRoll: '橫滾', // i18n-exempt
  rcPitch: '俯仰', // i18n-exempt
  rcThrottle: '油門', // i18n-exempt
  rcYaw: '偏航', // i18n-exempt
};

const ZH_CN: TouchMissionStrings = {
  ...ZH_TW,
  railLabel: '触控导航', // i18n-exempt
  launcherButton: '触控导航模式', // i18n-exempt
  exitTouchMode: '返回标准版', // i18n-exempt
  connectedLabel: '已连接', // i18n-exempt
  disconnectedLabel: '未连接', // i18n-exempt
  armedLabel: '解锁', // i18n-exempt
  disarmedLabel: '上锁', // i18n-exempt
  statsSummary: (count, distM, timeS) =>
    `${count} 航点 · ${distM >= 1000 ? `${(distM / 1000).toFixed(2)} km` : `${Math.round(distM)} m`} · ~${Math.round(timeS)}s`, // i18n-exempt
  downloadFc: '下载任务', // i18n-exempt
  downloading: '下载中…', // i18n-exempt
  toolTapAdd: '点击加点', // i18n-exempt
  toolDrawPath: '手绘航线', // i18n-exempt
  toolCrosshair: '准心放点', // i18n-exempt
  undo: '撤销', // i18n-exempt
  centerVehicle: '飞机', // i18n-exempt
  autoTakeoffRtl: '补起降', // i18n-exempt
  addAtCrosshair: (altM) => `＋ 在准心放点 (${altM}m)`, // i18n-exempt
  defaultAltLabel: '默认高', // i18n-exempt
  drawHint: '单指直接在地图上划出飞行路线', // i18n-exempt
  crosshairHint: '移动地图对准目标后点击下方放点（支持双击上下滑缩放）', // i18n-exempt
  tapAddHint: '点击地图添加航点，按住航点可拖动（上方显示防遮挡放大坐标）', // i18n-exempt
  previewTitle: (count, distM) =>
    `手绘预览 · ${count} 个航点 (${Math.round(distM)} m)`, // i18n-exempt
  densitySparse: '精简', // i18n-exempt
  densityBalanced: '标准', // i18n-exempt
  densityDetailed: '细致', // i18n-exempt
  splineOn: 'Spline 曲线', // i18n-exempt
  splineOff: '直线航点', // i18n-exempt
  redraw: '重画', // i18n-exempt
  applyRoute: '应用航线', // i18n-exempt
  cmdWp: '航点', // i18n-exempt
  cmdSpline: '曲线', // i18n-exempt
  cmdLoiter: '盘旋', // i18n-exempt
  cmdTakeoff: '起飞', // i18n-exempt
  cmdLand: '降落', // i18n-exempt
  cmdRtl: '返航', // i18n-exempt
  moveEarlier: '前移', // i18n-exempt
  moveLater: '后移', // i18n-exempt
  deleteWp: '删除', // i18n-exempt
  confirmClear: '确定清空?', // i18n-exempt
  emptyMissionHint: '点击地图或用「手绘航线」划出第一条飞行路径', // i18n-exempt
  slideToUpload: (count) => `向右滑动上传 ${count} 个任务点至飞控`, // i18n-exempt
  uploading: '正在上传至飞控…', // i18n-exempt
  offlineSyncHint: '离线规划中 · 航点已实时同步至标准任务规划', // i18n-exempt
  previewModeBanner: '浏览器手势预览模式（使用在线瓦片）', // i18n-exempt
  uploadSuccess: '任务已成功上传至飞控', // i18n-exempt
  uploadFailed: '任务上传失败，请检查连接', // i18n-exempt
  downloadSuccess: (count) => `已从飞控下载 ${count} 个项目`, // i18n-exempt
  downloadFailed: '下载飞控任务失败', // i18n-exempt
  safetyAddedTakeoffRtl: '已补齐起飞与返航指令', // i18n-exempt
  safetyAlreadyComplete: '任务已包含起飞与返航/降落', // i18n-exempt
  layerCycleTip: '切换图层', // i18n-exempt
  layerNames: {
    googleSat: 'Google 卫星', // i18n-exempt
    satellite: 'Esri 卫星', // i18n-exempt
    osm: '街道地图', // i18n-exempt
    dark: '深色地图', // i18n-exempt
    terrain: '地形等高', // i18n-exempt
  },
  lanButton: '无线连接', // i18n-exempt
  lanTitle: 'Wi-Fi 触控设备连接（手机 / 平板 / 掌机）', // i18n-exempt
  lanDesc: '在相同 Wi-Fi 下用 iPhone、Android、iPad、Steam Deck 或 ROG Ally 浏览器打开下方网址，即可自动进入触控导航并实时同步任务与飞控上传。', // i18n-exempt
  lanRunning: '服务运行中', // i18n-exempt
  lanStopped: '已停止', // i18n-exempt
  lanStart: '启动服务', // i18n-exempt
  lanStop: '停止服务', // i18n-exempt
  lanClients: (n) => `已连接设备：${n}`, // i18n-exempt
  lanCopy: '复制网址', // i18n-exempt
  lanCopied: '已复制', // i18n-exempt
  lanScanHint: '使用手机或平板相机扫描，即可直接打开触控导航', // i18n-exempt
  collapseDock: '收起面板', // i18n-exempt
  expandDock: '展开航点与上传', // i18n-exempt
  lanRemoteConnected: (host) => `Wi-Fi 已连接主机 (${host})`, // i18n-exempt
  lanRemoteConnecting: '正在连接至主机…', // i18n-exempt
  lanRemoteOffline: '主机未连接 · 当前为离线预览模式', // i18n-exempt
  checkButton: 'Check', // i18n-exempt
  checkStop: '停止', // i18n-exempt
  checkSafetyMargin: '安全边界', // i18n-exempt
  checkSafetyMarginTitle: '3D 地景碰撞安全边界', // i18n-exempt
  checkSafetyMarginDesc: '检查航线与 3D DEM 地形及建筑高度的最小垂直净空（默认 15m）。', // i18n-exempt
  checkRunNow: '立即开始检查', // i18n-exempt
  checkNeedWaypoints: '请先在地图上添加至少 1 个航点再进行检查', // i18n-exempt
  checkLoadingTerrain: '正在加载 3D 地形与建筑高度数据…', // i18n-exempt
  checkScanningProgress: (legLabel, pct, marginM) =>
    `3D 碰撞检查中 · ${legLabel} (${pct}%) · 边界 ${marginM}m`, // i18n-exempt
  checkProbeClearance: (clearanceM) => `净空 +${Math.round(clearanceM)}m`, // i18n-exempt
  checkProbeDanger: (clearanceM) =>
    clearanceM < 0 ? `穿地 ${Math.round(clearanceM)}m` : `净空仅 ${Math.round(clearanceM)}m`, // i18n-exempt
  checkElevationUnavailable: '无法获取 3D 地形高度数据，请确认网络连接或离线地形缓存', // i18n-exempt
  checkHazardTitle: (wpNum) => `碰撞危险警报 · 停在 WP #${wpNum}`, // i18n-exempt
  checkHazardSegment: (fromNum, toNum) =>
    fromNum === toNum ? `WP #${fromNum}` : `WP #${fromNum} → #${toNum}`, // i18n-exempt
  checkHazardKindTerrain: '3D 地形碰撞', // i18n-exempt
  checkHazardKindBuilding: '3D 建筑碰撞', // i18n-exempt
  checkMetricFlightAlt: '航线高度 (MSL)', // i18n-exempt
  checkMetricObstacleTop: '3D 障碍顶部', // i18n-exempt
  checkMetricClearance: '实际净空', // i18n-exempt
  checkObstacleDetail: (terrainM, buildingM) =>
    buildingM > 0
      ? `${Math.round(terrainM + buildingM)}m (地${Math.round(terrainM)}+建${Math.round(buildingM)})`
      : `${Math.round(terrainM)}m (地形)`, // i18n-exempt
  checkClearanceVsMargin: (clearanceM, marginM) =>
    `${clearanceM >= 0 ? '+' : ''}${Math.round(clearanceM)}m / 需 ${marginM}m`, // i18n-exempt
  checkAutoRaise: (wpNum, newAltM, deltaM) => `抬升 WP #${wpNum} 至 ${newAltM}m (+${deltaM}m)`, // i18n-exempt
  checkContinueScan: '继续检查', // i18n-exempt
  checkEditWp: '停在此航点调整', // i18n-exempt
  checkPassTitle: '3D 地景碰撞检查通过', // i18n-exempt
  checkPassSummary: (minClearanceM, marginM, hasBuildings) =>
    `最低净空 +${Math.round(minClearanceM)}m（安全边界 ${marginM}m）· ${hasBuildings ? '已检查 3D 地形与建筑' : '已检查 3D 地形'}`, // i18n-exempt
  checkRecheck: '重新检查', // i18n-exempt
  checkDismiss: '关闭', // i18n-exempt
  rcButton: 'RC', // i18n-exempt
  rcTitle: '掌机遥控器设置 (DJI 风格)', // i18n-exempt
  rcSubtitle: '摇杆专用于飞行控制，触控屏幕与触控板负责 GCS 导航。', // i18n-exempt
  rcInputOn: '已开启', // i18n-exempt
  rcInputOff: '已关闭', // i18n-exempt
  rcConnected: (name) => `已检测：${name}`, // i18n-exempt
  rcWaiting: '请拨动任一摇杆或按键唤醒控制器…', // i18n-exempt
  rcDeviceLabel: '掌机 / 控制器设备', // i18n-exempt
  rcDeviceCustom: '自定义 / 遥控器', // i18n-exempt
  rcDeviceXbox: 'Xbox / ROG Ally', // i18n-exempt
  rcDeviceSteamDeck: 'Steam Deck / Controller', // i18n-exempt
  rcStickModeLabel: '遥控模式', // i18n-exempt
  rcMode2: '美国手 (Mode 2)', // i18n-exempt
  rcMode1: '日本手 (Mode 1)', // i18n-exempt
  rcLeftStick: '左摇杆', // i18n-exempt
  rcRightStick: '右摇杆', // i18n-exempt
  rcMode2Left: '油门 ↑↓ · 偏航 ←→', // i18n-exempt
  rcMode2Right: '俯仰 ↑↓ · 横滚 ←→', // i18n-exempt
  rcMode1Left: '俯仰 ↑↓ · 偏航 ←→', // i18n-exempt
  rcMode1Right: '油门 ↑↓ · 横滚 ←→', // i18n-exempt
  rcTakeControl: '接管飞控摇杆', // i18n-exempt
  rcReleaseControl: '释放回接收机', // i18n-exempt
  rcControllingFps: (fps) => `RC 控制中 (${fps} Hz)`, // i18n-exempt
  rcHintXbox: 'ROG Ally：请通过 Armoury Crate 切换为「手柄模式 (Gamepad)」。', // i18n-exempt
  rcHintSteamDeck: 'Steam Deck 桌面模式：长按右上 ≡ 键 2–3 秒切换至 Gamepad 模式；Game Mode 请应用 Gamepad with Mouse Trackpad。', // i18n-exempt
  rcRoll: '横滚', // i18n-exempt
  rcPitch: '俯仰', // i18n-exempt
  rcThrottle: '油门', // i18n-exempt
  rcYaw: '偏航', // i18n-exempt
};

const EN: TouchMissionStrings = {
  railLabel: 'Touch Nav', // i18n-exempt
  launcherButton: 'Touch Nav Mode', // i18n-exempt
  exitTouchMode: 'Standard View', // i18n-exempt
  connectedLabel: 'Connected', // i18n-exempt
  disconnectedLabel: 'Offline', // i18n-exempt
  armedLabel: 'ARMED', // i18n-exempt
  disarmedLabel: 'DISARMED', // i18n-exempt
  statsSummary: (count, distM, timeS) =>
    `${count} WP · ${distM >= 1000 ? `${(distM / 1000).toFixed(2)} km` : `${Math.round(distM)} m`} · ~${Math.round(timeS)}s`, // i18n-exempt
  downloadFc: 'Download', // i18n-exempt
  downloading: 'Downloading…', // i18n-exempt
  toolPan: 'Pan', // i18n-exempt
  toolTapAdd: 'Tap Add', // i18n-exempt
  toolDrawPath: 'Draw Path', // i18n-exempt
  toolCrosshair: 'Crosshair', // i18n-exempt
  undo: 'Undo', // i18n-exempt
  redo: 'Redo', // i18n-exempt
  resetNorth: 'North', // i18n-exempt
  zoomIn: 'Zoom In', // i18n-exempt
  zoomOut: 'Zoom Out', // i18n-exempt
  fitMission: 'Fit', // i18n-exempt
  centerVehicle: 'Vehicle', // i18n-exempt
  autoTakeoffRtl: 'Takeoff/RTL', // i18n-exempt
  addAtCrosshair: (altM) => `+ Drop WP at Center (${altM}m)`, // i18n-exempt
  defaultAltLabel: 'Default Alt', // i18n-exempt
  drawHint: 'Draw a flight path directly on the map with one finger', // i18n-exempt
  crosshairHint: 'Pan map under reticle, tap below to drop (double-tap + drag zooms)', // i18n-exempt
  tapAddHint: 'Tap map to add WP · Drag any pin (magnifier stays above fingertip)', // i18n-exempt
  previewTitle: (count, distM) =>
    `Path Preview · ${count} WPs (${Math.round(distM)} m)`, // i18n-exempt
  densitySparse: 'Sparse', // i18n-exempt
  densityBalanced: 'Balanced', // i18n-exempt
  densityDetailed: 'Detailed', // i18n-exempt
  splineOn: 'Spline', // i18n-exempt
  splineOff: 'Straight', // i18n-exempt
  redraw: 'Redraw', // i18n-exempt
  applyRoute: 'Apply Path', // i18n-exempt
  cmdWp: 'WP', // i18n-exempt
  cmdSpline: 'Spline', // i18n-exempt
  cmdLoiter: 'Loiter', // i18n-exempt
  cmdTakeoff: 'Takeoff', // i18n-exempt
  cmdLand: 'Land', // i18n-exempt
  cmdRtl: 'RTL', // i18n-exempt
  moveEarlier: 'Earlier', // i18n-exempt
  moveLater: 'Later', // i18n-exempt
  deleteWp: 'Delete', // i18n-exempt
  clearMission: 'Clear', // i18n-exempt
  confirmClear: 'Confirm Clear?', // i18n-exempt
  emptyMissionHint: 'Tap map or choose Draw Path to sketch your first route', // i18n-exempt
  slideToUpload: (count) => `Slide to Upload ${count} Items to FC`, // i18n-exempt
  uploading: 'Uploading to FC…', // i18n-exempt
  offlineSyncHint: 'Offline planning · Synced live with standard Mission view', // i18n-exempt
  previewModeBanner: 'Browser Gesture Preview Mode (online raster tiles)', // i18n-exempt
  dragWaypointLabel: (num) => `WP #${num}`, // i18n-exempt
  uploadSuccess: 'Mission uploaded to FC', // i18n-exempt
  uploadFailed: 'Mission upload failed', // i18n-exempt
  downloadSuccess: (count) => `Downloaded ${count} items from FC`, // i18n-exempt
  downloadFailed: 'Failed to download mission from FC', // i18n-exempt
  safetyAddedTakeoffRtl: 'Added missing Takeoff / RTL', // i18n-exempt
  safetyAlreadyComplete: 'Mission already has Takeoff and RTL / Land', // i18n-exempt
  layerCycleTip: 'Switch Map Layer', // i18n-exempt
  layerNames: {
    googleSat: 'Google Sat', // i18n-exempt
    satellite: 'Esri Sat', // i18n-exempt
    osm: 'Street', // i18n-exempt
    dark: 'Dark', // i18n-exempt
    terrain: 'Terrain', // i18n-exempt
  },
  lanButton: 'Wi-Fi Link', // i18n-exempt
  lanTitle: 'Wi-Fi Touch Companion (Phone / Tablet / Handheld)', // i18n-exempt
  lanDesc: 'Open this URL on iPhone, Android, iPad, Steam Deck, or ROG Ally on the same Wi-Fi to launch Touch Nav and sync missions & FC uploads live.', // i18n-exempt
  lanRunning: 'Running', // i18n-exempt
  lanStopped: 'Stopped', // i18n-exempt
  lanStart: 'Start Server', // i18n-exempt
  lanStop: 'Stop Server', // i18n-exempt
  lanClients: (n) => `Connected devices: ${n}`, // i18n-exempt
  lanCopy: 'Copy URL', // i18n-exempt
  lanCopied: 'Copied', // i18n-exempt
  lanScanHint: 'Scan with phone or tablet camera to open Touch Nav', // i18n-exempt
  collapseDock: 'Hide Panel', // i18n-exempt
  expandDock: 'Waypoints & Upload', // i18n-exempt
  lanRemoteConnected: (host) => `Wi-Fi linked to host (${host})`, // i18n-exempt
  lanRemoteConnecting: 'Connecting to host…', // i18n-exempt
  lanRemoteOffline: 'Host offline · standalone preview mode', // i18n-exempt
  checkButton: 'Check', // i18n-exempt
  checkStop: 'Stop', // i18n-exempt
  checkSafetyMargin: 'Safety Margin', // i18n-exempt
  checkSafetyMarginTitle: '3D Collision Safety Margin', // i18n-exempt
  checkSafetyMarginDesc: 'Minimum vertical clearance above 3D DEM terrain & buildings (default 15m).', // i18n-exempt
  checkRunNow: 'Start Check Now', // i18n-exempt
  checkNeedWaypoints: 'Add at least 1 waypoint on the map before checking', // i18n-exempt
  checkLoadingTerrain: 'Loading 3D terrain & building heights…', // i18n-exempt
  checkScanningProgress: (legLabel, pct, marginM) =>
    `Checking 3D clearance · ${legLabel} (${pct}%) · Margin ${marginM}m`, // i18n-exempt
  checkProbeClearance: (clearanceM) => `Clear +${Math.round(clearanceM)}m`, // i18n-exempt
  checkProbeDanger: (clearanceM) =>
    clearanceM < 0 ? `Impact ${Math.round(clearanceM)}m` : `Low +${Math.round(clearanceM)}m`, // i18n-exempt
  checkElevationUnavailable: 'Unable to load 3D terrain elevation data (check network or DEM cache)', // i18n-exempt
  checkHazardTitle: (wpNum) => `Collision Alert · Stopped at WP #${wpNum}`, // i18n-exempt
  checkHazardSegment: (fromNum, toNum) =>
    fromNum === toNum ? `WP #${fromNum}` : `WP #${fromNum} → #${toNum}`, // i18n-exempt
  checkHazardKindTerrain: '3D Terrain Risk', // i18n-exempt
  checkHazardKindBuilding: '3D Building Risk', // i18n-exempt
  checkMetricFlightAlt: 'Flight Alt (MSL)', // i18n-exempt
  checkMetricObstacleTop: '3D Obstacle Top', // i18n-exempt
  checkMetricClearance: 'Clearance', // i18n-exempt
  checkObstacleDetail: (terrainM, buildingM) =>
    buildingM > 0
      ? `${Math.round(terrainM + buildingM)}m (Gnd ${Math.round(terrainM)}+Bldg ${Math.round(buildingM)})`
      : `${Math.round(terrainM)}m (Terrain)`, // i18n-exempt
  checkClearanceVsMargin: (clearanceM, marginM) =>
    `${clearanceM >= 0 ? '+' : ''}${Math.round(clearanceM)}m / need ${marginM}m`, // i18n-exempt
  checkAutoRaise: (wpNum, newAltM, deltaM) => `Raise WP #${wpNum} to ${newAltM}m (+${deltaM}m)`, // i18n-exempt
  checkContinueScan: 'Continue Check', // i18n-exempt
  checkEditWp: 'Edit Waypoint', // i18n-exempt
  checkPassTitle: '3D Collision Check Passed', // i18n-exempt
  checkPassSummary: (minClearanceM, marginM, hasBuildings) =>
    `Min clearance +${Math.round(minClearanceM)}m (margin ${marginM}m) · ${hasBuildings ? '3D terrain + buildings' : '3D terrain'}`, // i18n-exempt
  checkRecheck: 'Check Again', // i18n-exempt
  checkDismiss: 'Dismiss', // i18n-exempt
  rcButton: 'RC', // i18n-exempt
  rcTitle: 'Handheld RC Sticks (DJI Style)', // i18n-exempt
  rcSubtitle: 'Joysticks are dedicated to flight control; touchscreen handles GCS.', // i18n-exempt
  rcInputOn: 'ON', // i18n-exempt
  rcInputOff: 'OFF', // i18n-exempt
  rcConnected: (name) => `Detected: ${name}`, // i18n-exempt
  rcWaiting: 'Move a stick or press any button to wake controller…', // i18n-exempt
  rcDeviceLabel: 'Device Profile', // i18n-exempt
  rcDeviceCustom: 'Custom / Radio', // i18n-exempt
  rcDeviceXbox: 'Xbox / ROG Ally', // i18n-exempt
  rcDeviceSteamDeck: 'Steam Deck / Controller', // i18n-exempt
  rcStickModeLabel: 'Stick Mode', // i18n-exempt
  rcMode2: 'Mode 2 (US)', // i18n-exempt
  rcMode1: 'Mode 1 (JP)', // i18n-exempt
  rcLeftStick: 'Left Stick', // i18n-exempt
  rcRightStick: 'Right Stick', // i18n-exempt
  rcMode2Left: 'Throttle ↑↓ · Yaw ←→', // i18n-exempt
  rcMode2Right: 'Pitch ↑↓ · Roll ←→', // i18n-exempt
  rcMode1Left: 'Pitch ↑↓ · Yaw ←→', // i18n-exempt
  rcMode1Right: 'Throttle ↑↓ · Roll ←→', // i18n-exempt
  rcTakeControl: 'Take RC Control', // i18n-exempt
  rcReleaseControl: 'Release to Receiver', // i18n-exempt
  rcControllingFps: (fps) => `RC Live (${fps} Hz)`, // i18n-exempt
  rcHintXbox: 'ROG Ally: switch Armoury Crate Control Mode to Gamepad.', // i18n-exempt
  rcHintSteamDeck: 'Steam Deck Desktop: hold ≡ for 2-3s for Gamepad mode; Game Mode: use Gamepad with Mouse Trackpad.', // i18n-exempt
  rcRoll: 'Roll', // i18n-exempt
  rcPitch: 'Pitch', // i18n-exempt
  rcThrottle: 'Thr', // i18n-exempt
  rcYaw: 'Yaw', // i18n-exempt
};

export function useTouchStrings(): TouchMissionStrings {
  const { i18n } = useTranslation();
  const lang = i18n.language || 'en';
  return useMemo(() => {
    const norm = lang.toLowerCase();
    if (norm === 'zh-tw' || norm === 'zh-hk' || norm === 'zh-hant') return ZH_TW;
    if (norm.startsWith('zh')) return ZH_CN;
    return EN;
  }, [lang]);
}
