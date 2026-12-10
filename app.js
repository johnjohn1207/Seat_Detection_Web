import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
// [符合 SPEC.md Section 3] 引入 Firebase Auth（Google 帳號登入 + 白名單權限）
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  collection,
  doc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { ADMIN_EMAILS, RESTAURANT_ID, VENUE_NAME, firebaseConfig } from "./firebase-config.js";
// [新增功能 #4B] 引入四點 Homography 透視校正工具
import { applyHomography, computeHomography } from "./homography.js";

const GRID_STEP = 10;
const CHAIR_W = 52;
const CHAIR_H = 46;
const STAGE_W = 880;
const STAGE_H = 560;
const CAM_W = 640;
const CAM_H = 480;
const RUNNER_API_BASE = "http://127.0.0.1:8001";
// [符合 SPEC.md Section 5.3] 2D 俯視空間相鄰空位歐氏距離門檻（px）
const ADJACENT_RADIUS_PX = 120;
// [新增功能 #5] 心跳逾時門檻（秒）：Python 每 15 秒送一次，超過 35 秒視為斷線
const HEARTBEAT_TIMEOUT_SECONDS = 35;
// [新增功能 #4B] Homography 目標平面圖區域（順時針：左上、右上、右下、左下）
const FLOORPLAN_DST_QUAD = [
  [110, 120],
  [770, 120],
  [770, 450],
  [110, 450],
];

const els = {
  venueName: document.getElementById("venueName"),
  envSelect: document.getElementById("envSelect"),
  connectionDot: document.getElementById("connectionDot"),
  connectionText: document.getElementById("connectionText"),
  availableCount: document.getElementById("availableCount"),
  occupiedCount: document.getElementById("occupiedCount"),
  totalCount: document.getElementById("totalCount"),
  floorplanStage: document.getElementById("floorplanStage"),
  tablesLayer: document.getElementById("tablesLayer"),
  seatsLayer: document.getElementById("seatsLayer"),
  offlineBanner: document.getElementById("offlineBanner"),
  editBanner: document.getElementById("editBanner"),
  inspectorEmpty: document.getElementById("inspectorEmpty"),
  inspectorBody: document.getElementById("inspectorBody"),
  dockSeatName: document.getElementById("dockSeatName"),
  dockSeatId: document.getElementById("dockSeatId"),
  dockStatusBadge: document.getElementById("dockStatusBadge"),
  dockMetaText: document.getElementById("dockMetaText"),
  dockAdminControls: document.getElementById("dockAdminControls"),
  inputSeatLabel: document.getElementById("inputSeatLabel"),
  inputTableId: document.getElementById("inputTableId"),
  inputAngle: document.getElementById("inputAngle"),
  angleDisplay: document.getElementById("angleDisplay"),
  btnApplySeatMeta: document.getElementById("btnApplySeatMeta"),
  tableInspector: document.getElementById("tableInspector"),
  inputCustomTableLabel: document.getElementById("inputCustomTableLabel"),
  inputCustomTableAngle: document.getElementById("inputCustomTableAngle"),
  tableAngleDisplay: document.getElementById("tableAngleDisplay"),
  chkCustomTableOutlet: document.getElementById("chkCustomTableOutlet"),
  btnDeleteSelectedTable: document.getElementById("btnDeleteSelectedTable"),
  btnUserMode: document.getElementById("btnUserMode"),
  btnAdminMode: document.getElementById("btnAdminMode"),
  adminTools: document.getElementById("adminTools"),
  btnToggleEdit: document.getElementById("btnToggleEdit"),
  shapeTools: document.getElementById("shapeTools"),
  btnSaveLayout: document.getElementById("btnSaveLayout"),
  btnOpenHomography: document.getElementById("btnOpenHomography"),
  btnSeedFirestore: document.getElementById("btnSeedFirestore"),
  btnClearFirestore: document.getElementById("btnClearFirestore"),
  btnSimToggle: document.getElementById("btnSimToggle"),
  runnerStatusText: document.getElementById("runnerStatusText"),
  inputVideoFile: document.getElementById("inputVideoFile"),
  chkShowWindow: document.getElementById("chkShowWindow"),
  chkLoopVideo: document.getElementById("chkLoopVideo"),
  btnUploadVideo: document.getElementById("btnUploadVideo"),
  btnStopVideo: document.getElementById("btnStopVideo"),
  liveMonitor: document.getElementById("liveMonitor"),
  monitorTitle: document.getElementById("monitorTitle"),
  livePreviewImg: document.getElementById("livePreviewImg"),
  btnToggleMonitorSize: document.getElementById("btnToggleMonitorSize"),
  btnHideMonitor: document.getElementById("btnHideMonitor"),
  homographyModal: document.getElementById("homographyModal"),
  btnCloseHomography: document.getElementById("btnCloseHomography"),
  calibBgImg: document.getElementById("calibBgImg"),
  calibCanvas: document.getElementById("calibCanvas"),
  calibStatusText: document.getElementById("calibStatusText"),
  btnResetCalibPts: document.getElementById("btnResetCalibPts"),
  btnClearHomography: document.getElementById("btnClearHomography"),
  btnSaveHomography: document.getElementById("btnSaveHomography"),
  authBar: document.getElementById("authBar"),
  btnGoogleLogin: document.getElementById("btnGoogleLogin"),
  authSignedIn: document.getElementById("authSignedIn"),
  authEmailText: document.getElementById("authEmailText"),
  authNoticeText: document.getElementById("authNoticeText"),
  btnLogout: document.getElementById("btnLogout"),
  modeTabs: document.getElementById("modeTabs"),
};

const state = {
  isFirebaseLive: false,
  firestoreError: null,
  db: null,
  auth: null,
  authUser: null,
  unsubscribeSeats: null,
  unsubscribeMeta: null,
  restaurantId: RESTAURANT_ID || "ui_dev",
  mode: "user", // "user" | "admin"
  filter: "all", // "all" | "available" | "pair" | "quad"
  isEditingLayout: false,
  selectedSeatId: null,
  selectedTableId: null,
  seats: {},
  draftLayout: {},
  // [新增功能 #5] 主文件心跳狀態
  meta: {
    camera_status: null,
    last_heartbeat_sec: null,
  },
  // [新增功能 #4A] 獨立不規則桌子清單（round / rect / bar）
  customTables: [],
  draftTables: [],
  // [個人擴充 #9] Python 自動偵測的餐桌錨點（用於 Seatify 桌為錨點環繞排版）
  autoTables: [],
  // [新增功能 #4B] 四點 Homography 矩陣與校正點
  homography: null,
  calibPoints: [],
  monitorHiddenByUser: false,
  activePreviewRunKey: null,
};

/** 依 7 張學餐實景照建立正式範例格局：中央長桌 A1/A2、木紋柱插座桌 B1、自助餐高腳吧台 C1 */
function createCafeteriaTables() {
  return [
    { id: "tbl_a1", shape: "rect", x: 170, y: 174, w: 230, h: 52, angle: 0, label: "中央長桌 A1", has_outlet: false },
    { id: "tbl_a2", shape: "rect", x: 170, y: 344, w: 230, h: 52, angle: 0, label: "中央長桌 A2", has_outlet: false },
    { id: "tbl_b1", shape: "round", x: 560, y: 168, w: 158, h: 158, angle: 0, label: "柱邊桌 B1", has_outlet: true },
    { id: "tbl_c1", shape: "bar", x: 540, y: 392, w: 260, h: 40, angle: 0, label: "高腳吧台 C1", has_outlet: true },
  ];
}

function createDemoSeats() {
  const now = Math.floor(Date.now() / 1000);
  return {
    // 中央白色長桌 A1（上下各 3 席，對應圖 2、圖 6 紅白塑膠椅主實驗區）
    S01: { id: "S01", label: "A1-1", status: "available", manual_override: null, updatedAtSec: now - 320, layout: { x: 185, y: 120, table_id: "A1", angle: 0 } },
    S02: { id: "S02", label: "A1-2", status: "available", manual_override: null, updatedAtSec: now - 190, layout: { x: 258, y: 120, table_id: "A1", angle: 0 } },
    S03: { id: "S03", label: "A1-3", status: "occupied", manual_override: null, updatedAtSec: now - 640, layout: { x: 332, y: 120, table_id: "A1", angle: 0 } },
    S04: { id: "S04", label: "A1-4", status: "available", manual_override: null, updatedAtSec: now - 210, layout: { x: 185, y: 234, table_id: "A1", angle: 180 } },
    S05: { id: "S05", label: "A1-5", status: "occupied", manual_override: null, updatedAtSec: now - 510, layout: { x: 258, y: 234, table_id: "A1", angle: 180 } },
    S06: { id: "S06", label: "A1-6", status: "available", manual_override: null, updatedAtSec: now - 480, layout: { x: 332, y: 234, table_id: "A1", angle: 180 } },

    // 中央白色長桌 A2（上下各 2 席）
    S07: { id: "S07", label: "A2-1", status: "available", manual_override: null, updatedAtSec: now - 230, layout: { x: 210, y: 290, table_id: "A2", angle: 0 } },
    S08: { id: "S08", label: "A2-2", status: "available", manual_override: null, updatedAtSec: now - 230, layout: { x: 306, y: 290, table_id: "A2", angle: 0 } },
    S09: { id: "S09", label: "A2-3", status: "occupied", manual_override: null, updatedAtSec: now - 920, layout: { x: 210, y: 404, table_id: "A2", angle: 180 } },
    S10: { id: "S10", label: "A2-4", status: "available", manual_override: null, updatedAtSec: now - 150, layout: { x: 306, y: 404, table_id: "A2", angle: 180 } },

    // 柱邊環形插座桌 B1（對應圖 1、圖 4 綠/米色軟墊椅，附插座）
    S11: { id: "S11", label: "B1-1", status: "available", manual_override: null, updatedAtSec: now - 75, layout: { x: 614, y: 112, table_id: "B1", angle: 0 } },
    S12: { id: "S12", label: "B1-2", status: "occupied", manual_override: null, updatedAtSec: now - 420, layout: { x: 726, y: 224, table_id: "B1", angle: 90 } },
    S13: { id: "S13", label: "B1-3", status: "available", manual_override: null, updatedAtSec: now - 180, layout: { x: 498, y: 224, table_id: "B1", angle: 270 } },

    // 自助餐旁單排高腳吧台 C1（對應圖 3，附插座）
    S14: { id: "S14", label: "C1-1", status: "available", manual_override: null, updatedAtSec: now - 95, layout: { x: 560, y: 440, table_id: "C1", angle: 180 } },
    S15: { id: "S15", label: "C1-2", status: "occupied", manual_override: null, updatedAtSec: now - 310, layout: { x: 644, y: 440, table_id: "C1", angle: 180 } },
    S16: { id: "S16", label: "C1-3", status: "available", manual_override: null, updatedAtSec: now - 60, layout: { x: 728, y: 440, table_id: "C1", angle: 180 } },
  };
}

function formatShortLabel(seatId, seat) {
  if (seat.label) return seat.label;
  if (seatId.startsWith("live_")) {
    const parts = seatId.split("_");
    return parts[parts.length - 1] || seatId;
  }
  return seatId;
}

/** [新增功能 #4A] 相容舊版 facing 與新版 0~359 度 angle */
function resolveChairAngle(layout) {
  if (typeof layout.angle === "number" && Number.isFinite(layout.angle)) {
    return ((Math.round(layout.angle) % 360) + 360) % 360;
  }
  if (layout.facing === "right") return 90;
  if (layout.facing === "bottom") return 180;
  if (layout.facing === "left") return 270;
  return 0;
}

function getEffectiveLayout(seatId, seat, index) {
  if (state.isEditingLayout && state.draftLayout[seatId]) {
    return state.draftLayout[seatId];
  }
  if (seat.layout && typeof seat.layout.x === "number" && typeof seat.layout.y === "number") {
    return {
      x: seat.layout.x,
      y: seat.layout.y,
      table_id: seat.layout.table_id || "",
      angle: resolveChairAngle(seat.layout),
    };
  }
  // [新增功能 #4B] 若已設定 Homography 矩陣，優先用透視轉換消除斜拍偏差
  if (seat.box && typeof seat.box.x1 === "number" && typeof seat.box.x2 === "number") {
    const cx = (seat.box.x1 + seat.box.x2) / 2;
    const cy = (seat.box.y1 + seat.box.y2) / 2;
    let mappedX;
    let mappedY;
    if (state.homography && Array.isArray(state.homography.matrix)) {
      const pt = applyHomography(state.homography.matrix, cx, cy);
      if (pt) {
        mappedX = pt.x - CHAIR_W / 2;
        mappedY = pt.y - CHAIR_H / 2;
      }
    }
    if (mappedX === undefined || mappedY === undefined) {
      mappedX = 110 + (cx / CAM_W) * (STAGE_W - 220) - CHAIR_W / 2;
      mappedY = 120 + (cy / CAM_H) * (STAGE_H - 250) - CHAIR_H / 2;
    }
    return {
      x: Math.max(36, Math.min(STAGE_W - CHAIR_W - 36, Math.round(mappedX / GRID_STEP) * GRID_STEP)),
      y: Math.max(100, Math.min(STAGE_H - CHAIR_H - 64, Math.round(mappedY / GRID_STEP) * GRID_STEP)),
      table_id: "",
      angle: 0,
    };
  }
  const col = index % 6;
  const row = Math.floor(index / 6);
  return {
    x: 120 + col * 110,
    y: 120 + row * 110,
    table_id: `10${Math.floor(index / 4) + 1}`,
    angle: row % 2 === 0 ? 0 : 180,
  };
}

function normalizeStatus(raw) {
  if (raw === true || raw === "occupied") return "occupied";
  if (raw === false || raw === "available") return "available";
  return "checking";
}

function getEffectiveStatus(seat) {
  if (seat.manual_override === "available" || seat.manual_override === "occupied") {
    return seat.manual_override;
  }
  return normalizeStatus(seat.status);
}

function statusLabel(status) {
  if (status === "available") return "空位";
  if (status === "occupied") return "有人";
  return "確認中";
}

function formatDuration(updatedAtSec) {
  if (!updatedAtSec) return "剛剛更新";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(updatedAtSec));
  const mins = Math.floor(diff / 60);
  const secs = diff % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs} 小時 ${mins % 60} 分`;
  }
  return `${mins} 分 ${String(secs).padStart(2, "0")} 秒`;
}

/** [符合 SPEC.md Section 5.3] 以 2D 俯視歐氏距離（<= 120px）做連通分群，篩選 2 人 / 4 人相鄰空位 */
function computeMatchingSeatIds(seatEntries) {
  if (state.filter === "all") {
    return new Set(seatEntries.map(([id]) => id));
  }
  const availableNodes = [];
  seatEntries.forEach(([id, seat], idx) => {
    if (getEffectiveStatus(seat) !== "available") return;
    const layout = getEffectiveLayout(id, seat, idx);
    availableNodes.push({
      id,
      cx: layout.x + CHAIR_W / 2,
      cy: layout.y + CHAIR_H / 2,
    });
  });

  if (state.filter === "available") {
    return new Set(availableNodes.map((n) => n.id));
  }

  // 篩選「有插座空位」：判斷空椅中心是否在任一張附插座桌子外擴 56px 範圍內
  if (state.filter === "outlet") {
    const activeTables = state.isEditingLayout ? state.draftTables : state.customTables;
    const outletTables = (activeTables || []).filter((t) => Boolean(t.has_outlet));
    const matchedOutlet = new Set();
    availableNodes.forEach((n) => {
      const nearOutlet = outletTables.some((t) => {
        const pad = 56;
        return (
          n.cx >= t.x - pad &&
          n.cx <= t.x + t.w + pad &&
          n.cy >= t.y - pad &&
          n.cy <= t.y + t.h + pad
        );
      });
      if (nearOutlet) matchedOutlet.add(n.id);
    });
    return matchedOutlet;
  }

  const minRequired = state.filter === "quad" ? 4 : 2;
  const visited = new Set();
  const matched = new Set();

  for (let i = 0; i < availableNodes.length; i += 1) {
    if (visited.has(i)) continue;
    const queue = [i];
    visited.add(i);
    const cluster = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      cluster.push(availableNodes[cur].id);
      for (let j = 0; j < availableNodes.length; j += 1) {
        if (visited.has(j)) continue;
        const dist = Math.hypot(
          availableNodes[cur].cx - availableNodes[j].cx,
          availableNodes[cur].cy - availableNodes[j].cy
        );
        if (dist <= ADJACENT_RADIUS_PX) {
          visited.add(j);
          queue.push(j);
        }
      }
    }
    if (cluster.length >= minRequired) {
      cluster.forEach((id) => matched.add(id));
    }
  }
  return matched;
}

/** [新增功能 #4A] 渲染桌子層：支援獨立自訂圓桌 / 長桌 / 吧台，無自訂桌時自動依桌號推算木桌 */
function renderWoodTables(seatEntries) {
  els.tablesLayer.innerHTML = "";
  const activeTables = state.isEditingLayout ? state.draftTables : state.customTables;

  if (activeTables && activeTables.length > 0) {
    activeTables.forEach((tbl) => {
      const el = document.createElement("div");
      el.className = `wood-table shape-${tbl.shape || "rect"}`;
      if (state.isEditingLayout) {
        el.classList.add("editable");
        if (state.selectedTableId === tbl.id) el.classList.add("selected");
      }
      el.style.left = `${tbl.x}px`;
      el.style.top = `${tbl.y}px`;
      el.style.width = `${tbl.w}px`;
      el.style.height = `${tbl.h}px`;
      el.style.transform = `rotate(${tbl.angle || 0}deg)`;

      const num = document.createElement("span");
      num.className = "wood-table-num";
      num.style.transform = `rotate(${-(tbl.angle || 0)}deg)`;
      num.textContent = tbl.label || tbl.id;
      el.appendChild(num);

      if (tbl.has_outlet) {
        const outletTag = document.createElement("span");
        outletTag.className = "outlet-tag";
        outletTag.style.transform = `rotate(${-(tbl.angle || 0)}deg)`;
        outletTag.textContent = "插座";
        el.appendChild(outletTag);
      }

      if (state.isEditingLayout) {
        attachTableDragHandler(el, tbl);
      }
      els.tablesLayer.appendChild(el);
    });
    return;
  }

  // 相容模式：尚未建立獨立桌子時，依同桌椅子自動推算中間木桌
  const groups = new Map();
  seatEntries.forEach(([seatId, seat], index) => {
    const layout = getEffectiveLayout(seatId, seat, index);
    if (!layout.table_id) return;
    if (!groups.has(layout.table_id)) groups.set(layout.table_id, []);
    groups.get(layout.table_id).push(layout);
  });

  for (const [tableId, layouts] of groups.entries()) {
    const xs = layouts.map((l) => l.x);
    const ys = layouts.map((l) => l.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    const verticalGap = maxY - (minY + CHAIR_H);
    const horizontalGap = maxX - (minX + CHAIR_W);

    let tx;
    let ty;
    let tw;
    let th;
    if (verticalGap >= 24) {
      tx = minX - 10;
      tw = maxX + CHAIR_W - minX + 20;
      ty = minY + CHAIR_H + 5;
      th = Math.max(36, verticalGap - 10);
    } else if (horizontalGap >= 24) {
      tx = minX + CHAIR_W + 5;
      tw = Math.max(40, horizontalGap - 10);
      ty = minY - 10;
      th = maxY + CHAIR_H - minY + 20;
    } else {
      tx = minX - 8;
      tw = maxX + CHAIR_W - minX + 16;
      ty = maxY + CHAIR_H + 6;
      th = 40;
    }

    const tableEl = document.createElement("div");
    tableEl.className = "wood-table";
    tableEl.style.left = `${tx}px`;
    tableEl.style.top = `${ty}px`;
    tableEl.style.width = `${tw}px`;
    tableEl.style.height = `${th}px`;

    const num = document.createElement("span");
    num.className = "wood-table-num";
    num.textContent = tableId;
    tableEl.appendChild(num);

    els.tablesLayer.appendChild(tableEl);
  }
}

function attachTableDragHandler(el, tbl) {
  el.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    state.selectedTableId = tbl.id;
    state.selectedSeatId = null;
    renderTableInspector();

    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = tbl.x;
    const origY = tbl.y;

    const onMove = (moveEvent) => {
      const rawX = origX + (moveEvent.clientX - startX);
      const rawY = origY + (moveEvent.clientY - startY);
      tbl.x = Math.max(36, Math.min(STAGE_W - tbl.w - 36, Math.round(rawX / GRID_STEP) * GRID_STEP));
      tbl.y = Math.max(96, Math.min(STAGE_H - tbl.h - 56, Math.round(rawY / GRID_STEP) * GRID_STEP));
      el.style.left = `${tbl.x}px`;
      el.style.top = `${tbl.y}px`;
    };

    const onUp = () => {
      el.classList.remove("dragging");
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      renderFloorplan();
    };

    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  });
}

/** [新增功能 #5] 依據主文件 camera_status 與 last_heartbeat 判斷即時在線或離線逾時 */
function renderConnectionStatus() {
  els.venueName.textContent = VENUE_NAME.replace("（UI 隔離開發）", "");

  if (!state.isFirebaseLive) {
    els.connectionDot.className = "conn-dot demo";
    els.connectionText.textContent = "離線模擬模式（未填入 Firebase 設定）";
    els.offlineBanner.style.display = "none";
    els.floorplanStage.classList.remove("offline-dim");
    return;
  }

  if (state.firestoreError) {
    els.connectionDot.className = "conn-dot offline";
    els.connectionText.textContent = `連線錯誤：${state.firestoreError}`;
    els.offlineBanner.style.display = "block";
    els.floorplanStage.classList.add("offline-dim");
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const hbSec = state.meta.last_heartbeat_sec;
  const hasHeartbeat = typeof hbSec === "number" && hbSec > 0;
  const hbAge = hasHeartbeat ? nowSec - hbSec : 0;
  const isStale = hasHeartbeat && hbAge > HEARTBEAT_TIMEOUT_SECONDS;
  const isExplicitOffline = state.meta.camera_status === "offline";
  const homoTag = state.homography ? "｜已套用透視校正" : "";

  if (isExplicitOffline || isStale) {
    els.connectionDot.className = "conn-dot offline";
    els.connectionText.textContent = isStale
      ? `偵測端逾時離線（${hbAge} 秒未回報）`
      : `偵測端已停止（restaurants/${state.restaurantId}）`;
    els.offlineBanner.style.display = "block";
    els.floorplanStage.classList.add("offline-dim");
    return;
  }

  els.offlineBanner.style.display = "none";
  els.floorplanStage.classList.remove("offline-dim");
  els.connectionDot.className = "conn-dot online";
  els.connectionText.textContent = hasHeartbeat
    ? `心跳正常｜restaurants/${state.restaurantId}${homoTag}`
    : `Firestore 即時同步｜restaurants/${state.restaurantId}${homoTag}`;
}

function getChairSizeForCount(count) {
  if (count >= 29) return { w: 32, h: 28, cls: "micro" };
  if (count >= 17) return { w: 40, h: 36, cls: "compact" };
  return { w: CHAIR_W, h: CHAIR_H, cls: "" };
}

/** 輕量防重疊排斥演算法：針對自動映射的 live_ 座位輕微推開重疊方塊，保留相對方位且確保互不遮擋 */
function resolveLiveOverlaps(items, w, h, gap = 4) {
  const minDx = w + gap;
  const minDy = h + gap;
  for (let iter = 0; iter < 16; iter += 1) {
    let moved = false;
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        if (!a.autoPlaced && !b.autoPlaced) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = minDx - Math.abs(dx);
        const overlapY = minDy - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapX < overlapY) {
            const push = (dx >= 0 ? 1 : -1) * (overlapX / 2 + 0.5);
            if (a.autoPlaced) a.x -= push;
            if (b.autoPlaced) b.x += push;
          } else {
            const push = (dy >= 0 ? 1 : -1) * (overlapY / 2 + 0.5);
            if (a.autoPlaced) a.y -= push;
            if (b.autoPlaced) b.y += push;
          }
          a.x = Math.max(34, Math.min(STAGE_W - w - 34, a.x));
          a.y = Math.max(98, Math.min(STAGE_H - h - 56, a.y));
          b.x = Math.max(34, Math.min(STAGE_W - w - 34, b.x));
          b.y = Math.max(98, Math.min(STAGE_H - h - 56, b.y));
        }
      }
    }
    if (!moved) break;
  }
}

/** [個人擴充 #9] Seatify 桌為錨點自動環繞排版：依歐氏距離將椅子歸屬最近桌子，並整齊排於桌上下兩側 */
function buildTableAnchoredPlan(seatEntries, chairDim) {
  const mapPoint = (cx, cy) => {
    if (state.homography && Array.isArray(state.homography.matrix)) {
      const pt = applyHomography(state.homography.matrix, cx, cy);
      if (pt) return { x: pt.x, y: pt.y };
    }
    return {
      x: 150 + (cx / CAM_W) * (STAGE_W - 300),
      y: 145 + (cy / CAM_H) * (STAGE_H - 270),
    };
  };

  const tables = state.autoTables.map((t, idx) => {
    const cx = (t.box.x1 + t.box.x2) / 2;
    const cy = (t.box.y1 + t.box.y2) / 2;
    const p = mapPoint(cx, cy);
    return {
      id: t.id || `T${idx + 1}`,
      label: t.id || `T${idx + 1}`,
      shape: "rect",
      camCx: cx,
      camCy: cy,
      cx: p.x,
      cy: p.y,
      w: 140,
      h: 44,
      angle: 0,
      seats: [],
    };
  });

  const unassigned = [];
  seatEntries.forEach(([seatId, seat], index) => {
    const hasManualLayout =
      seat.layout && typeof seat.layout.x === "number" && typeof seat.layout.y === "number";
    if (hasManualLayout || !seat.box) {
      const l = getEffectiveLayout(seatId, seat, index);
      unassigned.push({ seatId, seat, layout: l, x: l.x, y: l.y, angle: resolveChairAngle(l), autoPlaced: false });
      return;
    }
    const scx = (seat.box.x1 + seat.box.x2) / 2;
    const scy = (seat.box.y1 + seat.box.y2) / 2;
    let bestT = tables[0];
    let bestDist = Infinity;
    tables.forEach((tbl) => {
      const d = Math.hypot(scx - tbl.camCx, scy - tbl.camCy);
      if (d < bestDist) {
        bestDist = d;
        bestT = tbl;
      }
    });
    bestT.seats.push({ seatId, seat, scx, scy });
  });

  // 依每張椅子相對於桌子的真實前後側（scy vs camCy）分排並決定木桌寬度
  const gapX = 6;
  tables.forEach((tbl) => {
    tbl.topSeats = tbl.seats.filter((s) => s.scy < tbl.camCy).sort((a, b) => a.scx - b.scx);
    tbl.botSeats = tbl.seats.filter((s) => s.scy >= tbl.camCy).sort((a, b) => a.scx - b.scx);
    const cols = Math.max(2, tbl.topSeats.length, tbl.botSeats.length);
    tbl.w = Math.min(280, Math.max(110, cols * (chairDim.w + gapX) + 12));
    tbl.h = 42;
    tbl.x = Math.max(150, Math.min(STAGE_W - tbl.w - 40, tbl.cx - tbl.w / 2));
    tbl.y = Math.max(105 + chairDim.h, Math.min(STAGE_H - tbl.h - chairDim.h - 68, tbl.cy - tbl.h / 2));
  });

  // 拉開桌子間距，為上下排椅子保留乾淨走道空間
  const padX = 24;
  const padY = chairDim.h * 2 + 26;
  for (let iter = 0; iter < 24; iter += 1) {
    let moved = false;
    for (let i = 0; i < tables.length; i += 1) {
      for (let j = i + 1; j < tables.length; j += 1) {
        const a = tables[i];
        const b = tables[j];
        const acx = a.x + a.w / 2;
        const acy = a.y + a.h / 2;
        const bcx = b.x + b.w / 2;
        const bcy = b.y + b.h / 2;
        const ox = (a.w + b.w) / 2 + padX - Math.abs(bcx - acx);
        const oy = (a.h + b.h) / 2 + padY - Math.abs(bcy - acy);
        if (ox > 0 && oy > 0) {
          moved = true;
          if (ox < oy) {
            const push = (bcx >= acx ? 1 : -1) * (ox / 2 + 0.5);
            a.x -= push;
            b.x += push;
          } else {
            const push = (bcy >= acy ? 1 : -1) * (oy / 2 + 0.5);
            a.y -= push;
            b.y += push;
          }
          a.x = Math.max(145, Math.min(STAGE_W - a.w - 36, a.x));
          a.y = Math.max(105 + chairDim.h, Math.min(STAGE_H - a.h - chairDim.h - 64, a.y));
          b.x = Math.max(145, Math.min(STAGE_W - b.w - 36, b.x));
          b.y = Math.max(105 + chairDim.h, Math.min(STAGE_H - b.h - chairDim.h - 64, b.y));
        }
      }
    }
    if (!moved) break;
  }

  // 將每桌的椅子依真實前後側整齊排列於桌子上側（0°）與下側（180°）
  const positioned = [...unassigned];
  tables.forEach((tbl) => {
    const topSeats = tbl.topSeats || [];
    const botSeats = tbl.botSeats || [];

    const placeRow = (rowSeats, y, angle) => {
      if (!rowSeats.length) return;
      const totalW = rowSeats.length * chairDim.w + (rowSeats.length - 1) * gapX;
      const startX = tbl.x + (tbl.w - totalW) / 2;
      rowSeats.forEach((item, idx) => {
        const x = startX + idx * (chairDim.w + gapX);
        positioned.push({
          seatId: item.seatId,
          seat: item.seat,
          layout: { x, y, table_id: tbl.id, angle },
          x,
          y,
          angle,
          autoPlaced: false,
        });
      });
    };

    placeRow(topSeats, tbl.y - chairDim.h - 5, 0);
    placeRow(botSeats, tbl.y + tbl.h + 5, 180);
  });

  return { tables, positioned };
}

function renderFloorplan() {
  const seatEntries = Object.entries(state.seats).sort(([a], [b]) => a.localeCompare(b));
  const matchedIds = computeMatchingSeatIds(seatEntries);
  const chairDim = getChairSizeForCount(seatEntries.length);

  let available = 0;
  let occupied = 0;
  seatEntries.forEach(([, seat]) => {
    const s = getEffectiveStatus(seat);
    if (s === "available") available += 1;
    else if (s === "occupied") occupied += 1;
  });

  els.availableCount.textContent = String(available);
  els.occupiedCount.textContent = String(occupied);
  els.totalCount.textContent = String(seatEntries.length);

  let positioned;
  const useTableAnchored =
    !state.isEditingLayout &&
    state.customTables.length === 0 &&
    state.autoTables.length > 0 &&
    seatEntries.length > 0;

  if (useTableAnchored) {
    // [個人擴充 #9] Seatify 桌為錨點自動環繞排版（徹底消除散亂重疊）
    const plan = buildTableAnchoredPlan(seatEntries, chairDim);
    els.tablesLayer.innerHTML = "";
    plan.tables.forEach((tbl) => {
      const el = document.createElement("div");
      el.className = "wood-table shape-rect";
      el.style.left = `${Math.round(tbl.x)}px`;
      el.style.top = `${Math.round(tbl.y)}px`;
      el.style.width = `${Math.round(tbl.w)}px`;
      el.style.height = `${Math.round(tbl.h)}px`;
      const num = document.createElement("span");
      num.className = "wood-table-num";
      num.textContent = tbl.label;
      el.appendChild(num);
      els.tablesLayer.appendChild(el);
    });
    positioned = plan.positioned;
  } else {
    renderWoodTables(seatEntries);

    // 先計算所有座位座標，再對自動映射的 live_ 座位執行防重疊推開
    positioned = seatEntries.map(([seatId, seat], index) => {
      const layout = getEffectiveLayout(seatId, seat, index);
      const autoPlaced =
        !state.isEditingLayout &&
        !(seat.layout && typeof seat.layout.x === "number" && typeof seat.layout.y === "number");
      return {
        seatId,
        seat,
        layout,
        x: layout.x,
        y: layout.y,
        angle: resolveChairAngle(layout),
        autoPlaced,
      };
    });

    if (positioned.some((p) => p.autoPlaced)) {
      resolveLiveOverlaps(positioned, chairDim.w, chairDim.h, 4);
    }
  }

  els.seatsLayer.innerHTML = "";
  positioned.forEach(({ seatId, seat, layout, x, y, angle }) => {
    const effectiveStatus = getEffectiveStatus(seat);
    const isLocked = seat.manual_override === "available" || seat.manual_override === "occupied";
    const resolvedAngle = typeof angle === "number" ? angle : resolveChairAngle(layout);

    const node = document.createElement("div");
    node.className = `chair-node status-${effectiveStatus}${chairDim.cls ? ` ${chairDim.cls}` : ""}`;
    if (!matchedIds.has(seatId)) node.classList.add("dimmed");
    if (state.selectedSeatId === seatId) node.classList.add("selected");
    node.style.left = `${Math.round(x)}px`;
    node.style.top = `${Math.round(y)}px`;
    // [新增功能 #4A] 支援 360 度任意角度旋轉
    node.style.transform = `rotate(${resolvedAngle}deg)`;
    node.dataset.seatId = seatId;

    const backEl = document.createElement("div");
    backEl.className = "chair-back";
    node.appendChild(backEl);

    const inner = document.createElement("div");
    inner.className = "chair-inner";
    // 反向旋轉文字，確保任何角度下座號皆水平好讀
    inner.style.transform = `rotate(${-resolvedAngle}deg)`;

    const labelEl = document.createElement("span");
    labelEl.className = "chair-label";
    labelEl.textContent = formatShortLabel(seatId, seat);
    inner.appendChild(labelEl);

    if (effectiveStatus === "occupied") {
      const dot = document.createElement("span");
      dot.className = "person-dot";
      inner.appendChild(dot);
    }
    node.appendChild(inner);

    if (isLocked) {
      const flag = document.createElement("span");
      flag.className = "manual-flag";
      flag.title = "管理員手動鎖定";
      flag.style.transform = `rotate(${-resolvedAngle}deg)`;
      flag.textContent = "手";
      node.appendChild(flag);
    }

    if (state.isEditingLayout) {
      attachDragHandler(node, seatId, { ...layout, angle: resolvedAngle });
    } else {
      node.addEventListener("click", () => {
        state.selectedSeatId = seatId;
        state.selectedTableId = null;
        renderFloorplan();
      });
    }

    els.seatsLayer.appendChild(node);
  });

  renderInspector();
  renderTableInspector();
}

function attachDragHandler(node, seatId, initialLayout) {
  node.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    node.classList.add("dragging");

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = initialLayout.x;
    const origY = initialLayout.y;

    const onMove = (moveEvent) => {
      const rawX = origX + (moveEvent.clientX - startX);
      const rawY = origY + (moveEvent.clientY - startY);
      const snappedX = Math.max(36, Math.min(STAGE_W - CHAIR_W - 36, Math.round(rawX / GRID_STEP) * GRID_STEP));
      const snappedY = Math.max(100, Math.min(STAGE_H - CHAIR_H - 64, Math.round(rawY / GRID_STEP) * GRID_STEP));
      state.draftLayout[seatId] = { ...initialLayout, x: snappedX, y: snappedY };
      node.style.left = `${snappedX}px`;
      node.style.top = `${snappedY}px`;
    };

    const onUp = () => {
      node.classList.remove("dragging");
      node.removeEventListener("pointermove", onMove);
      node.removeEventListener("pointerup", onUp);
      renderFloorplan();
    };

    node.addEventListener("pointermove", onMove);
    node.addEventListener("pointerup", onUp);
  });
}

function renderInspector() {
  const seatId = state.selectedSeatId;
  const seat = seatId ? state.seats[seatId] : null;

  if (!seat) {
    els.inspectorEmpty.style.display = state.selectedTableId ? "none" : "block";
    els.inspectorBody.style.display = "none";
    return;
  }

  els.inspectorEmpty.style.display = "none";
  els.inspectorBody.style.display = "block";

  const effectiveStatus = getEffectiveStatus(seat);
  const isLocked = seat.manual_override === "available" || seat.manual_override === "occupied";
  const sourceText = isLocked ? "管理員手動鎖定" : "AI 即時偵測";
  const actionWord = effectiveStatus === "available" ? "已空出" : effectiveStatus === "occupied" ? "已入座" : "確認中";

  els.dockSeatName.textContent = formatShortLabel(seatId, seat);
  els.dockSeatId.textContent = `ID: ${seatId}`;
  els.dockStatusBadge.textContent = statusLabel(effectiveStatus);
  els.dockStatusBadge.className = `status-tag ${effectiveStatus}`;
  els.dockMetaText.textContent = `${sourceText}｜${actionWord} ${formatDuration(seat.updatedAtSec)}`;

  const showAdmin = state.mode === "admin";
  els.dockAdminControls.classList.toggle("visible", showAdmin);

  if (showAdmin) {
    const currentOverride = seat.manual_override || "auto";
    document.querySelectorAll("[data-override]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.override === currentOverride);
    });
    if (document.activeElement !== els.inputSeatLabel) {
      els.inputSeatLabel.value = seat.label || formatShortLabel(seatId, seat);
    }
    if (document.activeElement !== els.inputTableId) {
      els.inputTableId.value = seat.layout?.table_id || "";
    }
    if (document.activeElement !== els.inputAngle) {
      const deg = resolveChairAngle(seat.layout || {});
      els.inputAngle.value = String(deg);
      els.angleDisplay.textContent = `${deg}°`;
    }
  }
}

function renderTableInspector() {
  if (!state.isEditingLayout || !state.selectedTableId) {
    els.tableInspector.style.display = "none";
    return;
  }
  const tbl = state.draftTables.find((t) => t.id === state.selectedTableId);
  if (!tbl) {
    els.tableInspector.style.display = "none";
    return;
  }
  els.tableInspector.style.display = "block";
  if (document.activeElement !== els.inputCustomTableLabel) {
    els.inputCustomTableLabel.value = tbl.label || tbl.id;
  }
  if (document.activeElement !== els.inputCustomTableAngle) {
    els.inputCustomTableAngle.value = String(tbl.angle || 0);
    els.tableAngleDisplay.textContent = `${tbl.angle || 0}°`;
  }
  if (els.chkCustomTableOutlet) {
    els.chkCustomTableOutlet.checked = Boolean(tbl.has_outlet);
  }
}

async function writeSeatUpdate(seatId, partial) {
  if (state.isFirebaseLive && state.db) {
    const seatDoc = doc(state.db, "restaurants", state.restaurantId, "seats", seatId);
    await setDoc(seatDoc, partial, { merge: true });
    return;
  }
  state.seats[seatId] = { ...state.seats[seatId], ...partial, updatedAtSec: Math.floor(Date.now() / 1000) };
  renderFloorplan();
}

async function saveDraftLayout() {
  if (state.isFirebaseLive && state.db) {
    const batch = writeBatch(state.db);
    // [符合 SPEC.md Section 6.2] 跳過暫時性 live_ 座位，僅持久化場地級桌子底圖與固定座位排版
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      if (seatId.startsWith("live_")) continue;
      const seatDoc = doc(state.db, "restaurants", state.restaurantId, "seats", seatId);
      batch.set(seatDoc, { layout }, { merge: true });
    }
    const restDoc = doc(state.db, "restaurants", state.restaurantId);
    batch.set(restDoc, { tables: state.draftTables }, { merge: true });
    await batch.commit();
  } else {
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      if (!seatId.startsWith("live_") && state.seats[seatId]) {
        state.seats[seatId].layout = layout;
      }
    }
    state.customTables = JSON.parse(JSON.stringify(state.draftTables));
  }
  state.isEditingLayout = false;
  state.selectedTableId = null;
  state.draftLayout = {};
  state.draftTables = [];
  syncAdminUi();
  renderFloorplan();
}

function canAccessAdmin() {
  if (!state.isFirebaseLive) return true;
  if (!state.authUser) return false;
  if (!Array.isArray(ADMIN_EMAILS) || ADMIN_EMAILS.length === 0) return true;
  const email = (state.authUser.email || "").toLowerCase();
  return ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(email);
}

function syncAdminUi() {
  const authed = canAccessAdmin();
  if (!authed && state.mode === "admin") {
    state.mode = "user";
    state.isEditingLayout = false;
    state.selectedTableId = null;
    state.draftLayout = {};
    state.draftTables = [];
  }

  // [符合 SPEC.md Section 3] 未登入或非團隊白名單隱藏環境切換與管理員分頁
  els.envSelect.style.display = authed ? "inline-block" : "none";
  els.modeTabs.style.display = authed ? "grid" : "none";
  if (state.isFirebaseLive) {
    els.authBar.style.display = "block";
    els.btnGoogleLogin.style.display = state.authUser ? "none" : "block";
    els.authSignedIn.style.display = state.authUser ? "flex" : "none";
    els.authEmailText.textContent = state.authUser?.email || "";
    if (state.authUser && !authed) {
      els.authNoticeText.textContent = "此 Google 帳號不在團隊白名單內，僅限檢視。";
      els.authNoticeText.style.display = "block";
    } else if (!state.authUser) {
      els.authNoticeText.style.display = "none";
    }
  } else {
    els.authBar.style.display = "none";
  }

  const isAdmin = authed && state.mode === "admin";
  els.btnUserMode.classList.toggle("active", !isAdmin);
  els.btnAdminMode.classList.toggle("active", isAdmin);
  els.adminTools.style.display = isAdmin ? "flex" : "none";
  els.floorplanStage.classList.toggle("editing", state.isEditingLayout);
  els.editBanner.classList.toggle("visible", state.isEditingLayout);
  els.btnToggleEdit.textContent = state.isEditingLayout ? "取消編輯排版" : "編輯平面圖排版";
  els.shapeTools.style.display = state.isEditingLayout ? "grid" : "none";
  els.btnSaveLayout.style.display = state.isEditingLayout ? "block" : "none";
  els.btnSeedFirestore.style.display =
    state.isFirebaseLive && isAdmin && state.restaurantId !== "test" ? "block" : "none";
  els.btnClearFirestore.style.display =
    state.isFirebaseLive && isAdmin && state.restaurantId !== "test" ? "block" : "none";
  els.btnSimToggle.style.display = !state.isFirebaseLive && isAdmin ? "block" : "none";
}

function subscribeFirestore(restaurantId) {
  if (state.unsubscribeSeats) {
    state.unsubscribeSeats();
    state.unsubscribeSeats = null;
  }
  if (state.unsubscribeMeta) {
    state.unsubscribeMeta();
    state.unsubscribeMeta = null;
  }

  state.restaurantId = restaurantId;
  state.selectedSeatId = null;
  state.selectedTableId = null;
  state.isEditingLayout = false;
  state.draftLayout = {};
  state.draftTables = [];
  state.meta = { camera_status: null, last_heartbeat_sec: null };
  state.customTables = [];
  state.autoTables = [];
  state.homography = null;
  syncAdminUi();

  if (!state.isFirebaseLive || !state.db) {
    renderConnectionStatus();
    renderFloorplan();
    return;
  }

  // [新增功能 #5 + #4A + #4B] 監聽主文件：心跳、自訂不規則桌子與 Homography 校正矩陣
  const restDoc = doc(state.db, "restaurants", restaurantId);
  state.unsubscribeMeta = onSnapshot(
    restDoc,
    (docSnap) => {
      const data = docSnap.exists() ? docSnap.data() || {} : {};
      state.meta = {
        camera_status: data.camera_status || null,
        last_heartbeat_sec:
          data.last_heartbeat && typeof data.last_heartbeat.seconds === "number"
            ? data.last_heartbeat.seconds
            : null,
      };
      state.customTables = Array.isArray(data.tables) ? data.tables : [];
      state.autoTables = Array.isArray(data.auto_tables) ? data.auto_tables : [];
      state.homography = data.homography || null;
      renderConnectionStatus();
      renderFloorplan();
    },
    () => {}
  );

  const seatsCol = collection(state.db, "restaurants", restaurantId, "seats");
  state.unsubscribeSeats = onSnapshot(
    seatsCol,
    (snapshot) => {
      state.firestoreError = null;
      const nextSeats = {};
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() || {};
        const updatedAtSec =
          data.updatedAt && typeof data.updatedAt.seconds === "number"
            ? data.updatedAt.seconds
            : null;
        nextSeats[docSnap.id] = { id: docSnap.id, ...data, updatedAtSec };
      });
      state.seats = nextSeats;
      renderConnectionStatus();
      renderFloorplan();
    },
    (err) => {
      state.firestoreError = err.message || "權限或網路異常";
      renderConnectionStatus();
    }
  );
}

/* ========== [新增功能 #4B] Homography 四點校正互動 ========== */
function drawCalibCanvas() {
  const ctx = els.calibCanvas.getContext("2d");
  ctx.clearRect(0, 0, CAM_W, CAM_H);

  // 淡色輔助格線
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  for (let x = 80; x < CAM_W; x += 80) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, CAM_H);
    ctx.stroke();
  }
  for (let y = 80; y < CAM_H; y += 80) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(CAM_W, y);
    ctx.stroke();
  }

  const pts = state.calibPoints;
  if (pts.length >= 2) {
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    if (pts.length === 4) ctx.closePath();
    ctx.stroke();
  }

  const labels = ["1 左上", "2 右上", "3 右下", "4 左下"];
  pts.forEach(([x, y], idx) => {
    ctx.fillStyle = "#10b981";
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 12px Inter, Noto Sans TC, sans-serif";
    ctx.fillText(labels[idx], x + 10, y - 6);
  });

  els.calibStatusText.textContent = `已點選 ${pts.length} / 4 個角點`;
  els.btnSaveHomography.disabled = pts.length !== 4;
}

function openHomographyModal() {
  state.calibPoints =
    state.homography && Array.isArray(state.homography.src)
      ? state.homography.src.map((p) => [p[0], p[1]])
      : [];
  els.calibBgImg.src = `${RUNNER_API_BASE}/api/preview.mjpg?calib=${Date.now()}`;
  els.homographyModal.style.display = "flex";
  drawCalibCanvas();
}

function closeHomographyModal() {
  els.homographyModal.style.display = "none";
  els.calibBgImg.removeAttribute("src");
}

function bindEvents() {
  els.envSelect.value = state.restaurantId;
  els.envSelect.addEventListener("change", () => {
    subscribeFirestore(els.envSelect.value);
  });

  els.btnUserMode.addEventListener("click", () => {
    state.mode = "user";
    state.isEditingLayout = false;
    state.selectedTableId = null;
    state.draftLayout = {};
    state.draftTables = [];
    syncAdminUi();
    renderFloorplan();
  });

  els.btnAdminMode.addEventListener("click", () => {
    if (!canAccessAdmin()) return;
    state.mode = "admin";
    syncAdminUi();
    renderFloorplan();
    pollRunnerStatus();
  });

  // [符合 SPEC.md Section 3] Firebase Auth Google 帳號登入 / 登出事件
  els.btnGoogleLogin.addEventListener("click", async () => {
    if (!state.auth) return;
    els.btnGoogleLogin.disabled = true;
    els.authNoticeText.style.display = "none";
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(state.auth, provider);
      if (canAccessAdmin()) {
        state.mode = "admin";
        pollRunnerStatus();
      }
      syncAdminUi();
      renderFloorplan();
    } catch (err) {
      els.authNoticeText.textContent = `Google 登入失敗：${err.code || err.message}`;
      els.authNoticeText.style.display = "block";
    } finally {
      els.btnGoogleLogin.disabled = false;
    }
  });

  els.btnLogout.addEventListener("click", async () => {
    if (!state.auth) return;
    await signOut(state.auth);
    state.mode = "user";
    syncAdminUi();
    renderFloorplan();
  });

  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderFloorplan();
    });
  });

  document.querySelectorAll("[data-override]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.selectedSeatId) return;
      const val = btn.dataset.override === "auto" ? null : btn.dataset.override;
      await writeSeatUpdate(state.selectedSeatId, { manual_override: val });
    });
  });

  els.inputAngle.addEventListener("input", () => {
    els.angleDisplay.textContent = `${els.inputAngle.value}°`;
  });

  document.querySelectorAll("[data-angle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      els.inputAngle.value = btn.dataset.angle;
      els.angleDisplay.textContent = `${btn.dataset.angle}°`;
    });
  });

  els.btnApplySeatMeta.addEventListener("click", async () => {
    if (!state.selectedSeatId) return;
    const seat = state.seats[state.selectedSeatId];
    const nextLabel = els.inputSeatLabel.value.trim() || state.selectedSeatId;
    const nextTableId = els.inputTableId.value.trim();
    const nextAngle = Number(els.inputAngle.value) || 0;
    const currentLayout = seat.layout || getEffectiveLayout(state.selectedSeatId, seat, 0);
    await writeSeatUpdate(state.selectedSeatId, {
      label: nextLabel,
      layout: { ...currentLayout, table_id: nextTableId, angle: nextAngle },
    });
  });

  // [新增功能 #4A] 新增不規則桌子（圓桌 / 長桌 / 吧台）
  document.querySelectorAll("[data-add-table]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.isEditingLayout) return;
      const shape = btn.dataset.addTable;
      const idx = state.draftTables.length + 1;
      const preset =
        shape === "round"
          ? { w: 100, h: 100, label: `圓桌 ${idx}` }
          : shape === "bar"
            ? { w: 220, h: 42, label: `吧台 ${idx}` }
            : { w: 150, h: 64, label: `10${idx}` };
      const tbl = {
        id: `tbl_${Date.now()}_${idx}`,
        shape,
        x: 360,
        y: 220,
        w: preset.w,
        h: preset.h,
        angle: 0,
        label: preset.label,
      };
      state.draftTables.push(tbl);
      state.selectedTableId = tbl.id;
      renderFloorplan();
    });
  });

  els.inputCustomTableLabel.addEventListener("input", () => {
    const tbl = state.draftTables.find((t) => t.id === state.selectedTableId);
    if (!tbl) return;
    tbl.label = els.inputCustomTableLabel.value;
    renderFloorplan();
  });

  els.inputCustomTableAngle.addEventListener("input", () => {
    const tbl = state.draftTables.find((t) => t.id === state.selectedTableId);
    if (!tbl) return;
    tbl.angle = Number(els.inputCustomTableAngle.value) || 0;
    els.tableAngleDisplay.textContent = `${tbl.angle}°`;
    renderFloorplan();
  });

  els.chkCustomTableOutlet.addEventListener("change", () => {
    const tbl = state.draftTables.find((t) => t.id === state.selectedTableId);
    if (!tbl) return;
    tbl.has_outlet = els.chkCustomTableOutlet.checked;
    renderFloorplan();
  });

  els.btnDeleteSelectedTable.addEventListener("click", () => {
    if (!state.selectedTableId) return;
    state.draftTables = state.draftTables.filter((t) => t.id !== state.selectedTableId);
    state.selectedTableId = null;
    renderFloorplan();
  });

  els.btnToggleEdit.addEventListener("click", () => {
    state.isEditingLayout = !state.isEditingLayout;
    if (state.isEditingLayout) {
      state.selectedSeatId = null;
      state.selectedTableId = null;
      state.draftLayout = {};
      Object.entries(state.seats).forEach(([id, seat], idx) => {
        state.draftLayout[id] = { ...getEffectiveLayout(id, seat, idx) };
      });
      state.draftTables = JSON.parse(JSON.stringify(state.customTables || []));
    } else {
      state.selectedTableId = null;
      state.draftLayout = {};
      state.draftTables = [];
    }
    syncAdminUi();
    renderFloorplan();
  });

  els.btnSaveLayout.addEventListener("click", saveDraftLayout);

  // [新增功能 #4B] Homography 校正事件
  els.btnOpenHomography.addEventListener("click", openHomographyModal);
  els.btnCloseHomography.addEventListener("click", closeHomographyModal);

  els.calibCanvas.addEventListener("click", (e) => {
    if (state.calibPoints.length >= 4) return;
    const rect = els.calibCanvas.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * CAM_W);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * CAM_H);
    state.calibPoints.push([x, y]);
    drawCalibCanvas();
  });

  els.btnResetCalibPts.addEventListener("click", () => {
    state.calibPoints = [];
    drawCalibCanvas();
  });

  els.btnClearHomography.addEventListener("click", async () => {
    state.homography = null;
    state.calibPoints = [];
    if (state.isFirebaseLive && state.db) {
      await setDoc(doc(state.db, "restaurants", state.restaurantId), { homography: null }, { merge: true });
    }
    drawCalibCanvas();
    renderConnectionStatus();
    renderFloorplan();
  });

  els.btnSaveHomography.addEventListener("click", async () => {
    if (state.calibPoints.length !== 4) return;
    const matrix = computeHomography(state.calibPoints, FLOORPLAN_DST_QUAD);
    if (!matrix) {
      window.alert("四個角點不可共線或重疊，請重新點選四個不同角落。");
      return;
    }
    const payload = { src: state.calibPoints, matrix };
    state.homography = payload;
    if (state.isFirebaseLive && state.db) {
      await setDoc(doc(state.db, "restaurants", state.restaurantId), { homography: payload }, { merge: true });
    }
    closeHomographyModal();
    renderConnectionStatus();
    renderFloorplan();
  });

  els.btnSeedFirestore.addEventListener("click", async () => {
    if (!state.isFirebaseLive || !state.db || state.restaurantId === "test") return;
    const demoSeats = createDemoSeats();
    const demoTables = createCafeteriaTables();
    const batch = writeBatch(state.db);
    batch.set(
      doc(state.db, "restaurants", state.restaurantId),
      { tables: demoTables },
      { merge: true }
    );
    for (const [seatId, seat] of Object.entries(demoSeats)) {
      const seatDoc = doc(state.db, "restaurants", state.restaurantId, "seats", seatId);
      batch.set(
        seatDoc,
        {
          label: seat.label,
          status: seat.status,
          manual_override: seat.manual_override,
          layout: seat.layout,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
    await batch.commit();
  });

  els.btnClearFirestore.addEventListener("click", async () => {
    if (!state.isFirebaseLive || !state.db || state.restaurantId === "test") return;
    const ids = Object.keys(state.seats);
    if (!ids.length) return;
    if (!window.confirm(`確定要清空 restaurants/${state.restaurantId}/seats 的全部 ${ids.length} 筆座位嗎？`)) {
      return;
    }
    const batch = writeBatch(state.db);
    ids.forEach((seatId) => {
      batch.delete(doc(state.db, "restaurants", state.restaurantId, "seats", seatId));
    });
    batch.set(doc(state.db, "restaurants", state.restaurantId), { tables: [] }, { merge: true });
    await batch.commit();
  });

  els.btnSimToggle.addEventListener("click", () => {
    const ids = Object.keys(state.seats);
    if (!ids.length) return;
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 2; i += 1) {
      const id = ids[Math.floor(Math.random() * ids.length)];
      const seat = state.seats[id];
      seat.status = seat.status === "available" ? "occupied" : "available";
      seat.updatedAtSec = now;
    }
    renderFloorplan();
  });

  els.btnUploadVideo.addEventListener("click", handleUploadVideo);
  els.btnStopVideo.addEventListener("click", handleStopVideo);

  els.btnToggleMonitorSize.addEventListener("click", () => {
    const expanded = els.liveMonitor.classList.toggle("expanded");
    els.btnToggleMonitorSize.textContent = expanded ? "縮小" : "放大";
  });

  els.btnHideMonitor.addEventListener("click", () => {
    state.monitorHiddenByUser = true;
    els.liveMonitor.style.display = "none";
    els.livePreviewImg.removeAttribute("src");
  });
}

function syncLiveMonitor(info, offline) {
  if (!els.liveMonitor) return;
  if (offline || !info || !info.running) {
    state.activePreviewRunKey = null;
    state.monitorHiddenByUser = false;
    els.liveMonitor.style.display = "none";
    els.livePreviewImg.removeAttribute("src");
    return;
  }

  const runKey = `${info.started_at || ""}_${info.filename || ""}`;
  if (runKey !== state.activePreviewRunKey) {
    state.activePreviewRunKey = runKey;
    state.monitorHiddenByUser = false;
  }

  if (state.monitorHiddenByUser) return;

  els.monitorTitle.textContent = `即時辨識畫面｜${info.filename || "影片"}`;
  els.liveMonitor.style.display = "flex";
  const expectedSrc = `${RUNNER_API_BASE}/api/preview.mjpg?run=${encodeURIComponent(runKey)}`;
  if (els.livePreviewImg.getAttribute("src") !== expectedSrc) {
    els.livePreviewImg.setAttribute("src", expectedSrc);
  }
}

function renderRunnerStatus(info, offline = false) {
  syncLiveMonitor(info, offline);
  if (!els.runnerStatusText) return;
  if (offline) {
    els.runnerStatusText.className = "runner-status";
    els.runnerStatusText.textContent = "未偵測到本機服務（請執行 web_runner.py）";
    els.btnUploadVideo.disabled = true;
    els.btnStopVideo.disabled = true;
    return;
  }
  if (info.running) {
    els.runnerStatusText.className = "runner-status running";
    els.runnerStatusText.textContent = `辨識中：${info.filename} -> ${info.restaurant_id}`;
    els.btnUploadVideo.disabled = false;
    els.btnStopVideo.disabled = false;
  } else if (info.last_error) {
    els.runnerStatusText.className = "runner-status error";
    els.runnerStatusText.textContent = info.last_error;
    els.btnUploadVideo.disabled = false;
    els.btnStopVideo.disabled = true;
  } else {
    els.runnerStatusText.className = "runner-status";
    els.runnerStatusText.textContent = "本機辨識服務已就緒，可選擇 .mp4 上傳";
    els.btnUploadVideo.disabled = false;
    els.btnStopVideo.disabled = true;
  }
}

async function pollRunnerStatus() {
  if (state.mode !== "admin") return;
  try {
    const resp = await fetch(`${RUNNER_API_BASE}/api/status`, { cache: "no-store" });
    if (!resp.ok) throw new Error("status error");
    const data = await resp.json();
    renderRunnerStatus(data, false);
  } catch {
    renderRunnerStatus(null, true);
  }
}

async function handleUploadVideo() {
  const file = els.inputVideoFile?.files?.[0];
  if (!file) {
    window.alert("請先選擇一支 .mp4 影片檔案。");
    return;
  }
  if (
    state.restaurantId === "test" &&
    !window.confirm("目前環境為團隊實機（test），確定要將測試影片辨識結果寫入 test 嗎？建議改切回 ui_dev。")
  ) {
    return;
  }

  const params = new URLSearchParams({
    filename: file.name,
    restaurant_id: state.restaurantId,
    chair_conf: "0.20",
    loop: els.chkLoopVideo.checked ? "1" : "0",
    headless: els.chkShowWindow.checked ? "0" : "1",
  });

  els.btnUploadVideo.disabled = true;
  els.runnerStatusText.className = "runner-status";
  els.runnerStatusText.textContent = `上傳中：${file.name}...`;

  try {
    const resp = await fetch(`${RUNNER_API_BASE}/api/upload?${params.toString()}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    renderRunnerStatus(data, false);
  } catch (err) {
    renderRunnerStatus({ running: false, last_error: `上傳失敗：${err.message}` }, false);
  }
}

async function handleStopVideo() {
  els.btnStopVideo.disabled = true;
  els.runnerStatusText.textContent = "正在停止辨識並清理雲端測試座位...";
  try {
    const resp = await fetch(`${RUNNER_API_BASE}/api/stop`, { method: "POST" });
    const data = await resp.json();
    renderRunnerStatus(data, false);
  } catch (err) {
    renderRunnerStatus({ running: false, last_error: `停止失敗：${err.message}` }, false);
  }
}

function startApp() {
  bindEvents();

  if (firebaseConfig.projectId && firebaseConfig.projectId.trim() !== "") {
    const app = initializeApp(firebaseConfig);
    state.db = getFirestore(app);
    state.auth = getAuth(app);
    state.isFirebaseLive = true;

    onAuthStateChanged(state.auth, (user) => {
      state.authUser = user || null;
      syncAdminUi();
      renderFloorplan();
    });

    subscribeFirestore(state.restaurantId);
  } else {
    state.seats = createDemoSeats();
    state.customTables = createCafeteriaTables();
    state.isFirebaseLive = false;
    renderConnectionStatus();
    renderFloorplan();
  }

  syncAdminUi();

  // 每秒更新選中座位的持續時間與 [新增功能 #5] 心跳逾時檢查
  setInterval(() => {
    renderConnectionStatus();
    if (state.selectedSeatId) renderInspector();
  }, 1000);

  setInterval(() => {
    if (state.mode === "admin") pollRunnerStatus();
  }, 3000);
}

startApp();
