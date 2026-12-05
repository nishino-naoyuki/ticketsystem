(() => {
  "use strict";

  // 本番公開時に全員自動でGoogleスプレッドシートへ接続したい場合は、
  // デプロイしたGASのウェブアプリURLをここに直接入力してください。
  const DEFAULT_GAS_WEBAPP_URL = "";

  // ローカルテストモード用パスコード（初期値: souai58）の SHA-256 ハッシュ
  // ※本番のGAS連携時は、GAS側のスクリプトプロパティ「STAFF_PASSCODE」でサーバー認証されます。
  const LOCAL_PASSCODE_SHA256 = "426788439ffe52ab16fd0974f7a8406f1e1038dba148352dc921a60c34c9ee2d";

  const CONCERT_TITLE = "第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛";
  const CONCERT_DATE = "令和9年5月3日（月・祝）";
  const CONCERT_TIME = "開場 17:00 ／ 開演 18:00";
  const CONCERT_VENUE = "アクロス福岡シンフォニーホール";
  const STORAGE_KEY = "brass_concert_58_attendees_v1";
  const STORAGE_INIT_KEY = "brass_concert_58_init_v1";
  const STORAGE_GAS_URL_KEY = "brass_concert_58_gas_url_v1";
  const SESSION_PASSCODE_KEY = "brass_concert_58_staff_pass";
  const MAX_COMPANIONS = 9;
  const MAX_AUTH_FAILURES = 5;
  const LOCKOUT_MS = 30000;

  // ---------- ユーティリティ ----------
  function randomCode(length) {
    const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    const arr = new Uint8Array(length);
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    let out = "";
    for (let i = 0; i < length; i++) out += chars[arr[i] % chars.length];
    return out;
  }

  function generateGroupCode(existingGroups) {
    let code = "";
    do {
      code = randomCode(4);
    } while (existingGroups.has(`GRP-${code}`));
    return code;
  }

  async function sha256Hex(str) {
    const bytes = new TextEncoder().encode(str);
    const buf = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function maskPersonName(name) {
    const parts = String(name || "").trim().split(/[\s\u3000]+/);
    return parts
      .map((part) => {
        const chars = Array.from(part);
        if (chars.length <= 1) return "〇";
        return chars[0] + "〇".repeat(chars.length - 1);
      })
      .join(" ");
  }

  function formatTimeHM(isoString) {
    if (!isoString) return "—";
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return "—";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function formatDateTimeFull(isoString) {
    if (!isoString) return "";
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${y}/${m}/${day} ${hh}:${mm}`;
  }

  // ---------- デモデータ（ローカルテストモード用・1名＝1レコード） ----------
  function createDemoAttendees() {
    const now = Date.now();
    const created1 = new Date(now - 86400000 * 2).toISOString();
    const created2 = new Date(now - 86400000).toISOString();
    const created3 = new Date(now - 3600000 * 5).toISOString();
    const checked1 = new Date(now - 60000 * 14).toISOString();
    const checked2 = new Date(now - 60000 * 13).toISOString();

    return [
      {
        ticketId: "WB-058-1048-01",
        groupId: "GRP-1048",
        name: "佐藤 健太",
        role: "代表者",
        representativeName: "佐藤 健太",
        relation: "保護者・ご家族",
        status: "used",
        createdAt: created1,
        checkedInAt: checked1,
      },
      {
        ticketId: "WB-058-1048-02",
        groupId: "GRP-1048",
        name: "佐藤 由美",
        role: "同伴者",
        representativeName: "佐藤 健太",
        relation: "保護者・ご家族",
        status: "used",
        createdAt: created1,
        checkedInAt: checked2,
      },
      {
        ticketId: "WB-058-1048-03",
        groupId: "GRP-1048",
        name: "佐藤 翔",
        role: "同伴者",
        representativeName: "佐藤 健太",
        relation: "保護者・ご家族",
        status: "unused",
        createdAt: created1,
        checkedInAt: null,
      },
      {
        ticketId: "WB-058-2091-01",
        groupId: "GRP-2091",
        name: "鈴木 美咲",
        role: "代表者",
        representativeName: "鈴木 美咲",
        relation: "在校生・ご友人",
        status: "unused",
        createdAt: created2,
        checkedInAt: null,
      },
      {
        ticketId: "WB-058-2091-02",
        groupId: "GRP-2091",
        name: "高橋 陽菜",
        role: "同伴者",
        representativeName: "鈴木 美咲",
        relation: "在校生・ご友人",
        status: "unused",
        createdAt: created2,
        checkedInAt: null,
      },
      {
        ticketId: "WB-058-3175-01",
        groupId: "GRP-3175",
        name: "田中 陽子",
        role: "代表者",
        representativeName: "田中 陽子",
        relation: "卒業生（OB・OG）",
        status: "unused",
        createdAt: created3,
        checkedInAt: null,
      },
    ];
  }

  // ---------- データ保存・GAS連携層 ----------
  function loadSavedGasUrl() {
    try {
      const saved = localStorage.getItem(STORAGE_GAS_URL_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      // ignore
    }
    return DEFAULT_GAS_WEBAPP_URL;
  }

  function saveGasUrl(url) {
    try {
      if (url) localStorage.setItem(STORAGE_GAS_URL_KEY, url);
      else localStorage.removeItem(STORAGE_GAS_URL_KEY);
    } catch {
      // ignore
    }
  }

  function loadSessionPasscode() {
    try {
      return sessionStorage.getItem(SESSION_PASSCODE_KEY) || "";
    } catch {
      return "";
    }
  }

  function saveSessionPasscode(pass) {
    try {
      if (pass) sessionStorage.setItem(SESSION_PASSCODE_KEY, pass);
      else sessionStorage.removeItem(SESSION_PASSCODE_KEY);
    } catch {
      // ignore
    }
  }

  const LocalStore = {
    loadAll() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
        if (!localStorage.getItem(STORAGE_INIT_KEY)) {
          const demo = createDemoAttendees();
          this.saveAll(demo);
          localStorage.setItem(STORAGE_INIT_KEY, "1");
          return demo;
        }
      } catch {
        // ignore
      }
      return [];
    },
    saveAll(attendees) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(attendees));
        localStorage.setItem(STORAGE_INIT_KEY, "1");
      } catch {
        // ignore
      }
    },
    resetDemo() {
      const demo = createDemoAttendees();
      this.saveAll(demo);
      return demo;
    },
  };

  const GasApi = {
    async register(gasUrl, attendees) {
      const res = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "register", attendees }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "登録に失敗しました");
      return data;
    },
    async fetchAll(gasUrl, passcode) {
      const res = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "list", passcode }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    },
    async checkIn(gasUrl, ticketId, passcode) {
      const res = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "checkin", ticketId, passcode }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    },
  };

  // ---------- アプリ状態 ----------
  const initialGasUrl = loadSavedGasUrl();
  const state = {
    gasUrl: initialGasUrl,
    // GAS連携時は未認証でローカルに名簿を持たない（個人情報保護）
    attendees: initialGasUrl ? [] : LocalStore.loadAll(),
    staffAuthenticated: false,
    staffPasscode: "",
    authFailureCount: 0,
    authLockedUntil: 0,
    privacyMask: false,

    issuedBatch: [],
    activeIssuedIndex: 0,
    rosterFilter: "all",
    rosterSearch: "",
    lastCheckedId: null,
    cameraRunning: false,
    html5QrCode: null,
    lastScannedRaw: "",
    lastScannedAt: 0,
    toastTimer: null,
  };

  // ---------- DOM要素 ----------
  const els = {
    tabVisitorBtn: document.getElementById("tabVisitorBtn"),
    tabStaffBtn: document.getElementById("tabStaffBtn"),
    visitorView: document.getElementById("visitorView"),
    staffView: document.getElementById("staffView"),

    applyForm: document.getElementById("applyForm"),
    applySubmitBtn: document.getElementById("applySubmitBtn"),
    repNameInput: document.getElementById("repNameInput"),
    repNameError: document.getElementById("repNameError"),
    companionsList: document.getElementById("companionsList"),
    addCompanionBtn: document.getElementById("addCompanionBtn"),
    liveCountBadge: document.getElementById("liveCountBadge"),
    relationSelect: document.getElementById("relationSelect"),

    issuedTicketCard: document.getElementById("issuedTicketCard"),
    ticketPlaceholder: document.getElementById("ticketPlaceholder"),
    issuedTicketContent: document.getElementById("issuedTicketContent"),
    issuedPersonTabsWrap: document.getElementById("issuedPersonTabsWrap"),
    issuedPersonTabs: document.getElementById("issuedPersonTabs"),
    activeTicketRole: document.getElementById("activeTicketRole"),
    activeTicketName: document.getElementById("activeTicketName"),
    activeTicketGroupMeta: document.getElementById("activeTicketGroupMeta"),
    activeTicketRelation: document.getElementById("activeTicketRelation"),
    visitorQrCanvasWrap: document.getElementById("visitorQrCanvasWrap"),
    activeTicketId: document.getElementById("activeTicketId"),
    saveCurrentQrBtn: document.getElementById("saveCurrentQrBtn"),
    saveCurrentQrLabel: document.getElementById("saveCurrentQrLabel"),
    saveAllQrBtn: document.getElementById("saveAllQrBtn"),
    resetFormBtn: document.getElementById("resetFormBtn"),

    staffAuthGate: document.getElementById("staffAuthGate"),
    staffAuthForm: document.getElementById("staffAuthForm"),
    staffPasscodeInput: document.getElementById("staffPasscodeInput"),
    staffAuthError: document.getElementById("staffAuthError"),
    staffAuthSubmitBtn: document.getElementById("staffAuthSubmitBtn"),
    staffDashboardContent: document.getElementById("staffDashboardContent"),

    syncStatusDot: document.getElementById("syncStatusDot"),
    syncStatusText: document.getElementById("syncStatusText"),
    togglePrivacyMaskBtn: document.getElementById("togglePrivacyMaskBtn"),
    syncRefreshBtn: document.getElementById("syncRefreshBtn"),
    openGasConfigBtn: document.getElementById("openGasConfigBtn"),
    staffLockBtn: document.getElementById("staffLockBtn"),

    kpiTotalTickets: document.getElementById("kpiTotalTickets"),
    kpiTotalGroups: document.getElementById("kpiTotalGroups"),
    kpiCheckedIn: document.getElementById("kpiCheckedIn"),
    kpiRemaining: document.getElementById("kpiRemaining"),
    kpiRate: document.getElementById("kpiRate"),
    kpiProgressFill: document.getElementById("kpiProgressFill"),

    cameraStatusBadge: document.getElementById("cameraStatusBadge"),
    scannerIdleOverlay: document.getElementById("scannerIdleOverlay"),
    toggleCameraBtn: document.getElementById("toggleCameraBtn"),
    qrFileInput: document.getElementById("qrFileInput"),
    manualScanForm: document.getElementById("manualScanForm"),
    manualTicketIdInput: document.getElementById("manualTicketIdInput"),
    scanResultBox: document.getElementById("scanResultBox"),
    scanResultTitle: document.getElementById("scanResultTitle"),
    scanResultDetail: document.getElementById("scanResultDetail"),

    exportCsvBtn: document.getElementById("exportCsvBtn"),
    resetDemoBtn: document.getElementById("resetDemoBtn"),
    rosterSearchInput: document.getElementById("rosterSearchInput"),
    rosterTabs: document.querySelectorAll(".roster-tab"),
    rosterTableBody: document.getElementById("rosterTableBody"),

    gasConfigModal: document.getElementById("gasConfigModal"),
    gasConfigForm: document.getElementById("gasConfigForm"),
    gasUrlInput: document.getElementById("gasUrlInput"),
    closeGasModalBtn: document.getElementById("closeGasModalBtn"),
    cancelGasModalBtn: document.getElementById("cancelGasModalBtn"),

    ticketImageModal: document.getElementById("ticketImageModal"),
    ticketImagePreviewEl: document.getElementById("ticketImagePreviewEl"),
    closeTicketImageModalBtn: document.getElementById("closeTicketImageModalBtn"),
    shareTicketImageBtn: document.getElementById("shareTicketImageBtn"),
    directDownloadTicketBtn: document.getElementById("directDownloadTicketBtn"),

    toast: document.getElementById("toast"),
  };

  // ---------- トースト ----------
  function showToast(msg) {
    clearTimeout(state.toastTimer);
    els.toast.textContent = msg;
    els.toast.hidden = false;
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 3200);
  }

  // ---------- QRコード生成 ----------
  function buildQrCanvas(text, targetSize = 220) {
    if (typeof window.qrcode !== "function") return null;
    window.qrcode.stringToBytes = (str) => Array.from(new TextEncoder().encode(str));

    const qr = window.qrcode(0, "M");
    qr.addData(text, "Byte");
    qr.make();

    const count = qr.getModuleCount();
    const quiet = 3;
    const total = count + quiet * 2;
    const scale = Math.max(3, Math.floor(targetSize / total));
    const actualSize = total * scale;

    const canvas = document.createElement("canvas");
    canvas.width = actualSize;
    canvas.height = actualSize;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, actualSize, actualSize);
    ctx.fillStyle = "#0b162c";

    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return canvas;
  }

  // ---------- 運営パスコード認証 ----------
  function renderStaffGateState() {
    els.staffAuthGate.hidden = state.staffAuthenticated;
    els.staffDashboardContent.hidden = !state.staffAuthenticated;

    if (!state.staffAuthenticated) {
      // 未認証時は名簿DOMを完全に空にする
      els.rosterTableBody.innerHTML = "";
      els.scanResultBox.hidden = true;
    } else {
      updateSyncBarUI();
      renderStaffDashboard();
    }
  }

  async function verifyAndUnlockStaff(passcode, { silent = false } = {}) {
    const now = Date.now();
    if (now < state.authLockedUntil) {
      const waitSec = Math.ceil((state.authLockedUntil - now) / 1000);
      showAuthError(`連続して誤った入力があったためロック中です（あと ${waitSec} 秒）。`);
      return false;
    }

    const trimmed = String(passcode || "").trim();
    if (!trimmed) {
      showAuthError("運営パスコードを入力してください。");
      return false;
    }

    els.staffAuthSubmitBtn.disabled = true;
    els.staffAuthSubmitBtn.textContent = "認証中...";

    try {
      if (state.gasUrl) {
        // GAS連携時: サーバー側でパスコードを検証して名簿を取得
        const res = await GasApi.fetchAll(state.gasUrl, trimmed);
        if (!res.ok) {
          handleAuthFailure(res.error || "パスコードが正しくありません。");
          return false;
        }
        state.attendees = res.attendees || [];
      } else {
        // ローカルモード時: SHA-256ハッシュ照合
        const hash = await sha256Hex(trimmed);
        if (hash !== LOCAL_PASSCODE_SHA256) {
          handleAuthFailure("パスコードが正しくありません。");
          return false;
        }
        state.attendees = LocalStore.loadAll();
      }

      state.staffAuthenticated = true;
      state.staffPasscode = trimmed;
      state.authFailureCount = 0;
      state.authLockedUntil = 0;
      saveSessionPasscode(trimmed);
      els.staffPasscodeInput.value = "";
      els.staffAuthError.hidden = true;
      renderStaffGateState();
      if (!silent) showToast("運営画面のロックを解除しました。");
      return true;
    } catch (err) {
      showAuthError(`認証通信エラー: ${err.message}`);
      return false;
    } finally {
      els.staffAuthSubmitBtn.disabled = false;
      els.staffAuthSubmitBtn.textContent = "ロックを解除して受付画面を開く";
    }
  }

  function handleAuthFailure(message) {
    state.authFailureCount += 1;
    if (state.authFailureCount >= MAX_AUTH_FAILURES) {
      state.authLockedUntil = Date.now() + LOCKOUT_MS;
      state.authFailureCount = 0;
      showAuthError("パスコードを5回連続で間違えたため、30秒間ロックしました。");
    } else {
      const left = MAX_AUTH_FAILURES - state.authFailureCount;
      showAuthError(`${message}（残り試行回数: ${left}回）`);
    }
  }

  function showAuthError(msg) {
    els.staffAuthError.textContent = msg;
    els.staffAuthError.hidden = false;
    els.staffPasscodeInput.focus();
  }

  async function lockStaffScreen() {
    if (state.cameraRunning) {
      await stopCameraScanner();
    }
    state.staffAuthenticated = false;
    state.staffPasscode = "";
    saveSessionPasscode("");
    if (state.gasUrl) {
      state.attendees = [];
    }
    renderStaffGateState();
    showToast("運営画面をロックしました。");
  }

  // ---------- 連携ステータス表示 ----------
  function updateSyncBarUI() {
    const connected = Boolean(state.gasUrl);
    els.syncStatusDot.classList.toggle("is-connected", connected);
    els.syncStatusText.textContent = connected
      ? "Googleスプレッドシート連携中（パスコード認証済）"
      : "ローカル保存モード（テスト用）";
    els.syncRefreshBtn.hidden = !connected;
    els.resetDemoBtn.hidden = connected;
  }

  async function syncFromGoogleSheets({ silent = false } = {}) {
    if (!state.gasUrl || !state.staffAuthenticated) return;
    try {
      if (!silent) showToast("スプレッドシートから最新名簿を取得しています...");
      const res = await GasApi.fetchAll(state.gasUrl, state.staffPasscode);
      if (!res.ok) {
        if (res.code === "UNAUTHORIZED") {
          await lockStaffScreen();
          showToast("パスコードが変更されたためロックしました。再認証してください。");
          return;
        }
        throw new Error(res.error || "取得に失敗しました");
      }
      state.attendees = res.attendees || [];
      renderStaffDashboard();
      if (!silent) showToast(`スプレッドシートと同期しました（全${state.attendees.length}名）`);
    } catch (err) {
      showToast(`スプレッドシートの取得に失敗しました: ${err.message}`);
    }
  }

  // ---------- 画面モード切替 ----------
  async function switchMode(mode) {
    const isStaff = mode === "staff";
    els.visitorView.hidden = isStaff;
    els.staffView.hidden = !isStaff;

    els.tabVisitorBtn.classList.toggle("is-active", !isStaff);
    els.tabVisitorBtn.setAttribute("aria-selected", String(!isStaff));
    els.tabStaffBtn.classList.toggle("is-active", isStaff);
    els.tabStaffBtn.setAttribute("aria-selected", String(isStaff));

    if (!isStaff && state.cameraRunning) {
      await stopCameraScanner();
    }
    if (isStaff) {
      renderStaffGateState();
      if (!state.staffAuthenticated) {
        requestAnimationFrame(() => els.staffPasscodeInput.focus());
      } else if (state.gasUrl) {
        syncFromGoogleSheets({ silent: true });
      }
    }
  }

  // ---------- 来場者フォーム：同伴者行の管理 ----------
  function addCompanionField(initialValue = "") {
    const currentRows = els.companionsList.querySelectorAll(".companion-row").length;
    if (currentRows >= MAX_COMPANIONS) {
      showToast(`同伴者は最大${MAX_COMPANIONS}名まで追加できます。`);
      return;
    }

    const row = document.createElement("div");
    row.className = "companion-row";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "form-input companion-input";
    input.placeholder = `同伴者 ${currentRows + 1} の氏名（任意）`;
    input.maxLength = 40;
    input.value = initialValue;
    input.addEventListener("input", updateLiveCount);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-companion-btn";
    removeBtn.setAttribute("aria-label", "この同伴者欄を削除");
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      row.remove();
      refreshCompanionPlaceholders();
      updateLiveCount();
    });

    row.appendChild(input);
    row.appendChild(removeBtn);
    els.companionsList.appendChild(row);
    updateLiveCount();
  }

  function refreshCompanionPlaceholders() {
    const inputs = els.companionsList.querySelectorAll(".companion-input");
    inputs.forEach((inp, idx) => {
      inp.placeholder = `同伴者 ${idx + 1} の氏名（任意）`;
    });
  }

  function getFormNames() {
    const rep = els.repNameInput.value.trim();
    const companions = Array.from(els.companionsList.querySelectorAll(".companion-input"))
      .map((inp) => inp.value.trim())
      .filter((v) => v.length > 0);
    return { rep, companions };
  }

  function updateLiveCount() {
    const { rep, companions } = getFormNames();
    const total = Math.max(1, (rep ? 1 : 0) + companions.length);
    els.liveCountBadge.textContent = `計 ${total} 名（個別QR ${total}枚）`;
  }

  // ---------- 個別チケット発行 ----------
  async function handleApplySubmit(e) {
    e.preventDefault();
    const { rep, companions } = getFormNames();

    if (!rep) {
      els.repNameInput.classList.add("is-invalid");
      els.repNameError.textContent = "代表者氏名を入力してください。";
      els.repNameError.hidden = false;
      els.repNameInput.focus();
      return;
    }

    els.repNameInput.classList.remove("is-invalid");
    els.repNameError.hidden = true;

    const existingGroups = new Set(state.attendees.map((a) => a.groupId));
    const groupCode = generateGroupCode(existingGroups);
    const groupId = `GRP-${groupCode}`;
    const relation = els.relationSelect.value;
    const nowIso = new Date().toISOString();

    const members = [
      { name: rep, role: "代表者" },
      ...companions.map((name) => ({ name, role: "同伴者" })),
    ];

    const newRecords = members.map((m, idx) => ({
      ticketId: `WB-058-${groupCode}-${String(idx + 1).padStart(2, "0")}`,
      groupId,
      name: m.name,
      role: m.role,
      representativeName: rep,
      relation,
      status: "unused",
      createdAt: nowIso,
      checkedInAt: null,
    }));

    els.applySubmitBtn.disabled = true;
    els.applySubmitBtn.textContent = "発行中...";

    try {
      if (state.gasUrl) {
        await GasApi.register(state.gasUrl, newRecords);
        // GAS連携時は来場者ブラウザのlocalStorageに個人情報を残さない
        if (state.staffAuthenticated) {
          state.attendees = [...newRecords, ...state.attendees];
        }
      } else {
        state.attendees = [...newRecords, ...state.attendees];
        LocalStore.saveAll(state.attendees);
      }

      state.issuedBatch = newRecords;
      state.activeIssuedIndex = 0;
      renderIssuedBatch();
      if (window.innerWidth <= 920 && els.issuedTicketCard) {
        requestAnimationFrame(() => {
          els.issuedTicketCard.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
      showToast(
        state.gasUrl
          ? `個別QRチケット（${newRecords.length}名分）を発行し、スプレッドシートへ登録しました。`
          : `個別QRチケット（${newRecords.length}名分）を発行しました。`
      );
    } catch (err) {
      showToast(`スプレッドシートへの登録に失敗しました: ${err.message}`);
    } finally {
      els.applySubmitBtn.disabled = false;
      els.applySubmitBtn.textContent = "個別QRチケットを発行する";
    }
  }

  function renderIssuedBatch() {
    const batch = state.issuedBatch;
    if (!batch || batch.length === 0) {
      els.ticketPlaceholder.hidden = false;
      els.issuedTicketContent.hidden = true;
      return;
    }

    els.ticketPlaceholder.hidden = true;
    els.issuedTicketContent.hidden = false;

    const isMultiple = batch.length > 1;
    els.issuedPersonTabsWrap.hidden = !isMultiple;
    els.saveAllQrBtn.hidden = !isMultiple;

    if (isMultiple) {
      els.issuedPersonTabs.innerHTML = "";
      batch.forEach((person, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "person-tab";
        if (idx === state.activeIssuedIndex) btn.classList.add("is-active");
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", String(idx === state.activeIssuedIndex));
        btn.textContent = `${idx + 1}. ${person.name}`;
        btn.addEventListener("click", () => {
          state.activeIssuedIndex = idx;
          renderIssuedBatch();
        });
        els.issuedPersonTabs.appendChild(btn);
      });
    }

    const active = batch[state.activeIssuedIndex];
    els.activeTicketRole.textContent = active.role;
    els.activeTicketName.textContent = active.name;
    els.activeTicketGroupMeta.textContent = isMultiple
      ? `申込グループ: ${active.representativeName} 様（全${batch.length}名中 ${state.activeIssuedIndex + 1}人目）`
      : `個別入場チケット`;
    if (els.activeTicketRelation) {
      els.activeTicketRelation.textContent = active.relation || "一般のお客様";
    }
    els.activeTicketId.textContent = active.ticketId;
    els.saveCurrentQrLabel.textContent = `${active.name} 様のデジタルチケット画像を保存`;

    els.visitorQrCanvasWrap.innerHTML = "";
    const qrCanvas = buildQrCanvas(active.ticketId, 220);
    if (qrCanvas) {
      els.visitorQrCanvasWrap.appendChild(qrCanvas);
    }
  }

  // ---------- 個別デジタルチケットを厳かなクラシックPNG画像として生成 ----------
  let currentPreviewRecord = null;
  let currentPreviewDataUrl = "";

  function isTouchOrMobile() {
    return window.innerWidth <= 920 || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
  }

  function buildTicketPngDataUrl(record) {
    const qrCanvas = buildQrCanvas(record.ticketId, 280);
    if (!qrCanvas) return null;

    const width = 680;
    const height = 920;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#fdfbf7";
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = "#b89246";
    ctx.lineWidth = 4;
    ctx.strokeRect(14, 14, width - 28, height - 28);

    ctx.fillStyle = "#0b162c";
    ctx.fillRect(16, 16, width - 32, 138);
    ctx.fillStyle = "#b89246";
    ctx.fillRect(16, 154, width - 32, 4);

    ctx.textAlign = "center";
    ctx.fillStyle = "#dbc07c";
    ctx.font = "600 15px Georgia, serif";
    ctx.fillText("OFFICIAL CONCERT TICKET — ADMIT ONE", width / 2, 50);

    ctx.fillStyle = "#fdfbf7";
    ctx.font = "700 22px 'Shippori Mincho', serif";
    ctx.fillText(CONCERT_TITLE, width / 2, 94);

    ctx.fillStyle = "#d5dfec";
    ctx.font = "400 14px 'Zen Kaku Gothic New', sans-serif";
    ctx.fillText("THE 58TH ANNUAL REGULAR CONCERT — SOUAI", width / 2, 128);

    ctx.fillStyle = "#8c6c2b";
    ctx.font = "700 14px 'Zen Kaku Gothic New', sans-serif";
    ctx.fillText(`ご来場者様（${record.role}）`, width / 2, 200);

    ctx.fillStyle = "#0b162c";
    ctx.font = "700 34px 'Shippori Mincho', serif";
    ctx.fillText(`${record.name} 様`, width / 2, 248);

    ctx.strokeStyle = "#b89246";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(140, 266);
    ctx.lineTo(width - 140, 266);
    ctx.stroke();

    ctx.fillStyle = "#f8f3e6";
    ctx.fillRect(54, 294, width - 108, 224);
    ctx.strokeStyle = "#b89246";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(54, 294, width - 108, 224);

    ctx.textAlign = "left";
    const drawInfoRow = (label, value, x, y) => {
      ctx.fillStyle = "#7f8999";
      ctx.font = "700 13px 'Zen Kaku Gothic New', sans-serif";
      ctx.fillText(label, x, y);
      ctx.fillStyle = "#0b162c";
      ctx.font = "700 20px 'Shippori Mincho', serif";
      ctx.fillText(value, x, y + 28);
    };

    drawInfoRow("開催日 / DATE", CONCERT_DATE, 84, 330);
    drawInfoRow("時間 / TIME", CONCERT_TIME, 370, 330);
    drawInfoRow("会場 / VENUE", CONCERT_VENUE, 84, 404);
    drawInfoRow("ご来場区分", `${record.relation || "一般のお客様"}（1名様・個別券）`, 84, 474);

    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = "#c9b896";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(32, 560);
    ctx.lineTo(width - 32, 560);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "#f8f3e6";
    ctx.fillRect(16, 562, width - 32, height - 578);

    ctx.textAlign = "left";
    ctx.fillStyle = "#8c6c2b";
    ctx.font = "700 14px Georgia, serif";
    ctx.fillText("RECEPTION STUB / 受付半券", 54, 616);

    ctx.fillStyle = "#515d70";
    ctx.font = "700 14px 'Zen Kaku Gothic New', sans-serif";
    ctx.fillText("TICKET ID", 54, 666);

    ctx.fillStyle = "#0b162c";
    ctx.font = "700 24px monospace";
    ctx.fillText(record.ticketId, 54, 698);

    ctx.fillStyle = "#515d70";
    ctx.font = "400 14px 'Zen Kaku Gothic New', sans-serif";
    ctx.fillText("当日受付にて右側のQRコードを", 54, 756);
    ctx.fillText("ご提示ください。", 54, 780);
    ctx.fillStyle = "#7f8999";
    ctx.font = "400 13px 'Zen Kaku Gothic New', sans-serif";
    ctx.fillText("※ お一人様1回限り有効（再入場不可）", 54, 822);

    const qrBoxSize = 248;
    const qrBoxX = width - 54 - qrBoxSize;
    const qrBoxY = 602;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize);
    ctx.strokeStyle = "#b89246";
    ctx.lineWidth = 2;
    ctx.strokeRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize);
    ctx.drawImage(qrCanvas, qrBoxX + 14, qrBoxY + 14, qrBoxSize - 28, qrBoxSize - 28);

    return canvas.toDataURL("image/png");
  }

  function triggerPngDownload(dataUrl, record) {
    const safeName = record.name.replace(/[\s/\\:*?"<>|]+/g, "_");
    const link = document.createElement("a");
    link.download = `souai58_ticket_${record.ticketId}_${safeName}.png`;
    link.href = dataUrl;
    link.click();
  }

  function downloadSingleTicketImage(record) {
    const dataUrl = buildTicketPngDataUrl(record);
    if (!dataUrl) return;
    triggerPngDownload(dataUrl, record);
  }

  async function openTicketImageModal(record) {
    const dataUrl = buildTicketPngDataUrl(record);
    if (!dataUrl) {
      showToast("チケット画像の生成に失敗しました。");
      return;
    }
    currentPreviewRecord = record;
    currentPreviewDataUrl = dataUrl;
    els.ticketImagePreviewEl.src = dataUrl;

    // Web Share API（写真に保存 / LINE送信）に対応していればボタン表示
    let canShareFiles = false;
    try {
      if (navigator.share && navigator.canShare) {
        const blob = await (await fetch(dataUrl)).blob();
        const file = new File([blob], `ticket_${record.ticketId}.png`, { type: "image/png" });
        canShareFiles = navigator.canShare({ files: [file] });
      }
    } catch {
      canShareFiles = false;
    }
    els.shareTicketImageBtn.hidden = !canShareFiles;
    els.ticketImageModal.hidden = false;
  }

  function closeTicketImageModal() {
    els.ticketImageModal.hidden = true;
  }

  async function shareCurrentTicketImage() {
    if (!currentPreviewRecord || !currentPreviewDataUrl) return;
    try {
      const blob = await (await fetch(currentPreviewDataUrl)).blob();
      const safeName = currentPreviewRecord.name.replace(/[\s/\\:*?"<>|]+/g, "_");
      const file = new File([blob], `souai58_ticket_${currentPreviewRecord.ticketId}_${safeName}.png`, {
        type: "image/png",
      });
      await navigator.share({
        title: `${CONCERT_TITLE} デジタルチケット`,
        text: `${currentPreviewRecord.name} 様の入場チケット（${currentPreviewRecord.ticketId}）`,
        files: [file],
      });
    } catch (err) {
      if (err && err.name !== "AbortError") {
        showToast("共有を開けませんでした。画像を長押しして保存してください。");
      }
    }
  }

  // ---------- 運営画面：個別累計KPI・名簿の描画 ----------
  function renderStaffDashboard() {
    if (!state.staffAuthenticated) return;

    const total = state.attendees.length;
    const checkedIn = state.attendees.filter((a) => a.status === "used").length;
    const remaining = total - checkedIn;
    const rate = total > 0 ? Math.round((checkedIn / total) * 100) : 0;
    const uniqueGroups = new Set(state.attendees.map((a) => a.groupId)).size;

    els.kpiTotalTickets.textContent = String(total);
    els.kpiTotalGroups.textContent = `${uniqueGroups}組の申込`;
    els.kpiCheckedIn.textContent = String(checkedIn);
    els.kpiRemaining.textContent = String(remaining);
    els.kpiRate.textContent = String(rate);
    els.kpiProgressFill.style.width = `${rate}%`;

    renderRosterTable();
  }

  function displayNameForStaff(rawName) {
    return state.privacyMask ? maskPersonName(rawName) : rawName;
  }

  function renderRosterTable() {
    if (!state.staffAuthenticated) return;
    const query = state.rosterSearch.trim().toLowerCase();

    const filtered = state.attendees.filter((a) => {
      if (state.rosterFilter !== "all" && a.status !== state.rosterFilter) return false;
      if (!query) return true;
      return (
        a.name.toLowerCase().includes(query) ||
        a.representativeName.toLowerCase().includes(query) ||
        a.ticketId.toLowerCase().includes(query) ||
        (a.relation || "").toLowerCase().includes(query)
      );
    });

    els.rosterTableBody.innerHTML = "";

    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "roster-empty";
      td.textContent = "条件に一致する来場者データはありません。";
      tr.appendChild(td);
      els.rosterTableBody.appendChild(tr);
      return;
    }

    for (const person of filtered) {
      const tr = document.createElement("tr");
      if (person.ticketId === state.lastCheckedId) tr.classList.add("is-just-checked");

      const nameTd = document.createElement("td");
      const nameDiv = document.createElement("div");
      nameDiv.className = "roster-person-name";
      nameDiv.textContent = `${displayNameForStaff(person.name)} 様`;
      nameTd.appendChild(nameDiv);

      const idSpan = document.createElement("span");
      idSpan.className = "roster-ticket-id";
      idSpan.textContent = person.ticketId;
      nameTd.appendChild(idSpan);
      tr.appendChild(nameTd);

      const roleTd = document.createElement("td");
      const rolePill = document.createElement("span");
      rolePill.className = `roster-role-pill ${person.role === "代表者" ? "is-rep" : ""}`;
      rolePill.textContent = person.role;
      roleTd.appendChild(rolePill);

      const groupSub = document.createElement("div");
      groupSub.className = "roster-group-sub";
      groupSub.textContent =
        person.role === "代表者"
          ? person.relation || "一般のお客様"
          : `代表: ${displayNameForStaff(person.representativeName)} 様`;
      roleTd.appendChild(groupSub);
      tr.appendChild(roleTd);

      const statusTd = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `status-badge ${person.status === "used" ? "is-used" : "is-unused"}`;
      badge.textContent = person.status === "used" ? "入場済" : "未入場";
      statusTd.appendChild(badge);
      tr.appendChild(statusTd);

      const timeTd = document.createElement("td");
      timeTd.textContent = formatTimeHM(person.checkedInAt);
      tr.appendChild(timeTd);

      const actionTd = document.createElement("td");
      if (person.status === "unused") {
        const manualBtn = document.createElement("button");
        manualBtn.type = "button";
        manualBtn.className = "btn btn-classic-outline btn-sm";
        manualBtn.textContent = "個別受付";
        manualBtn.addEventListener("click", () => {
          processCheckIn(person.ticketId);
        });
        actionTd.appendChild(manualBtn);
      } else {
        const doneSpan = document.createElement("span");
        doneSpan.style.fontSize = "0.75rem";
        doneSpan.style.color = "var(--ink-muted)";
        doneSpan.textContent = "受付完了";
        actionTd.appendChild(doneSpan);
      }
      tr.appendChild(actionTd);

      els.rosterTableBody.appendChild(tr);
    }
  }

  // ---------- 個別チェックイン照合（1回限り読み取り・二重入場防止） ----------
  async function processCheckIn(rawText) {
    if (!state.staffAuthenticated) return;
    const ticketId = String(rawText || "").trim().toUpperCase();
    if (!ticketId) return;

    if (state.gasUrl) {
      try {
        const res = await GasApi.checkIn(state.gasUrl, ticketId, state.staffPasscode);
        if (res.code === "UNAUTHORIZED") {
          await lockStaffScreen();
          showToast("認証が無効になりました。再度パスコードを入力してください。");
          return;
        }
        if (res.ok && res.code === "CHECKED_IN") {
          const att = res.attendee;
          state.lastCheckedId = att.ticketId;
          showScanResult(
            "success",
            `✓ 入場OK：${displayNameForStaff(att.name)} 様（1名受付完了）`,
            `役割: ${att.role}（代表: ${displayNameForStaff(att.representativeName)} 様） / ID: ${att.ticketId}`
          );
          await syncFromGoogleSheets({ silent: true });
          return;
        }
        if (res.code === "ALREADY_USED") {
          const att = res.attendee;
          showScanResult(
            "duplicate",
            "⚠ このQRコードは既に使用済みです",
            `${displayNameForStaff(att.name)} 様（ID: ${att.ticketId}）は ${formatTimeHM(res.checkedInAt)} に受付済みのため、再入場できません。`
          );
          return;
        }
        showScanResult(
          "error",
          "✕ 無効なQRコードです",
          `チケットID「${ticketId}」はスプレッドシートの名簿に登録されていません。`
        );
      } catch (err) {
        showScanResult("error", "✕ 通信エラー", `スプレッドシートとの照合に失敗しました: ${err.message}`);
      }
      return;
    }

    const target = state.attendees.find((a) => a.ticketId.toUpperCase() === ticketId);

    if (!target) {
      showScanResult(
        "error",
        "✕ 無効なQRコードです",
        `チケットID「${ticketId}」は名簿に登録されていません。`
      );
      return;
    }

    if (target.status === "used") {
      showScanResult(
        "duplicate",
        "⚠ このQRコードは既に使用済みです",
        `${displayNameForStaff(target.name)} 様（ID: ${target.ticketId}）は ${formatTimeHM(target.checkedInAt)} に受付済みのため、再入場できません。`
      );
      return;
    }

    target.status = "used";
    target.checkedInAt = new Date().toISOString();
    state.lastCheckedId = target.ticketId;
    LocalStore.saveAll(state.attendees);

    showScanResult(
      "success",
      `✓ 入場OK：${displayNameForStaff(target.name)} 様（1名受付完了）`,
      `役割: ${target.role}（代表: ${displayNameForStaff(target.representativeName)} 様） / ID: ${target.ticketId}`
    );

    renderStaffDashboard();
  }

  function showScanResult(type, title, detail) {
    els.scanResultBox.className = `scan-result-box is-${type}`;
    els.scanResultTitle.textContent = title;
    els.scanResultDetail.textContent = detail;
    els.scanResultBox.hidden = false;
  }

  // ---------- カメラ＆画像QRスキャナー ----------
  function ensureScannerInstance() {
    if (!state.html5QrCode && typeof window.Html5Qrcode === "function") {
      state.html5QrCode = new window.Html5Qrcode("qrReaderElement");
    }
    return state.html5QrCode;
  }

  async function startCameraScanner() {
    if (!window.isSecureContext) {
      showScanResult(
        "error",
        "✕ カメラ起動には HTTPS 環境が必要です",
        "スマホでカメラを使う場合は、GitHub Pages や Netlify などの HTTPS URL で公開してアクセスしてください（「保存QR画像を読取」は現在のまま利用できます）。"
      );
      return;
    }

    const scanner = ensureScannerInstance();
    if (!scanner) {
      showToast("QRスキャナーライブラリを読み込めませんでした。");
      return;
    }

    const config = {
      fps: 10,
      qrbox: (vw, vh) => {
        const size = Math.min(220, Math.max(150, Math.floor(Math.min(vw, vh) * 0.72)));
        return { width: size, height: size };
      },
      aspectRatio: 1.0,
    };

    const onDecode = (decodedText) => {
      const now = Date.now();
      if (decodedText === state.lastScannedRaw && now - state.lastScannedAt < 2500) {
        return;
      }
      state.lastScannedRaw = decodedText;
      state.lastScannedAt = now;
      processCheckIn(decodedText);
    };

    try {
      els.scannerIdleOverlay.hidden = true;
      try {
        await scanner.start({ facingMode: "environment" }, config, onDecode, () => {});
      } catch {
        // 背面カメラ指定に失敗した場合は利用可能なカメラ一覧から起動
        const cameras = await window.Html5Qrcode.getCameras();
        if (!cameras || cameras.length === 0) throw new Error("NO_CAMERA");
        const preferred = cameras[cameras.length - 1];
        await scanner.start(preferred.id, config, onDecode, () => {});
      }
      state.cameraRunning = true;
      els.toggleCameraBtn.textContent = "カメラを停止";
      els.cameraStatusBadge.textContent = "スキャン中";
      els.cameraStatusBadge.classList.add("is-live");
    } catch {
      els.scannerIdleOverlay.hidden = false;
      showToast("カメラを起動できませんでした。ブラウザのカメラ権限を許可してください。");
    }
  }

  async function stopCameraScanner() {
    if (state.html5QrCode && state.cameraRunning) {
      try {
        await state.html5QrCode.stop();
      } catch {
        // ignore
      }
    }
    state.cameraRunning = false;
    els.scannerIdleOverlay.hidden = false;
    els.toggleCameraBtn.textContent = "カメラを起動";
    els.cameraStatusBadge.textContent = "待機中";
    els.cameraStatusBadge.classList.remove("is-live");
  }

  async function handleQrImageFile(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    const scanner = ensureScannerInstance();
    if (!scanner) {
      showToast("QRスキャナーライブラリが利用できません。");
      return;
    }

    if (state.cameraRunning) {
      await stopCameraScanner();
    }

    try {
      const decodedText = await scanner.scanFile(file, false);
      processCheckIn(decodedText);
    } catch {
      showScanResult(
        "error",
        "✕ 画像からQRコードを読み取れませんでした",
        "鮮明なQRコード画像を選択して再度お試しください。"
      );
    } finally {
      els.qrFileInput.value = "";
    }
  }

  // ---------- CSV出力 ----------
  function exportRosterCsv() {
    if (!state.staffAuthenticated) return;
    const header = [
      "チケットID",
      "グループID",
      "来場者氏名",
      "役割",
      "代表者氏名",
      "ご来場区分",
      "ステータス",
      "申込日時",
      "入場日時",
    ];
    const rows = state.attendees.map((a) => [
      a.ticketId,
      a.groupId,
      a.name,
      a.role,
      a.representativeName,
      a.relation || "",
      a.status === "used" ? "入場済" : "未入場",
      formatDateTimeFull(a.createdAt),
      formatDateTimeFull(a.checkedInAt),
    ]);

    const escapeCsv = (val) => `"${String(val).replace(/"/g, '""')}"`;
    const csvContent =
      "\uFEFF" + [header, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\r\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "souai58_individual_roster.csv";
    link.click();
    URL.revokeObjectURL(url);

    showToast("個別来場者名簿をCSVファイルで出力しました（取り扱い注意）。");
  }

  // ---------- Googleスプレッドシート設定モーダル ----------
  function openGasConfigModal() {
    els.gasUrlInput.value = state.gasUrl || "";
    els.gasConfigModal.hidden = false;
    els.gasUrlInput.focus();
  }

  function closeGasConfigModal() {
    els.gasConfigModal.hidden = true;
  }

  async function handleGasConfigSubmit(e) {
    e.preventDefault();
    const url = els.gasUrlInput.value.trim();
    state.gasUrl = url;
    saveGasUrl(url);
    closeGasConfigModal();
    updateSyncBarUI();

    if (url) {
      await syncFromGoogleSheets();
    } else {
      state.attendees = LocalStore.loadAll();
      renderStaffDashboard();
      showToast("ローカル保存モード（テスト用）に切り替えました。");
    }
  }

  // ---------- イベント登録 ----------
  els.tabVisitorBtn.addEventListener("click", () => switchMode("visitor"));
  els.tabStaffBtn.addEventListener("click", () => switchMode("staff"));

  els.staffAuthForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    await verifyAndUnlockStaff(els.staffPasscodeInput.value);
  });

  els.staffLockBtn.addEventListener("click", lockStaffScreen);

  els.togglePrivacyMaskBtn.addEventListener("click", () => {
    state.privacyMask = !state.privacyMask;
    els.togglePrivacyMaskBtn.textContent = `氏名マスク：${state.privacyMask ? "ON" : "OFF"}`;
    els.togglePrivacyMaskBtn.setAttribute("aria-pressed", String(state.privacyMask));
    renderRosterTable();
  });

  els.repNameInput.addEventListener("input", () => {
    if (els.repNameInput.value.trim()) {
      els.repNameInput.classList.remove("is-invalid");
      els.repNameError.hidden = true;
    }
    updateLiveCount();
  });

  els.addCompanionBtn.addEventListener("click", () => addCompanionField(""));
  els.applyForm.addEventListener("submit", handleApplySubmit);

  els.saveCurrentQrBtn.addEventListener("click", () => {
    const active = state.issuedBatch[state.activeIssuedIndex];
    if (!active) return;
    if (isTouchOrMobile()) {
      openTicketImageModal(active);
    } else {
      downloadSingleTicketImage(active);
      showToast(`${active.name} 様のデジタルチケット画像を保存しました。`);
    }
  });

  els.closeTicketImageModalBtn.addEventListener("click", closeTicketImageModal);
  els.ticketImageModal.addEventListener("click", (e) => {
    if (e.target === els.ticketImageModal) closeTicketImageModal();
  });
  els.shareTicketImageBtn.addEventListener("click", shareCurrentTicketImage);
  els.directDownloadTicketBtn.addEventListener("click", () => {
    if (!currentPreviewRecord || !currentPreviewDataUrl) return;
    triggerPngDownload(currentPreviewDataUrl, currentPreviewRecord);
    showToast(`${currentPreviewRecord.name} 様のチケット画像をダウンロードしました。`);
  });

  els.saveAllQrBtn.addEventListener("click", () => {
    if (state.issuedBatch.length === 0) return;
    state.issuedBatch.forEach((rec, idx) => {
      setTimeout(() => downloadSingleTicketImage(rec), idx * 250);
    });
    showToast(`全員分（${state.issuedBatch.length}枚）のQR画像を保存しています...`);
  });

  els.resetFormBtn.addEventListener("click", () => {
    els.applyForm.reset();
    els.companionsList.innerHTML = "";
    addCompanionField("");
    state.issuedBatch = [];
    state.activeIssuedIndex = 0;
    renderIssuedBatch();
    updateLiveCount();
    els.repNameInput.focus();
  });

  els.syncRefreshBtn.addEventListener("click", () => syncFromGoogleSheets());
  els.openGasConfigBtn.addEventListener("click", openGasConfigModal);
  els.closeGasModalBtn.addEventListener("click", closeGasConfigModal);
  els.cancelGasModalBtn.addEventListener("click", closeGasConfigModal);
  els.gasConfigModal.addEventListener("click", (e) => {
    if (e.target === els.gasConfigModal) closeGasConfigModal();
  });
  els.gasConfigForm.addEventListener("submit", handleGasConfigSubmit);

  els.toggleCameraBtn.addEventListener("click", () => {
    if (state.cameraRunning) {
      stopCameraScanner();
    } else {
      startCameraScanner();
    }
  });

  els.qrFileInput.addEventListener("change", handleQrImageFile);

  els.manualScanForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = els.manualTicketIdInput.value.trim();
    if (!id) return;
    processCheckIn(id);
    els.manualTicketIdInput.value = "";
  });

  els.rosterSearchInput.addEventListener("input", () => {
    state.rosterSearch = els.rosterSearchInput.value;
    renderRosterTable();
  });

  els.rosterTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      state.rosterFilter = tab.dataset.filter;
      els.rosterTabs.forEach((t) => t.classList.toggle("is-active", t === tab));
      renderRosterTable();
    });
  });

  els.exportCsvBtn.addEventListener("click", exportRosterCsv);

  els.resetDemoBtn.addEventListener("click", () => {
    state.attendees = LocalStore.resetDemo();
    state.lastCheckedId = null;
    els.scanResultBox.hidden = true;
    renderStaffDashboard();
    showToast("デモデータに初期化しました。");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!els.ticketImageModal.hidden) {
      closeTicketImageModal();
    } else if (!els.gasConfigModal.hidden) {
      closeGasConfigModal();
    }
  });

  // ---------- 初期化 ----------
  addCompanionField("");
  updateLiveCount();
  renderStaffGateState();

  // セッション内で既に認証済みなら自動復元
  const savedPass = loadSessionPasscode();
  if (savedPass) {
    verifyAndUnlockStaff(savedPass, { silent: true });
  }
})();
