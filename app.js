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
const CHAIR_W = 52;
const CHAIR_H = 46;
const STAGE_W = 880;
const STAGE_H = 560;
const CAM_W = 640;
const CAM_H = 480;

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
  selectFacing: document.getElementById("selectFacing"),
  btnApplySeatMeta: document.getElementById("btnApplySeatMeta"),
  btnUserMode: document.getElementById("btnUserMode"),
  btnAdminMode: document.getElementById("btnAdminMode"),
  adminTools: document.getElementById("adminTools"),
  btnToggleEdit: document.getElementById("btnToggleEdit"),
  btnSaveLayout: document.getElementById("btnSaveLayout"),
  btnSeedFirestore: document.getElementById("btnSeedFirestore"),
  btnSimToggle: document.getElementById("btnSimToggle"),
};

const state = {
  isFirebaseLive: false,
  firestoreError: null,
  db: null,
  unsubscribe: null,
  restaurantId: RESTAURANT_ID || "ui_dev",
  mode: "user", // "user" | "admin"
  filter: "all", // "all" | "available" | "pair" | "quad"
  isEditingLayout: false,
  selectedSeatId: null,
  seats: {},
  draftLayout: {},
};

/** 12 筆標準暖木餐桌測試資料（3 張 4 人桌：101、102、103，椅背朝外、中間留木桌空間） */
function createDemoSeats() {
  const now = Math.floor(Date.now() / 1000);
  return {
    // 桌 101（靠窗區）
    S01: { id: "S01", label: "101-1", status: "available", manual_override: null, updatedAtSec: now - 320, layout: { x: 110, y: 120, table_id: "101", facing: "top" } },
    S02: { id: "S02", label: "101-2", status: "available", manual_override: null, updatedAtSec: now - 190, layout: { x: 190, y: 120, table_id: "101", facing: "top" } },
    S03: { id: "S03", label: "101-3", status: "occupied", manual_override: null, updatedAtSec: now - 640, layout: { x: 110, y: 230, table_id: "101", facing: "bottom" } },
    S04: { id: "S04", label: "101-4", status: "checking", manual_override: null, updatedAtSec: now - 12, layout: { x: 190, y: 230, table_id: "101", facing: "bottom" } },

    // 桌 102（中央區）
    S05: { id: "S05", label: "102-1", status: "available", manual_override: null, updatedAtSec: now - 510, layout: { x: 370, y: 120, table_id: "102", facing: "top" } },
    S06: { id: "S06", label: "102-2", status: "available", manual_override: null, updatedAtSec: now - 480, layout: { x: 450, y: 120, table_id: "102", facing: "top" } },
    S07: { id: "S07", label: "102-3", status: "available", manual_override: null, updatedAtSec: now - 230, layout: { x: 370, y: 230, table_id: "102", facing: "bottom" } },
    S08: { id: "S08", label: "102-4", status: "available", manual_override: null, updatedAtSec: now - 230, layout: { x: 450, y: 230, table_id: "102", facing: "bottom" } },

    // 桌 103（右側區）
    S09: { id: "S09", label: "103-1", status: "occupied", manual_override: null, updatedAtSec: now - 920, layout: { x: 630, y: 120, table_id: "103", facing: "top" } },
    S10: { id: "S10", label: "103-2", status: "occupied", manual_override: "occupied", updatedAtSec: now - 150, layout: { x: 710, y: 120, table_id: "103", facing: "top" } },
    S11: { id: "S11", label: "103-3", status: "available", manual_override: null, updatedAtSec: now - 75, layout: { x: 630, y: 230, table_id: "103", facing: "bottom" } },
    S12: { id: "S12", label: "103-4", status: "checking", manual_override: null, updatedAtSec: now - 8, layout: { x: 710, y: 230, table_id: "103", facing: "bottom" } },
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

function getEffectiveLayout(seatId, seat, index) {
  if (state.isEditingLayout && state.draftLayout[seatId]) {
    return state.draftLayout[seatId];
  }
  if (seat.layout && typeof seat.layout.x === "number" && typeof seat.layout.y === "number") {
    return {
      x: seat.layout.x,
      y: seat.layout.y,
      table_id: seat.layout.table_id || "",
      facing: seat.layout.facing || "top",
    };
  }
  // 若為 Python 端即時偵測到的 live_ 椅子，依鏡頭 box 座標等比例映射到室內地板
  if (seat.box && typeof seat.box.x1 === "number" && typeof seat.box.x2 === "number") {
    const cx = (seat.box.x1 + seat.box.x2) / 2;
    const cy = (seat.box.y1 + seat.box.y2) / 2;
    const mappedX = 110 + (cx / CAM_W) * (STAGE_W - 220) - CHAIR_W / 2;
    const mappedY = 120 + (cy / CAM_H) * (STAGE_H - 250) - CHAIR_H / 2;
    return {
      x: Math.max(40, Math.min(STAGE_W - CHAIR_W - 40, Math.round(mappedX / GRID_STEP) * GRID_STEP)),
      y: Math.max(105, Math.min(STAGE_H - CHAIR_H - 90, Math.round(mappedY / GRID_STEP) * GRID_STEP)),
      table_id: "",
      facing: "top",
    };
  }
  const col = index % 6;
  const row = Math.floor(index / 6);
  return {
    x: 120 + col * 110,
    y: 120 + row * 110,
    table_id: `10${Math.floor(index / 4) + 1}`,
    facing: row % 2 === 0 ? "top" : "bottom",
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

/** 根據同桌椅子的相對位置，自動在兩排椅子「中間」繪製實體暖木桌 */
function renderWoodTables(seatEntries) {
  const groups = new Map();
  seatEntries.forEach(([seatId, seat], index) => {
    const layout = getEffectiveLayout(seatId, seat, index);
    if (!layout.table_id) return;
    if (!groups.has(layout.table_id)) groups.set(layout.table_id, []);
    groups.get(layout.table_id).push(layout);
  });

  els.tablesLayer.innerHTML = "";
  for (const [tableId, layouts] of groups.entries()) {
    const xs = layouts.map((l) => l.x);
    const ys = layouts.map((l) => l.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    const verticalGap = maxY - (minY + CHAIR_H);
    const horizontalGap = maxX - (minX + CHAIR_W);

    let tx, ty, tw, th;
    if (verticalGap >= 24) {
      // 上下對坐長桌：木桌擺在兩排椅子正中間
      tx = minX - 10;
      tw = maxX + CHAIR_W - minX + 20;
      ty = minY + CHAIR_H + 5;
      th = Math.max(36, verticalGap - 10);
    } else if (horizontalGap >= 24) {
      // 左右對坐直桌：木桌擺在左右兩排椅子正中間
      tx = minX + CHAIR_W + 5;
      tw = Math.max(40, horizontalGap - 10);
      ty = minY - 10;
      th = maxY + CHAIR_H - minY + 20;
    } else {
      // 單排座位（如吧台或靠牆桌）：木桌放在椅子下方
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

/** 判斷椅子應朝哪個方向（若未手動指定，依同桌平均中心自動讓椅背朝外） */
function inferChairFacing(layout, tableCenters) {
  if (layout.facing && ["top", "bottom", "left", "right"].includes(layout.facing)) {
    return layout.facing;
  }
  if (layout.table_id && tableCenters.has(layout.table_id)) {
    const c = tableCenters.get(layout.table_id);
    const dx = layout.x + CHAIR_W / 2 - c.x;
    const dy = layout.y + CHAIR_H / 2 - c.y;
    if (Math.abs(dy) >= Math.abs(dx)) {
      return dy <= 0 ? "top" : "bottom";
    }
    return dx <= 0 ? "left" : "right";
  }
  return "top";
}

function renderConnectionStatus() {
  els.venueName.textContent = VENUE_NAME.replace("（UI 隔離開發）", "");

  if (!state.isFirebaseLive) {
    els.connectionDot.className = "conn-dot demo";
    els.connectionText.textContent = "離線模擬模式（未填入 Firebase 設定）";
    return;
  }

  if (state.firestoreError) {
    els.connectionDot.className = "conn-dot offline";
    els.connectionText.textContent = `連線錯誤：${state.firestoreError}`;
    return;
  }

  const count = Object.keys(state.seats).length;
  els.connectionDot.className = "conn-dot online";
  els.connectionText.textContent =
    count > 0
      ? `Firestore 即時同步｜restaurants/${state.restaurantId}/seats`
      : `已連線 Firestore（目前無座位資料）`;
}

function renderFloorplan() {
  const seatEntries = Object.entries(state.seats).sort(([a], [b]) => a.localeCompare(b));
  const matchedIds = computeMatchingSeatIds(seatEntries);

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

  // 計算每張桌子的中心點，輔助推算椅背朝向
  const tableSums = new Map();
  seatEntries.forEach(([seatId, seat], idx) => {
    const l = getEffectiveLayout(seatId, seat, idx);
    if (!l.table_id) return;
    const cur = tableSums.get(l.table_id) || { x: 0, y: 0, n: 0 };
    cur.x += l.x + CHAIR_W / 2;
    cur.y += l.y + CHAIR_H / 2;
    cur.n += 1;
    tableSums.set(l.table_id, cur);
  });
  const tableCenters = new Map();
  for (const [tid, s] of tableSums.entries()) {
    tableCenters.set(tid, { x: s.x / s.n, y: s.y / s.n });
  }

  renderWoodTables(seatEntries);

  els.seatsLayer.innerHTML = "";
  seatEntries.forEach(([seatId, seat], index) => {
    const layout = getEffectiveLayout(seatId, seat, index);
    const effectiveStatus = getEffectiveStatus(seat);
    const isLocked = seat.manual_override === "available" || seat.manual_override === "occupied";
    const facing = inferChairFacing(layout, tableCenters);

    const node = document.createElement("div");
    node.className = `chair-node status-${effectiveStatus} facing-${facing}`;
    if (!matchedIds.has(seatId)) node.classList.add("dimmed");
    if (state.selectedSeatId === seatId) node.classList.add("selected");
    node.style.left = `${layout.x}px`;
    node.style.top = `${layout.y}px`;
    node.dataset.seatId = seatId;

    const backEl = document.createElement("div");
    backEl.className = "chair-back";
    node.appendChild(backEl);

    const labelEl = document.createElement("span");
    labelEl.className = "chair-label";
    labelEl.textContent = formatShortLabel(seatId, seat);
    node.appendChild(labelEl);

    if (effectiveStatus === "occupied") {
      const dot = document.createElement("span");
      dot.className = "person-dot";
      node.appendChild(dot);
    }

    if (isLocked) {
      const flag = document.createElement("span");
      flag.className = "manual-flag";
      flag.title = "管理員手動鎖定";
      flag.textContent = "手";
      node.appendChild(flag);
    }

    if (state.isEditingLayout) {
      attachDragHandler(node, seatId, { ...layout, facing });
    } else {
      node.addEventListener("click", () => {
        state.selectedSeatId = seatId;
        renderFloorplan();
      });
    }

    els.seatsLayer.appendChild(node);
  });

  renderInspector();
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
    els.inspectorEmpty.style.display = "block";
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
    if (document.activeElement !== els.selectFacing) {
      els.selectFacing.value = seat.layout?.facing || "top";
    }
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
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      const seatDoc = doc(state.db, "restaurants", state.restaurantId, "seats", seatId);
      batch.set(seatDoc, { layout }, { merge: true });
    }
    await batch.commit();
  } else {
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      if (state.seats[seatId]) state.seats[seatId].layout = layout;
    }
  }
  state.isEditingLayout = false;
  state.draftLayout = {};
  syncAdminUi();
  renderFloorplan();
}

function syncAdminUi() {
  const isAdmin = state.mode === "admin";
  els.btnUserMode.classList.toggle("active", !isAdmin);
  els.btnAdminMode.classList.toggle("active", isAdmin);
  els.adminTools.style.display = isAdmin ? "flex" : "none";
  els.floorplanStage.classList.toggle("editing", state.isEditingLayout);
  els.editBanner.classList.toggle("visible", state.isEditingLayout);
  els.btnToggleEdit.textContent = state.isEditingLayout ? "取消編輯排版" : "編輯平面圖排版";
  els.btnSaveLayout.style.display = state.isEditingLayout ? "block" : "none";
  els.btnSeedFirestore.style.display =
    state.isFirebaseLive && isAdmin && state.restaurantId !== "test" ? "block" : "none";
  els.btnSimToggle.style.display = !state.isFirebaseLive && isAdmin ? "block" : "none";
}

function subscribeFirestore(restaurantId) {
  if (state.unsubscribe) {
    state.unsubscribe();
    state.unsubscribe = null;
  }
  state.restaurantId = restaurantId;
  state.selectedSeatId = null;
  state.isEditingLayout = false;
  state.draftLayout = {};
  syncAdminUi();

  if (!state.isFirebaseLive || !state.db) {
    renderConnectionStatus();
    renderFloorplan();
    return;
  }

  const seatsCol = collection(state.db, "restaurants", restaurantId, "seats");
  state.unsubscribe = onSnapshot(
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

function bindEvents() {
  els.envSelect.value = state.restaurantId;
  els.envSelect.addEventListener("change", () => {
    subscribeFirestore(els.envSelect.value);
  });

  els.btnUserMode.addEventListener("click", () => {
    state.mode = "user";
    state.isEditingLayout = false;
    state.draftLayout = {};
    syncAdminUi();
    renderFloorplan();
  });

  els.btnAdminMode.addEventListener("click", () => {
    state.mode = "admin";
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

  els.btnApplySeatMeta.addEventListener("click", async () => {
    if (!state.selectedSeatId) return;
    const seat = state.seats[state.selectedSeatId];
    const nextLabel = els.inputSeatLabel.value.trim() || state.selectedSeatId;
    const nextTableId = els.inputTableId.value.trim();
    const nextFacing = els.selectFacing.value;
    const currentLayout = seat.layout || getEffectiveLayout(state.selectedSeatId, seat, 0);
    await writeSeatUpdate(state.selectedSeatId, {
      label: nextLabel,
      layout: { ...currentLayout, table_id: nextTableId, facing: nextFacing },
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
    syncAdminUi();
    renderFloorplan();
  });

  els.btnSaveLayout.addEventListener("click", saveDraftLayout);

  els.btnSeedFirestore.addEventListener("click", async () => {
    if (!state.isFirebaseLive || !state.db || state.restaurantId === "test") return;
    const demoSeats = createDemoSeats();
    const batch = writeBatch(state.db);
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
    subscribeFirestore(state.restaurantId);
  } else {
    state.seats = createDemoSeats();
    state.isFirebaseLive = false;
    renderConnectionStatus();
    renderFloorplan();
  }

  syncAdminUi();

  setInterval(() => {
    if (state.selectedSeatId) renderInspector();
  }, 1000);
}

startApp();
