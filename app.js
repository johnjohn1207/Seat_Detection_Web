import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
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
  setDoc,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { ADMIN_EMAILS, RESTAURANT_ID, VENUE_NAME, firebaseConfig } from "./firebase-config.js";

const GRID_STEP = 10;
const CHAIR_W = 52;
const CHAIR_H = 46;
const STAGE_W = 880;
const STAGE_H = 560;
const RUNNER_API_BASE = "http://127.0.0.1:8001";
const ADJACENT_RADIUS_PX = 120;
const HEARTBEAT_TIMEOUT_SECONDS = 35;
const syncChannel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("seat-detection-sync") : null;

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
  btnClearFirestore: document.getElementById("btnClearFirestore"),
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
  authBar: document.getElementById("authBar"),
  btnGoogleLogin: document.getElementById("btnGoogleLogin"),
  authSignedIn: document.getElementById("authSignedIn"),
  authEmailText: document.getElementById("authEmailText"),
  authNoticeText: document.getElementById("authNoticeText"),
  btnLogout: document.getElementById("btnLogout"),
  modeTabs: document.getElementById("modeTabs"),
  btnOpenPhotoView: document.getElementById("btnOpenPhotoView"),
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
  filter: "all", // "all" | "available" | "pair" | "quad" | "outlet"
  isEditingLayout: false,
  selectedSeatId: null,
  selectedTableId: null,
  seats: {},
  draftLayout: {},
  tables: [],
  draftTables: [],
  meta: {
    camera_status: null,
    last_heartbeat_sec: null,
  },
  monitorHiddenByUser: false,
  activePreviewRunKey: null,
};

function formatShortLabel(seatId, seat) {
  return seat.label || seatId;
}

function resolveChairAngle(layout) {
  if (typeof layout.angle === "number" && Number.isFinite(layout.angle)) {
    return ((Math.round(layout.angle) % 360) + 360) % 360;
  }
  return 0;
}

function getChairSizeForCount(count) {
  if (count >= 29) return { w: 32, h: 28, cls: "micro" };
  if (count >= 17) return { w: 40, h: 36, cls: "compact" };
  return { w: CHAIR_W, h: CHAIR_H, cls: "" };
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
  // 保底格狀排列（若外部程式寫入尚未帶 layout 的座位）
  const col = index % 6;
  const row = Math.floor(index / 6);
  return {
    x: 160 + col * 96,
    y: 130 + row * 96,
    table_id: "",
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

function computeMatchingSeatIds(seatEntries, chairDim) {
  if (state.filter === "all") {
    return new Set(seatEntries.map(([id]) => id));
  }
  const availableNodes = [];
  seatEntries.forEach(([id, seat], idx) => {
    if (getEffectiveStatus(seat) !== "available") return;
    const layout = getEffectiveLayout(id, seat, idx);
    availableNodes.push({
      id,
      cx: layout.x + chairDim.w / 2,
      cy: layout.y + chairDim.h / 2,
    });
  });

  if (state.filter === "available") {
    return new Set(availableNodes.map((n) => n.id));
  }

  if (state.filter === "outlet") {
    const activeTables = state.isEditingLayout ? state.draftTables : state.tables;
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

function renderWoodTables() {
  els.tablesLayer.innerHTML = "";
  const activeTables = state.isEditingLayout ? state.draftTables : state.tables;
  if (!activeTables || activeTables.length === 0) return;

  activeTables.forEach((tbl) => {
    const el = document.createElement("div");
    el.className = `wood-table shape-${tbl.shape || "rect"}`;
    if (state.isEditingLayout) {
      el.classList.add("editable");
      if (state.selectedTableId === tbl.id) el.classList.add("selected");
    }
    el.style.left = `${Math.round(tbl.x)}px`;
    el.style.top = `${Math.round(tbl.y)}px`;
    el.style.width = `${Math.round(tbl.w)}px`;
    el.style.height = `${Math.round(tbl.h)}px`;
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

function renderConnectionStatus() {
  els.venueName.textContent = VENUE_NAME.replace("（UI 隔離開發）", "");

  if (!state.isFirebaseLive) {
    els.connectionDot.className = "conn-dot demo";
    els.connectionText.textContent = "未設定 Firebase 連線";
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
    ? `心跳正常｜restaurants/${state.restaurantId}`
    : `Firestore 即時同步｜restaurants/${state.restaurantId}`;
}

function renderFloorplan() {
  const seatEntries = Object.entries(state.seats).sort(([a], [b]) => a.localeCompare(b));
  const chairDim = getChairSizeForCount(seatEntries.length);
  const matchedIds = computeMatchingSeatIds(seatEntries, chairDim);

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

  renderWoodTables();

  els.seatsLayer.innerHTML = "";
  seatEntries.forEach(([seatId, seat], index) => {
    const layout = getEffectiveLayout(seatId, seat, index);
    const effectiveStatus = getEffectiveStatus(seat);
    const isLocked = seat.manual_override === "available" || seat.manual_override === "occupied";
    const resolvedAngle = resolveChairAngle(layout);

    const node = document.createElement("div");
    node.className = `chair-node status-${effectiveStatus}${chairDim.cls ? ` ${chairDim.cls}` : ""}`;
    if (!matchedIds.has(seatId)) node.classList.add("dimmed");
    if (state.selectedSeatId === seatId) node.classList.add("selected");
    node.style.left = `${Math.round(layout.x)}px`;
    node.style.top = `${Math.round(layout.y)}px`;
    node.style.transform = `rotate(${resolvedAngle}deg)`;
    node.dataset.seatId = seatId;

    const backEl = document.createElement("div");
    backEl.className = "chair-back";
    node.appendChild(backEl);

    const inner = document.createElement("div");
    inner.className = "chair-inner";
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
      attachDragHandler(node, seatId, { ...layout, angle: resolvedAngle }, chairDim);
    } else {
      node.addEventListener("click", () => {
        state.selectedSeatId = seatId;
        state.selectedTableId = null;
        if (syncChannel) syncChannel.postMessage({ type: "select", seatId });
        renderFloorplan();
      });
    }

    els.seatsLayer.appendChild(node);
  });

  renderInspector();
  renderTableInspector();
}

function attachDragHandler(node, seatId, initialLayout, chairDim) {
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
      const snappedX = Math.max(36, Math.min(STAGE_W - chairDim.w - 36, Math.round(rawX / GRID_STEP) * GRID_STEP));
      const snappedY = Math.max(100, Math.min(STAGE_H - chairDim.h - 64, Math.round(rawY / GRID_STEP) * GRID_STEP));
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
  if (!state.isFirebaseLive || !state.db) return;
  const seatDoc = doc(state.db, "restaurants", state.restaurantId, "seats", seatId);
  await setDoc(seatDoc, partial, { merge: true });
}

async function saveDraftLayout() {
  if (state.isFirebaseLive && state.db) {
    const batch = writeBatch(state.db);
    for (const [seatId, layout] of Object.entries(state.draftLayout)) {
      const seatDoc = doc(state.db, "restaurants", state.restaurantId, "seats", seatId);
      batch.set(seatDoc, { layout }, { merge: true });
    }
    const restDoc = doc(state.db, "restaurants", state.restaurantId);
    batch.set(restDoc, { tables: state.draftTables }, { merge: true });
    await batch.commit();
  }
  state.isEditingLayout = false;
  state.selectedTableId = null;
  state.draftLayout = {};
  state.draftTables = [];
  syncAdminUi();
  renderFloorplan();
}

function canAccessAdmin() {
  if (!state.isFirebaseLive) return false;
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
  els.btnClearFirestore.style.display =
    state.isFirebaseLive && isAdmin && state.restaurantId !== "test" ? "block" : "none";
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
  state.tables = [];
  syncAdminUi();

  if (!state.isFirebaseLive || !state.db) {
    renderConnectionStatus();
    renderFloorplan();
    return;
  }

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
      state.tables = Array.isArray(data.tables) ? data.tables : [];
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

function bindEvents() {
  els.envSelect.value = state.restaurantId;
  els.envSelect.addEventListener("change", () => {
    subscribeFirestore(els.envSelect.value);
    if (syncChannel) syncChannel.postMessage({ type: "env", restaurantId: els.envSelect.value });
  });

  if (els.btnOpenPhotoView) {
    els.btnOpenPhotoView.addEventListener("click", () => {
      const q = new URLSearchParams({ restaurant_id: state.restaurantId });
      if (state.selectedSeatId) q.set("seat_id", state.selectedSeatId);
      window.open(`./photo-view.html?${q.toString()}`, "SeatPhotoView", "width=980,height=640");
    });
  }

  if (syncChannel) {
    syncChannel.addEventListener("message", (ev) => {
      const msg = ev.data || {};
      if (msg.type === "hello") {
        syncChannel.postMessage({
          type: "sync",
          restaurantId: state.restaurantId,
          selectedSeatId: state.selectedSeatId,
        });
      } else if (msg.type === "select") {
        state.selectedSeatId = msg.seatId || null;
        state.selectedTableId = null;
        renderFloorplan();
      }
    });
  }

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
            : { w: 150, h: 64, label: `T${idx}` };
      const tbl = {
        id: `tbl_${Date.now()}_${idx}`,
        shape,
        x: 360,
        y: 220,
        w: preset.w,
        h: preset.h,
        angle: 0,
        label: preset.label,
        has_outlet: false,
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
      state.draftTables = JSON.parse(JSON.stringify(state.tables || []));
    } else {
      state.selectedTableId = null;
      state.draftLayout = {};
      state.draftTables = [];
    }
    syncAdminUi();
    renderFloorplan();
  });

  els.btnSaveLayout.addEventListener("click", saveDraftLayout);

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
    els.runnerStatusText.textContent = "本機辨識服務已就緒，可選擇空場開頭 .mp4 上傳";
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
    !window.confirm("目前環境為團隊實機（test），確定要寫入 test 嗎？建議改切回 ui_dev。")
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
  els.runnerStatusText.textContent = `空場建圖並啟動辨識：${file.name}...`;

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
  els.runnerStatusText.textContent = "正在停止辨識...";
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
    state.isFirebaseLive = false;
    renderConnectionStatus();
    renderFloorplan();
  }

  syncAdminUi();

  setInterval(() => {
    renderConnectionStatus();
    if (state.selectedSeatId) renderInspector();
  }, 1000);

  setInterval(() => {
    if (state.mode === "admin") pollRunnerStatus();
  }, 3000);
}

startApp();
