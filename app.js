import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  collection,
  doc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { RESTAURANT_ID, VENUE_NAME, firebaseConfig } from "./firebase-config.js";

const GRID_STEP = 10;
const SEAT_W = 72;
const SEAT_H = 60;
const STAGE_W = 860;
const STAGE_H = 520;
const CAM_W = 640;
const CAM_H = 480;

const els = {
  venueName: document.getElementById("venueName"),
  connectionDot: document.getElementById("connectionDot"),
  connectionText: document.getElementById("connectionText"),
  availableCount: document.getElementById("availableCount"),
  totalCount: document.getElementById("totalCount"),
  btnUserMode: document.getElementById("btnUserMode"),
  btnAdminMode: document.getElementById("btnAdminMode"),
  adminBar: document.getElementById("adminBar"),
  adminHint: document.getElementById("adminHint"),
  btnToggleEdit: document.getElementById("btnToggleEdit"),
  btnSaveLayout: document.getElementById("btnSaveLayout"),
  btnSeedFirestore: document.getElementById("btnSeedFirestore"),
  btnSimToggle: document.getElementById("btnSimToggle"),
  floorplanCard: document.getElementById("floorplanCard"),
  floorplanStage: document.getElementById("floorplanStage"),
  tablesLayer: document.getElementById("tablesLayer"),
  seatsLayer: document.getElementById("seatsLayer"),
  detailDock: document.getElementById("detailDock"),
  dockSeatName: document.getElementById("dockSeatName"),
  dockStatusBadge: document.getElementById("dockStatusBadge"),
  dockMetaText: document.getElementById("dockMetaText"),
  btnCloseDock: document.getElementById("btnCloseDock"),
  dockAdminControls: document.getElementById("dockAdminControls"),
  inputSeatLabel: document.getElementById("inputSeatLabel"),
  inputTableId: document.getElementById("inputTableId"),
  btnApplySeatMeta: document.getElementById("btnApplySeatMeta"),
};

const state = {
  isFirebaseLive: false,
  firestoreError: null,
  lastSyncAt: 0,
  db: null,
  mode: "user", // "user" | "admin"
  filter: "all", // "all" | "available" | "pair" | "quad"
  isEditingLayout: false,
  selectedSeatId: null,
  seats: {},
  draftLayout: {},
};

/** 建立離線模擬資料，未填 Firebase projectId 前可直接體驗 UI */
function createDemoSeats() {
  const now = Math.floor(Date.now() / 1000);
  return {
    S01: { id: "S01", label: "A1", status: "available", manual_override: null, updatedAtSec: now - 320, layout: { x: 110, y: 110, table_id: "T1" } },
    S02: { id: "S02", label: "A2", status: "available", manual_override: null, updatedAtSec: now - 190, layout: { x: 194, y: 110, table_id: "T1" } },
    S03: { id: "S03", label: "A3", status: "occupied", manual_override: null, updatedAtSec: now - 640, layout: { x: 110, y: 204, table_id: "T1" } },
    S04: { id: "S04", label: "A4", status: "checking", manual_override: null, updatedAtSec: now - 12, layout: { x: 194, y: 204, table_id: "T1" } },

    S05: { id: "S05", label: "B1", status: "available", manual_override: null, updatedAtSec: now - 510, layout: { x: 370, y: 110, table_id: "T2" } },
    S06: { id: "S06", label: "B2", status: "available", manual_override: null, updatedAtSec: now - 480, layout: { x: 454, y: 110, table_id: "T2" } },
    S07: { id: "S07", label: "B3", status: "available", manual_override: null, updatedAtSec: now - 230, layout: { x: 370, y: 204, table_id: "T2" } },
    S08: { id: "S08", label: "B4", status: "available", manual_override: null, updatedAtSec: now - 230, layout: { x: 454, y: 204, table_id: "T2" } },

    S09: { id: "S09", label: "C1", status: "occupied", manual_override: null, updatedAtSec: now - 920, layout: { x: 630, y: 110, table_id: "T3" } },
    S10: { id: "S10", label: "C2", status: "occupied", manual_override: "occupied", updatedAtSec: now - 150, layout: { x: 714, y: 110, table_id: "T3" } },
    S11: { id: "S11", label: "C3", status: "available", manual_override: null, updatedAtSec: now - 75, layout: { x: 630, y: 204, table_id: "T3" } },
    S12: { id: "S12", label: "C4", status: "checking", manual_override: null, updatedAtSec: now - 8, layout: { x: 714, y: 204, table_id: "T3" } },
  };
}

/** 將過長的 live_{session}_{id} 縮短成易讀的卡片顯示名稱 */
function formatShortLabel(seatId, seat) {
  if (seat.label) return seat.label;
  if (seatId.startsWith("live_")) {
    const parts = seatId.split("_");
    return parts[parts.length - 1] || seatId;
  }
  return seatId;
}

/**
 * 決定座位在 2D 平面圖上的座標：
 * 1. 若正在編輯中，優先用草稿座標。
 * 2. 若已在網頁存過自訂 layout，使用 layout。
 * 3. 若有組員 Python 上傳的鏡頭 box {x1,y1,x2,y2}，等比例映射到平面圖並對齊網格。
 * 4. 否則自動排列成整齊網格。
 */
function getEffectiveLayout(seatId, seat, index) {
  if (state.isEditingLayout && state.draftLayout[seatId]) {
    return state.draftLayout[seatId];
  }
  if (seat.layout && typeof seat.layout.x === "number" && typeof seat.layout.y === "number") {
    return seat.layout;
  }
  if (seat.box && typeof seat.box.x1 === "number" && typeof seat.box.x2 === "number") {
    const cx = (seat.box.x1 + seat.box.x2) / 2;
    const cy = (seat.box.y1 + seat.box.y2) / 2;
    const mappedX = 60 + (cx / CAM_W) * (STAGE_W - 120) - SEAT_W / 2;
    const mappedY = 70 + (cy / CAM_H) * (STAGE_H - 140) - SEAT_H / 2;
    return {
      x: Math.max(20, Math.min(STAGE_W - SEAT_W - 20, Math.round(mappedX / GRID_STEP) * GRID_STEP)),
      y: Math.max(55, Math.min(STAGE_H - SEAT_H - 55, Math.round(mappedY / GRID_STEP) * GRID_STEP)),
      table_id: "",
    };
  }
  const col = index % 6;
  const row = Math.floor(index / 6);
  return {
    x: 90 + col * 116,
    y: 110 + row * 110,
    table_id: `T${Math.floor(index / 4) + 1}`,
  };
}

function getEffectiveStatus(seat) {
  if (seat.manual_override === "available" || seat.manual_override === "occupied") {
    return seat.manual_override;
  }
  return seat.status || "checking";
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

function computeMatchingSeatIds(seatEntries) {
  if (state.filter === "all") {
    return new Set(seatEntries.map(([id]) => id));
  }
  const availableEntries = seatEntries.filter(([, seat]) => getEffectiveStatus(seat) === "available");
  if (state.filter === "available") {
    return new Set(availableEntries.map(([id]) => id));
  }

  const minRequired = state.filter === "quad" ? 4 : 2;
  const byTable = new Map();
  availableEntries.forEach(([id, seat], idx) => {
    const layout = getEffectiveLayout(id, seat, idx);
    const key = layout.table_id || `solo_${id}`;
    if (!byTable.has(key)) byTable.set(key, []);
    byTable.get(key).push(id);
  });

  const matched = new Set();
  for (const ids of byTable.values()) {
    if (ids.length >= minRequired) {
      ids.forEach((id) => matched.add(id));
    }
  }
  return matched;
}

function renderConnectionStatus() {
  els.venueName.textContent = VENUE_NAME;

  if (!state.isFirebaseLive) {
    els.connectionDot.className = "status-dot demo";
    els.connectionText.textContent = "離線模擬模式（請於 web/firebase-config.js 填入 Firebase 設定）";
    els.floorplanCard.classList.remove("offline-dim");
    return;
  }

  if (state.firestoreError) {
    els.connectionDot.className = "status-dot offline";
    els.connectionText.textContent = `Firestore 連線失敗：${state.firestoreError}`;
    els.floorplanCard.classList.add("offline-dim");
    return;
  }

  const count = Object.keys(state.seats).length;
  els.connectionDot.className = "status-dot online";
  els.connectionText.textContent =
    count > 0
      ? `Cloud Firestore 即時監聽中（restaurants/${RESTAURANT_ID}/seats）`
      : `已連線 Firestore，等待 Python 端上傳座位資料（restaurants/${RESTAURANT_ID}/seats）`;
  els.floorplanCard.classList.remove("offline-dim");
}

function renderFloorplan() {
  const seatEntries = Object.entries(state.seats).sort(([a], [b]) => a.localeCompare(b));
  const matchedIds = computeMatchingSeatIds(seatEntries);

  let availableCount = 0;
  seatEntries.forEach(([, seat]) => {
    if (getEffectiveStatus(seat) === "available") availableCount += 1;
  });
  els.availableCount.textContent = String(availableCount);
  els.totalCount.textContent = `/ ${seatEntries.length}`;

  // 1. 繪製桌子群組底塊
  const tableBounds = new Map();
  seatEntries.forEach(([seatId, seat], index) => {
    const layout = getEffectiveLayout(seatId, seat, index);
    if (!layout.table_id) return;
    const b = tableBounds.get(layout.table_id) || {
      minX: Infinity,
      minY: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
    };
    b.minX = Math.min(b.minX, layout.x);
    b.minY = Math.min(b.minY, layout.y);
    b.maxX = Math.max(b.maxX, layout.x + SEAT_W);
    b.maxY = Math.max(b.maxY, layout.y + SEAT_H);
    tableBounds.set(layout.table_id, b);
  });

  els.tablesLayer.innerHTML = "";
  for (const [tableId, b] of tableBounds.entries()) {
    const pad = 14;
    const div = document.createElement("div");
    div.className = "table-surface";
    div.style.left = `${b.minX - pad}px`;
    div.style.top = `${b.minY - pad}px`;
    div.style.width = `${b.maxX - b.minX + pad * 2}px`;
    div.style.height = `${b.maxY - b.minY + pad * 2}px`;
    const label = document.createElement("span");
    label.className = "table-surface-label";
    label.textContent = tableId;
    div.appendChild(label);
    els.tablesLayer.appendChild(div);
  }

  // 2. 繪製座位方塊
  els.seatsLayer.innerHTML = "";
  seatEntries.forEach(([seatId, seat], index) => {
    const layout = getEffectiveLayout(seatId, seat, index);
    const effectiveStatus = getEffectiveStatus(seat);
    const isLocked = seat.manual_override === "available" || seat.manual_override === "occupied";
    const isChecking = !isLocked && effectiveStatus === "checking";

    const node = document.createElement("div");
    node.className = `seat-node status-${effectiveStatus}`;
    if (!matchedIds.has(seatId)) node.classList.add("dimmed");
    if (state.selectedSeatId === seatId) node.classList.add("selected");
    node.style.left = `${layout.x}px`;
    node.style.top = `${layout.y}px`;
    node.dataset.seatId = seatId;

    const labelEl = document.createElement("div");
    labelEl.className = "seat-label";
    labelEl.textContent = formatShortLabel(seatId, seat);
    node.appendChild(labelEl);

    const subEl = document.createElement("div");
    subEl.className = "seat-sub";
    subEl.textContent = statusLabel(effectiveStatus);
    node.appendChild(subEl);

    if (isLocked) {
      const lock = document.createElement("span");
      lock.className = "lock-badge";
      lock.title = "管理員手動鎖定";
      lock.textContent = "M";
      node.appendChild(lock);
    }

    if (isChecking) {
      const bar = document.createElement("div");
      bar.className = "pending-bar";
      node.appendChild(bar);
    }

    if (state.isEditingLayout) {
      attachDragHandler(node, seatId, layout);
    } else {
      node.addEventListener("click", () => selectSeat(seatId));
    }

    els.seatsLayer.appendChild(node);
  });

  renderDock();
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
      const snappedX = Math.max(10, Math.min(STAGE_W - SEAT_W - 10, Math.round(rawX / GRID_STEP) * GRID_STEP));
      const snappedY = Math.max(50, Math.min(STAGE_H - SEAT_H - 50, Math.round(rawY / GRID_STEP) * GRID_STEP));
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

function selectSeat(seatId) {
  state.selectedSeatId = seatId;
  renderFloorplan();
}

function renderDock() {
  const seatId = state.selectedSeatId;
  const seat = seatId ? state.seats[seatId] : null;
  if (!seat) {
    els.detailDock.classList.remove("open");
    return;
  }

  const effectiveStatus = getEffectiveStatus(seat);
  const isLocked = seat.manual_override === "available" || seat.manual_override === "occupied";
  const sourceText = isLocked ? "管理員手動設定" : "AI 即時偵測";
  const actionWord = effectiveStatus === "available" ? "已空出" : effectiveStatus === "occupied" ? "已入座" : "確認中";

  const shortName = formatShortLabel(seatId, seat);
  els.dockSeatName.textContent = shortName === seatId ? seatId : `${shortName}（${seatId}）`;
  els.dockStatusBadge.textContent = statusLabel(effectiveStatus);
  els.dockStatusBadge.className = `dock-badge ${effectiveStatus}`;
  els.dockMetaText.textContent = `${sourceText}｜${actionWord} ${formatDuration(seat.updatedAtSec)}`;

  const showAdmin = state.mode === "admin";
  els.dockAdminControls.classList.toggle("visible", showAdmin);

  if (showAdmin) {
    const currentOverride = seat.manual_override || "auto";
    document.querySelectorAll(".override-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.override === currentOverride);
    });
    if (document.activeElement !== els.inputSeatLabel) {
      els.inputSeatLabel.value = seat.label || shortName;
    }
    if (document.activeElement !== els.inputTableId) {
      els.inputTableId.value = seat.layout?.table_id || "";
    }
  }

  els.detailDock.classList.add("open");
}

async function writeSeatUpdate(seatId, partial) {
  if (state.isFirebaseLive && state.db) {
    const seatDoc = doc(state.db, "restaurants", RESTAURANT_ID, "seats", seatId);
    await setDoc(seatDoc, partial, { merge: true });
    return;
  }
  state.seats[seatId] = { ...state.seats[seatId], ...partial, updatedAtSec: Math.floor(Date.now() / 1000) };
  renderFloorplan();
}

async function saveDraftLayout() {
  if (state.isFirebaseLive && state.db) {
    const batch = writeBatch(state.db);
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      const seatDoc = doc(state.db, "restaurants", RESTAURANT_ID, "seats", seatId);
      batch.set(seatDoc, { layout }, { merge: true });
    }
    await batch.commit();
  } else {
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      if (state.seats[seatId]) {
        state.seats[seatId].layout = layout;
      }
    }
  }
  state.isEditingLayout = false;
  state.draftLayout = {};
  syncAdminBarUi();
  renderFloorplan();
}

function syncAdminBarUi() {
  const isAdmin = state.mode === "admin";
  els.adminBar.classList.toggle("visible", isAdmin);
  els.btnUserMode.classList.toggle("active", !isAdmin);
  els.btnAdminMode.classList.toggle("active", isAdmin);
  els.floorplanStage.classList.toggle("editing", state.isEditingLayout);
  els.btnToggleEdit.textContent = state.isEditingLayout ? "取消編輯" : "編輯平面圖排版";
  els.btnSaveLayout.style.display = state.isEditingLayout ? "inline-flex" : "none";
  els.btnSeedFirestore.style.display =
    state.isFirebaseLive && isAdmin && RESTAURANT_ID !== "test" ? "inline-flex" : "none";
  els.btnSimToggle.style.display = !state.isFirebaseLive && isAdmin ? "inline-flex" : "none";
  els.adminHint.textContent = state.isEditingLayout
    ? "拖曳任意座位方塊即可對齊網格移動，完成後請點擊「儲存排版」。"
    : "點擊任一座位可手動點掉或恢復 AI 自動偵測；開啟編輯排版可拖曳座位位置。";
}

function bindEvents() {
  els.btnUserMode.addEventListener("click", () => {
    state.mode = "user";
    state.isEditingLayout = false;
    state.draftLayout = {};
    syncAdminBarUi();
    renderFloorplan();
  });

  els.btnAdminMode.addEventListener("click", () => {
    state.mode = "admin";
    syncAdminBarUi();
    renderFloorplan();
  });

  document.querySelectorAll(".pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll(".pill-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderFloorplan();
    });
  });

  els.btnCloseDock.addEventListener("click", () => {
    state.selectedSeatId = null;
    renderFloorplan();
  });

  document.querySelectorAll(".override-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.selectedSeatId) return;
      const val = btn.dataset.override === "auto" ? null : btn.dataset.override;
      await writeSeatUpdate(state.selectedSeatId, { manual_override: val });
    });
  });

  els.btnApplySeatMeta.addEventListener("click", async () => {
    if (!state.selectedSeatId) return;
    const seat = state.seats[state.selectedSeatId];
    const nextLabel = els.inputSeatLabel.value.trim() || state.selectedSeatId;
    const nextTableId = els.inputTableId.value.trim();
    const currentLayout = seat.layout || getEffectiveLayout(state.selectedSeatId, seat, 0);
    await writeSeatUpdate(state.selectedSeatId, {
      label: nextLabel,
      layout: { ...currentLayout, table_id: nextTableId },
    });
  });

  els.btnToggleEdit.addEventListener("click", () => {
    state.isEditingLayout = !state.isEditingLayout;
    if (state.isEditingLayout) {
      state.selectedSeatId = null;
      state.draftLayout = {};
      Object.entries(state.seats).forEach(([id, seat], idx) => {
        state.draftLayout[id] = { ...getEffectiveLayout(id, seat, idx) };
      });
    } else {
      state.draftLayout = {};
    }
    syncAdminBarUi();
    renderFloorplan();
  });

  els.btnSaveLayout.addEventListener("click", saveDraftLayout);

  // 僅在非 "test" 的隔離開發環境下，一鍵建立 12 筆範例座位到 Firestore
  els.btnSeedFirestore.addEventListener("click", async () => {
    if (!state.isFirebaseLive || !state.db || RESTAURANT_ID === "test") return;
    const demoSeats = createDemoSeats();
    const batch = writeBatch(state.db);
    for (const [seatId, seat] of Object.entries(demoSeats)) {
      const seatDoc = doc(state.db, "restaurants", RESTAURANT_ID, "seats", seatId);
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
}

function startApp() {
  bindEvents();

  if (firebaseConfig.projectId && firebaseConfig.projectId.trim() !== "") {
    const app = initializeApp(firebaseConfig);
    state.db = getFirestore(app);
    state.isFirebaseLive = true;

    const seatsCol = collection(state.db, "restaurants", RESTAURANT_ID, "seats");
    onSnapshot(
      seatsCol,
      (snapshot) => {
        state.firestoreError = null;
        state.lastSyncAt = Date.now();
        const nextSeats = {};
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() || {};
          const updatedAtSec =
            data.updatedAt && typeof data.updatedAt.seconds === "number"
              ? data.updatedAt.seconds
              : null;
          nextSeats[docSnap.id] = {
            id: docSnap.id,
            ...data,
            updatedAtSec,
          };
        });
        state.seats = nextSeats;
        renderConnectionStatus();
        renderFloorplan();
      },
      (err) => {
        state.firestoreError = err.message || "請檢查 Firestore 安全規則或設定";
        renderConnectionStatus();
      }
    );
  } else {
    state.seats = createDemoSeats();
    state.isFirebaseLive = false;
    renderConnectionStatus();
    renderFloorplan();
  }

  syncAdminBarUi();

  setInterval(() => {
    if (state.selectedSeatId) renderDock();
  }, 1000);
}

startApp();
