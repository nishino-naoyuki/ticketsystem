(() => {
  "use strict";

  // 本番公開時に運営専用GAS URLを固定（自動接続）
  const DEFAULT_STAFF_GAS_URL = "https://script.google.com/macros/s/AKfycbyUODq-mxme2SAfn1UTlN-l958UkLu7hM4of6Bqn_Xq12o_ngz2AHuNgOJlKkPSvxsP/exec";

  // ローカルテストモード用の初期認証情報（ユーザー名: reception / パスワード: souai58 のSHA-256）
  const LOCAL_USERNAME = "reception";
  const LOCAL_PASSWORD_SHA256 = "426788439ffe52ab16fd0974f7a8406f1e1038dba148352dc921a60c34c9ee2d";

  const LOCAL_LEDGER_KEY = "souai58_e2ee_ledger_v1";
  const LOCAL_PUBKEY_KEY = "souai58_e2ee_public_key_jwk_v1";
  const STAFF_GAS_URL_KEY = "souai58_staff_gas_url_v2";

  const PBKDF2_ITERATIONS = 200000;
  const MAX_FAILURES = 5;
  const LOCKOUT_MS = 30000;

  // ---------- 暗号化ユーティリティ ----------
  function bytesToBase64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlToBytes(b64) {
    let norm = String(b64).replace(/-/g, "+").replace(/_/g, "/");
    while (norm.length % 4 !== 0) norm += "=";
    const bin = atob(norm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function sha256Hex(str) {
    const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function deriveWrappingKey(passphrase, saltBytes) {
    const keyMaterial = await window.crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(passphrase),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return window.crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function generateProtectedKeyPair(passphrase) {
    const keyPair = await window.crypto.subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["encrypt", "decrypt"]
    );

    const publicKeyJwk = await window.crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const privateKeyJwk = await window.crypto.subtle.exportKey("jwk", keyPair.privateKey);

    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const wrapKey = await deriveWrappingKey(passphrase, salt);
    const encPrivBuf = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      wrapKey,
      new TextEncoder().encode(JSON.stringify(privateKeyJwk))
    );

    const protectedKeyFile = {
      format: "souai58-e2ee-private-key-v1",
      kdf: "PBKDF2-SHA256",
      iterations: PBKDF2_ITERATIONS,
      salt: bytesToBase64Url(salt),
      iv: bytesToBase64Url(iv),
      encryptedPrivateKey: bytesToBase64Url(new Uint8Array(encPrivBuf)),
      publicKeyJwk,
      createdAt: new Date().toISOString(),
    };

    return { privateCryptoKey: keyPair.privateKey, publicKeyJwk, protectedKeyFile };
  }

  async function unlockProtectedKeyFile(keyFileObj, passphrase) {
    if (!keyFileObj || keyFileObj.format !== "souai58-e2ee-private-key-v1") {
      throw new Error("無効な秘密鍵ファイル形式です。");
    }
    const salt = base64UrlToBytes(keyFileObj.salt);
    const iv = base64UrlToBytes(keyFileObj.iv);
    const encBytes = base64UrlToBytes(keyFileObj.encryptedPrivateKey);
    const wrapKey = await deriveWrappingKey(passphrase, salt);

    let plainBuf;
    try {
      plainBuf = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, wrapKey, encBytes);
    } catch {
      throw new Error("パスフレーズが正しくありません。");
    }

    const privateKeyJwk = JSON.parse(new TextDecoder().decode(plainBuf));
    return window.crypto.subtle.importKey(
      "jwk",
      privateKeyJwk,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["decrypt"]
    );
  }

  async function decryptProfile(encryptedProfile, privateCryptoKey) {
    if (!privateCryptoKey) return null;
    if (!encryptedProfile || !encryptedProfile.startsWith("ENCv1:")) {
      return { name: "（未暗号化データ）", representativeName: "—", phoneLast4: "" };
    }
    try {
      const envJson = new TextDecoder().decode(base64UrlToBytes(encryptedProfile.slice("ENCv1:".length)));
      const env = JSON.parse(envJson);
      const rawAesKey = await window.crypto.subtle.decrypt(
        { name: "RSA-OAEP" },
        privateCryptoKey,
        base64UrlToBytes(env.ek)
      );
      const aesKey = await window.crypto.subtle.importKey("raw", rawAesKey, "AES-GCM", false, ["decrypt"]);
      const plainBuf = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: base64UrlToBytes(env.iv) },
        aesKey,
        base64UrlToBytes(env.ct)
      );
      return JSON.parse(new TextDecoder().decode(plainBuf));
    } catch {
      return { name: "（復号不可：別の鍵）", representativeName: "—", phoneLast4: "" };
    }
  }

  // ---------- ユーティリティ ----------
  function maskName(name) {
    return String(name || "")
      .trim()
      .split(/[\s\u3000]+/)
      .map((p) => {
        const chars = Array.from(p);
        return chars.length <= 1 ? "〇" : chars[0] + "〇".repeat(chars.length - 1);
      })
      .join(" ");
  }

  function formatNowJst() {
    const d = new Date();
    const parts = new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value || "00";
    return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
  }

  function formatTimeHM(val) {
    if (!val) return "—";
    const s = String(val).trim();
    const m = s.match(/(\d{2}:\d{2})(?::\d{2})?$/);
    if (m && !s.includes("T")) return m[1];
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "—";
    return new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  }

  function formatDateTimeFull(val) {
    if (!val) return "";
    const s = String(val).trim();
    if (/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/.test(s)) return s;
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    const parts = new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value || "00";
    return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
  }

  function normalizeNameKey(name) {
    return String(name || "").replace(/[\s\u3000]+/g, "").toLowerCase();
  }

  // ---------- GAS API 通信 ----------
  async function callStaffGas(gasUrl, payload) {
    let res;
    try {
      res = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new Error(`通信エラー（GAS URLまたはアクセス権限「全員」を確認してください）: ${err.message}`);
    }

    const rawText = await res.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error("GASからJSON以外が返りました（デプロイ権限が「全員」か、URLが正しいか確認してください）。");
    }
    return data;
  }

  // ---------- 状態（認証情報・秘密鍵・復号データはメモリ上のみ保持） ----------
  const state = {
    loggedIn: false,
    username: "",
    password: "",
    gasUrl: localStorage.getItem(STAFF_GAS_URL_KEY) || DEFAULT_STAFF_GAS_URL,

    // 秘密鍵（責任者が「個人情報を復号」したときだけメモリ上に展開）
    privateCryptoKey: null,
    selectedKeyFileObj: null,
    generatedBundle: null,

    rawRecords: [],       // 暗号化されたままの台帳レコード
    displayRecords: [],   // 画面表示用（秘密鍵があるときだけ name 等が入る）
    siteConfig: {
      concertTitle: "第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛",
      concertSubtitleEn: "THE 58TH ANNUAL REGULAR CONCERT — SOUAI",
      editionNumber: "58",
      sealText: "奏愛",
      concertDate: "令和9年5月3日（月・祝）",
      concertTime: "開場 17:00 ／ 開演 18:00",
      concertVenue: "アクロス福岡シンフォニーホール",
      acceptingStatus: "受付中",
      themePrimary: "#0b162c",
      themeAccent: "#b89246",
      themeBg: "#f3efe6",
      logoDataUrl: "",
      publicKeyJwkText: "",
    },
    editingLogoDataUrl: "",
    rosterFilter: "all",
    rosterSearch: "",
    privacyMask: false,
    lastCheckedId: null,

    loginFailures: 0,
    loginLockedUntil: 0,
    piiFailures: 0,
    piiLockedUntil: 0,

    cameraRunning: false,
    html5QrCode: null,
    lastScannedRaw: "",
    lastScannedAt: 0,
    isCheckingIn: false,
    toastTimer: null,
  };

  // ---------- DOM要素 ----------
  const els = {
    staffHeaderTitle: document.getElementById("staffHeaderTitle"),
    headerSecurityBadge: document.getElementById("headerSecurityBadge"),
    loginGateSection: document.getElementById("loginGateSection"),
    staffDashboardSection: document.getElementById("staffDashboardSection"),

    staffLoginForm: document.getElementById("staffLoginForm"),
    loginUsernameInput: document.getElementById("loginUsernameInput"),
    loginPasswordInput: document.getElementById("loginPasswordInput"),
    loginGasUrlInput: document.getElementById("loginGasUrlInput"),
    loginError: document.getElementById("loginError"),
    loginSubmitBtn: document.getElementById("loginSubmitBtn"),

    syncStatusText: document.getElementById("syncStatusText"),
    openPiiModalBtn: document.getElementById("openPiiModalBtn"),
    lockPiiBtn: document.getElementById("lockPiiBtn"),
    togglePrivacyMaskBtn: document.getElementById("togglePrivacyMaskBtn"),
    openSiteOptionsBtn: document.getElementById("openSiteOptionsBtn"),
    syncRefreshBtn: document.getElementById("syncRefreshBtn"),
    openGasConfigBtn: document.getElementById("openGasConfigBtn"),
    logoutBtn: document.getElementById("logoutBtn"),

    piiLockedBanner: document.getElementById("piiLockedBanner"),
    bannerUnlockPiiBtn: document.getElementById("bannerUnlockPiiBtn"),

    kpiTotal: document.getElementById("kpiTotal"),
    kpiGroups: document.getElementById("kpiGroups"),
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

    rosterSectionHeading: document.getElementById("rosterSectionHeading"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    rosterSearchInput: document.getElementById("rosterSearchInput"),
    rosterTabs: document.querySelectorAll(".roster-tab"),
    dupFilterTab: document.getElementById("dupFilterTab"),
    rosterTableBody: document.getElementById("rosterTableBody"),

    piiUnlockModal: document.getElementById("piiUnlockModal"),
    closePiiModalBtn: document.getElementById("closePiiModalBtn"),
    cancelPiiModalBtn: document.getElementById("cancelPiiModalBtn"),
    piiTabUnlock: document.getElementById("piiTabUnlock"),
    piiTabSetup: document.getElementById("piiTabSetup"),
    unlockPiiForm: document.getElementById("unlockPiiForm"),
    privateKeyFileInput: document.getElementById("privateKeyFileInput"),
    loadedKeyHint: document.getElementById("loadedKeyHint"),
    unlockPassphraseInput: document.getElementById("unlockPassphraseInput"),
    unlockPiiError: document.getElementById("unlockPiiError"),
    unlockPiiSubmitBtn: document.getElementById("unlockPiiSubmitBtn"),

    setupKeyForm: document.getElementById("setupKeyForm"),
    newPassphraseInput: document.getElementById("newPassphraseInput"),
    newPassphraseConfirmInput: document.getElementById("newPassphraseConfirmInput"),
    setupError: document.getElementById("setupError"),
    generateKeyBtn: document.getElementById("generateKeyBtn"),
    generatedKeyResult: document.getElementById("generatedKeyResult"),
    downloadPrivateKeyBtn: document.getElementById("downloadPrivateKeyBtn"),
    copyPublicKeyBtn: document.getElementById("copyPublicKeyBtn"),
    applyGeneratedKeyBtn: document.getElementById("applyGeneratedKeyBtn"),

    gasConfigModal: document.getElementById("gasConfigModal"),
    gasConfigForm: document.getElementById("gasConfigForm"),
    staffGasUrlInput: document.getElementById("staffGasUrlInput"),
    closeGasModalBtn: document.getElementById("closeGasModalBtn"),
    cancelGasModalBtn: document.getElementById("cancelGasModalBtn"),

    siteOptionsModal: document.getElementById("siteOptionsModal"),
    siteOptionsForm: document.getElementById("siteOptionsForm"),
    closeSiteOptionsBtn: document.getElementById("closeSiteOptionsBtn"),
    cancelSiteOptionsBtn: document.getElementById("cancelSiteOptionsBtn"),
    saveSiteOptionsBtn: document.getElementById("saveSiteOptionsBtn"),
    optPreviewBar: document.getElementById("optPreviewBar"),
    optPreviewBody: document.getElementById("optPreviewBody"),
    optPreviewCard: document.getElementById("optPreviewCard"),
    optPreviewDefaultSvg: document.getElementById("optPreviewDefaultSvg"),
    optPreviewLogoImg: document.getElementById("optPreviewLogoImg"),
    optPreviewTitle: document.getElementById("optPreviewTitle"),
    optPreviewMeta: document.getElementById("optPreviewMeta"),
    themePresets: document.querySelectorAll(".theme-preset-btn"),
    optThemePrimary: document.getElementById("optThemePrimary"),
    optThemeAccent: document.getElementById("optThemeAccent"),
    optThemeBg: document.getElementById("optThemeBg"),
    optLogoFileInput: document.getElementById("optLogoFileInput"),
    optClearLogoBtn: document.getElementById("optClearLogoBtn"),
    optConcertTitle: document.getElementById("optConcertTitle"),
    optSubtitleEn: document.getElementById("optSubtitleEn"),
    optAcceptingStatus: document.getElementById("optAcceptingStatus"),
    optEditionNumber: document.getElementById("optEditionNumber"),
    optSealText: document.getElementById("optSealText"),
    optConcertDate: document.getElementById("optConcertDate"),
    optConcertTime: document.getElementById("optConcertTime"),
    optConcertVenue: document.getElementById("optConcertVenue"),
    optNewStaffPassInput: document.getElementById("optNewStaffPassInput"),
    optNewStaffPassConfirmInput: document.getElementById("optNewStaffPassConfirmInput"),
    optChangePassError: document.getElementById("optChangePassError"),
    optChangePassBtn: document.getElementById("optChangePassBtn"),
    optCurrentRecordCount: document.getElementById("optCurrentRecordCount"),
    optDeleteConfirmInput: document.getElementById("optDeleteConfirmInput"),
    optClearAllDataBtn: document.getElementById("optClearAllDataBtn"),
    optClearDataError: document.getElementById("optClearDataError"),

    toast: document.getElementById("toast"),
  };

  function showToast(msg) {
    clearTimeout(state.toastTimer);
    els.toast.textContent = msg;
    els.toast.hidden = false;
    state.toastTimer = setTimeout(() => { els.toast.hidden = true; }, 3200);
  }

  // ---------- 画面状態（ログイン状態 ＆ 個人情報復号状態）の反映 ----------
  function updateSecurityUI() {
    if (!state.loggedIn) {
      els.loginGateSection.hidden = false;
      els.staffDashboardSection.hidden = true;
      els.headerSecurityBadge.textContent = "未ログイン";
      els.headerSecurityBadge.className = "security-badge";
      return;
    }

    els.loginGateSection.hidden = true;
    els.staffDashboardSection.hidden = false;

    const piiUnlocked = Boolean(state.privateCryptoKey);
    if (piiUnlocked) {
      els.headerSecurityBadge.textContent = "🔓 個人情報復号中（メモリ限定）";
      els.headerSecurityBadge.className = "security-badge is-unlocked";
    } else {
      els.headerSecurityBadge.textContent = "🔒 受付モード（個人情報保護中）";
      els.headerSecurityBadge.className = "security-badge is-reception";
    }

    els.piiLockedBanner.hidden = piiUnlocked;
    els.openPiiModalBtn.hidden = piiUnlocked;
    els.lockPiiBtn.hidden = !piiUnlocked;
    els.togglePrivacyMaskBtn.hidden = !piiUnlocked;
    els.exportCsvBtn.hidden = !piiUnlocked;
    els.dupFilterTab.hidden = !piiUnlocked;

    els.rosterSectionHeading.textContent = piiUnlocked
      ? "復号済み来場者名簿（メモリ上のみ展開）"
      : "受付台帳（個人情報は暗号化保護中）";

    els.rosterSearchInput.placeholder = piiUnlocked
      ? "氏名・下4桁・代表者名・チケットIDで検索..."
      : "チケットIDで検索（氏名検索は秘密鍵の復号が必要）...";

    if (!piiUnlocked && state.rosterFilter === "dup") {
      state.rosterFilter = "all";
      els.rosterTabs.forEach((t) => t.classList.toggle("is-active", t.dataset.filter === "all"));
    }
  }

  // ---------- 台帳の読み込み（秘密鍵がある場合のみメモリ上で復号） ----------
  async function loadLedger() {
    if (!state.loggedIn) return;

    let records = [];
    if (state.gasUrl) {
      const data = await callStaffGas(state.gasUrl, {
        action: "list",
        username: state.username,
        password: state.password,
      });
      if (!data.ok) {
        if (data.code === "UNAUTHORIZED") {
          throw new Error("ユーザー名またはパスワードが正しくありません。");
        }
        throw new Error(data.error || "スプレッドシートからの取得に失敗しました。");
      }
      records = data.records || [];
      if (data.config) {
        state.siteConfig = { ...state.siteConfig, ...data.config };
      }
      els.syncStatusText.textContent = `Googleスプレッドシート連携中（全${records.length}件）`;
    } else {
      records = JSON.parse(localStorage.getItem(LOCAL_LEDGER_KEY) || "[]");
      els.syncStatusText.textContent = `ローカル暗号化台帳（全${records.length}件・テスト用）`;
    }

    state.rawRecords = records;
    await rebuildDisplayRecords();
  }

  async function rebuildDisplayRecords() {
    const out = [];
    for (const rec of state.rawRecords) {
      if (state.privateCryptoKey) {
        const prof = await decryptProfile(rec.encryptedProfile, state.privateCryptoKey);
        out.push({
          ...rec,
          decrypted: true,
          name: prof.name,
          representativeName: prof.representativeName || prof.name,
          phoneLast4: prof.phoneLast4 || "",
        });
      } else {
        out.push({
          ...rec,
          decrypted: false,
          name: "",
          representativeName: "",
          phoneLast4: "",
        });
      }
    }
    state.displayRecords = out;
    renderDashboard();
  }

  function computeDuplicateFlags(records) {
    const flags = new Map();
    if (!state.privateCryptoKey) return flags;

    const active = records.filter((r) => r.status !== "cancelled" && r.decrypted);
    const nameCount = new Map();
    const namePhoneCount = new Map();

    for (const r of active) {
      const nk = normalizeNameKey(r.name);
      if (!nk) continue;
      nameCount.set(nk, (nameCount.get(nk) || 0) + 1);
      if (r.phoneLast4) {
        const npk = `${nk}|${r.phoneLast4}`;
        namePhoneCount.set(npk, (namePhoneCount.get(npk) || 0) + 1);
      }
    }

    for (const r of active) {
      const nk = normalizeNameKey(r.name);
      const npk = r.phoneLast4 ? `${nk}|${r.phoneLast4}` : "";
      if (npk && (namePhoneCount.get(npk) || 0) >= 2) flags.set(r.ticketId, "strong");
      else if (nk && (nameCount.get(nk) || 0) >= 2) flags.set(r.ticketId, "possible");
    }
    return flags;
  }

  // ---------- ダッシュボード ＆ 名簿描画 ----------
  function renderDashboard() {
    const activeList = state.displayRecords.filter((r) => r.status !== "cancelled");
    const cancelledCount = state.displayRecords.length - activeList.length;
    const total = activeList.length;
    const checkedIn = activeList.filter((r) => r.status === "used").length;
    const remaining = total - checkedIn;
    const rate = total > 0 ? Math.round((checkedIn / total) * 100) : 0;
    const groups = new Set(activeList.map((r) => r.groupId)).size;

    els.kpiTotal.textContent = String(total);
    els.kpiGroups.textContent = cancelledCount > 0 ? `${groups}組（無効 ${cancelledCount}件除外）` : `${groups}組の申込`;
    els.kpiCheckedIn.textContent = String(checkedIn);
    els.kpiRemaining.textContent = String(remaining);
    els.kpiRate.textContent = String(rate);
    els.kpiProgressFill.style.width = `${rate}%`;

    renderRoster();
  }

  function dispName(name) {
    return state.privacyMask ? maskName(name) : name;
  }

  function renderRoster() {
    const q = state.rosterSearch.trim().toLowerCase();
    const piiUnlocked = Boolean(state.privateCryptoKey);
    const dupFlags = computeDuplicateFlags(state.displayRecords);

    const filtered = state.displayRecords.filter((r) => {
      if (state.rosterFilter === "all" && r.status === "cancelled") return false;
      if (state.rosterFilter === "used" && r.status !== "used") return false;
      if (state.rosterFilter === "unused" && r.status !== "unused") return false;
      if (state.rosterFilter === "cancelled" && r.status !== "cancelled") return false;
      if (state.rosterFilter === "dup" && !dupFlags.has(r.ticketId)) return false;

      if (!q) return true;
      if (r.ticketId.toLowerCase().includes(q) || (r.relation || "").toLowerCase().includes(q)) return true;
      if (piiUnlocked) {
        return (
          r.name.toLowerCase().includes(q) ||
          r.representativeName.toLowerCase().includes(q) ||
          (r.phoneLast4 || "").includes(q)
        );
      }
      return false;
    });

    els.rosterTableBody.innerHTML = "";
    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "roster-empty";
      td.textContent = "該当するデータはありません。";
      tr.appendChild(td);
      els.rosterTableBody.appendChild(tr);
      return;
    }

    for (const p of filtered) {
      const tr = document.createElement("tr");
      if (p.ticketId === state.lastCheckedId) tr.classList.add("is-just-checked");
      if (p.status === "cancelled") tr.classList.add("is-cancelled-row");

      // 氏名 / ID セル
      const tdName = document.createElement("td");
      if (piiUnlocked) {
        const nameDiv = document.createElement("div");
        nameDiv.className = "roster-person-name";
        nameDiv.textContent = `${dispName(p.name)} 様`;

        const dupType = dupFlags.get(p.ticketId);
        if (dupType) {
          const dupBadge = document.createElement("span");
          dupBadge.className = `dup-badge ${dupType === "strong" ? "is-strong" : ""}`;
          dupBadge.textContent = dupType === "strong" ? "⚠ 重複濃厚" : "⚠ 同姓同名/重複";
          nameDiv.appendChild(dupBadge);
        }
        tdName.appendChild(nameDiv);
      } else {
        const encLabel = document.createElement("span");
        encLabel.className = "roster-encrypted-label";
        encLabel.textContent = "🔒 氏名暗号化中";
        tdName.appendChild(encLabel);
      }

      const idSpan = document.createElement("span");
      idSpan.className = "roster-ticket-id";
      idSpan.textContent = p.ticketId;
      if (piiUnlocked && p.phoneLast4) {
        const phoneTag = document.createElement("span");
        phoneTag.className = "roster-phone-tag";
        phoneTag.textContent = `下4桁: ${p.phoneLast4}`;
        idSpan.appendChild(phoneTag);
      }
      tdName.appendChild(idSpan);
      tr.appendChild(tdName);

      // 役割・区分セル
      const tdRole = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = `roster-role-pill ${p.role === "代表者" ? "is-rep" : ""}`;
      pill.textContent = p.role;
      tdRole.appendChild(pill);

      const sub = document.createElement("div");
      sub.className = "roster-group-sub";
      sub.textContent =
        piiUnlocked && p.role !== "代表者"
          ? `代表: ${dispName(p.representativeName)} 様`
          : p.relation || "一般のお客様";
      tdRole.appendChild(sub);
      tr.appendChild(tdRole);

      // ステータス
      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `status-badge is-${p.status}`;
      badge.textContent = p.status === "used" ? "入場済" : p.status === "cancelled" ? "無効" : "未入場";
      tdStatus.appendChild(badge);
      tr.appendChild(tdStatus);

      // 入場時刻
      const tdTime = document.createElement("td");
      tdTime.textContent = formatTimeHM(p.checkedInAt);
      tr.appendChild(tdTime);

      // 操作
      const tdAct = document.createElement("td");
      if (p.status === "unused") {
        const wrap = document.createElement("div");
        wrap.className = "roster-row-actions";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-classic-outline btn-sm";
        btn.textContent = "個別受付";
        btn.addEventListener("click", async () => {
          if (state.isCheckingIn) return;
          const restore = setRowActionLoading(tr, wrap, btn, "受付中...");
          try {
            await processCheckIn(p.ticketId);
          } finally {
            restore();
          }
        });
        wrap.appendChild(btn);

        if (piiUnlocked) {
          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "btn btn-danger-outline btn-sm";
          cancelBtn.textContent = "無効化";
          cancelBtn.addEventListener("click", async () => {
            const restore = setRowActionLoading(tr, wrap, cancelBtn, "無効化中...");
            try {
              await processCancelTicket(p.ticketId);
            } finally {
              restore();
            }
          });
          wrap.appendChild(cancelBtn);
        }
        tdAct.appendChild(wrap);
      } else if (p.status === "cancelled") {
        tdAct.textContent = "キャンセル済";
        tdAct.style.fontSize = "0.75rem";
        tdAct.style.color = "var(--crimson-main)";
      } else {
        tdAct.textContent = "受付完了";
        tdAct.style.fontSize = "0.75rem";
        tdAct.style.color = "var(--ink-muted)";
      }
      tr.appendChild(tdAct);
      els.rosterTableBody.appendChild(tr);
    }
  }

  // ---------- 個別チェックイン（秘密鍵なしでもフル動作！） ----------
  async function formatCheckInSubject(record) {
    if (state.privateCryptoKey) {
      const prof = await decryptProfile(record.encryptedProfile, state.privateCryptoKey);
      return `${dispName(prof.name)} 様`;
    }
    return `チケット ${record.ticketId}`;
  }

  // ---------- 受付電子音（Web Audio API） ----------
  function playFeedbackSound(type) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const beep = (freq, start, dur) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type === "success" ? "sine" : "sawtooth";
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.14, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
      };
      if (type === "success") {
        beep(880, now, 0.11);
        beep(1320, now + 0.12, 0.16);
      } else if (type === "scan") {
        beep(660, now, 0.06);
      } else {
        beep(240, now, 0.18);
        beep(200, now + 0.2, 0.22);
      }
      if (navigator.vibrate) {
        navigator.vibrate(type === "success" ? [60] : [120, 60, 120]);
      }
    } catch {
      // ignore audio errors
    }
  }

  async function processCheckIn(rawText) {
    if (!state.loggedIn) return;
    const ticketId = String(rawText || "").trim().toUpperCase();
    if (!ticketId) return;
    if (state.isCheckingIn) return;

    state.isCheckingIn = true;
    playFeedbackSound("scan");
    showScanResult("pending", "🔍 QRコードを読み取りました・照合中...", `読み取りID: ${ticketId}`);
    showToast(`読み取り: ${ticketId}（照合中...）`);

    try {
      if (state.gasUrl) {
        const data = await callStaffGas(state.gasUrl, {
          action: "checkin",
          ticketId,
          username: state.username,
          password: state.password,
        });
        if (data.ok && data.code === "CHECKED_IN") {
          const subject = await formatCheckInSubject(data.record);
          state.lastCheckedId = data.record.ticketId;
          playFeedbackSound("success");
          showScanResult(
            "success",
            `✓ 入場OK：${subject}（1名受付完了）`,
            `役割: ${data.record.role} / 区分: ${data.record.relation || "一般"} / ID: ${data.record.ticketId}`
          );
          showToast(`✓ 入場OK：${subject}`);
          await loadLedger();
          return;
        }
        if (data.code === "CANCELLED") {
          const subject = await formatCheckInSubject(data.record);
          playFeedbackSound("error");
          showScanResult("error", "✕ このチケットは無効化（キャンセル）済みです", `${subject}（ID: ${data.record.ticketId}）`);
          return;
        }
        if (data.code === "ALREADY_USED") {
          const subject = await formatCheckInSubject(data.record);
          playFeedbackSound("error");
          showScanResult("duplicate", "⚠ このQRコードは既に使用済みです", `${subject}（${formatTimeHM(data.checkedInAt)} 受付済のため再入場不可）`);
          return;
        }
        if (data.code === "NOT_FOUND") {
          playFeedbackSound("error");
          showScanResult("error", "✕ 無効なQRコードです", `ID「${ticketId}」はスプレッドシートの名簿に登録されていません。`);
          return;
        }
        playFeedbackSound("error");
        showScanResult("error", "✕ 受付処理エラー", data.error || `予期しない応答 (code: ${data.code || "none"})`);
        return;
      }

      // ローカル暗号化台帳でのチェックイン
      const ledger = JSON.parse(localStorage.getItem(LOCAL_LEDGER_KEY) || "[]");
      const target = ledger.find((r) => String(r.ticketId).toUpperCase() === ticketId);
      if (!target) {
        playFeedbackSound("error");
        showScanResult("error", "✕ 無効なQRコードです", `チケットID「${ticketId}」は台帳に登録されていません。`);
        return;
      }

      const subject = await formatCheckInSubject(target);
      if (target.status === "cancelled") {
        playFeedbackSound("error");
        showScanResult("error", "✕ このチケットは無効化（キャンセル）済みです", `${subject}（ID: ${target.ticketId}）`);
        return;
      }
      if (target.status === "used") {
        playFeedbackSound("error");
        showScanResult(
          "duplicate",
          "⚠ このQRコードは既に使用済みです",
          `${subject} は ${formatTimeHM(target.checkedInAt)} に受付済みのため、再入場できません。`
        );
        return;
      }

      target.status = "used";
      target.checkedInAt = formatNowJst();
      localStorage.setItem(LOCAL_LEDGER_KEY, JSON.stringify(ledger));
      state.lastCheckedId = target.ticketId;

      playFeedbackSound("success");
      showScanResult(
        "success",
        `✓ 入場OK：${subject}（1名受付完了）`,
        `役割: ${target.role} / 区分: ${target.relation || "一般"} / ID: ${target.ticketId}`
      );
      showToast(`✓ 入場OK：${subject}`);
      await loadLedger();
    } catch (err) {
      playFeedbackSound("error");
      showScanResult("error", "✕ 照合エラー", err.message);
    } finally {
      state.isCheckingIn = false;
    }
  }

  function setRowActionLoading(tr, wrap, activeBtn, loadingText) {
    const origText = activeBtn.textContent;
    const btns = Array.from(wrap.querySelectorAll("button"));
    btns.forEach((b) => { b.disabled = true; });
    activeBtn.classList.add("is-loading");
    activeBtn.textContent = loadingText;
    tr.classList.add("is-processing-row");
    return () => {
      if (!document.body.contains(activeBtn)) return;
      btns.forEach((b) => { b.disabled = false; });
      activeBtn.classList.remove("is-loading");
      activeBtn.textContent = origText;
      tr.classList.remove("is-processing-row");
    };
  }

  async function processCancelTicket(ticketId) {
    if (!state.loggedIn || !state.privateCryptoKey) return;
    const upperId = String(ticketId || "").trim().toUpperCase();
    playFeedbackSound("scan");
    showToast(`チケット（${upperId}）を無効化しています...`);

    if (state.gasUrl) {
      try {
        const data = await callStaffGas(state.gasUrl, {
          action: "cancel",
          ticketId: upperId,
          username: state.username,
          password: state.password,
        });
        if (!data.ok) {
          playFeedbackSound("error");
          showToast(data.error || "無効化に失敗しました。");
          return;
        }
        playFeedbackSound("success");
        await loadLedger();
        showToast(`✓ チケット（${upperId}）を無効化し、集計から除外しました。`);
      } catch (err) {
        playFeedbackSound("error");
        showToast(`通信エラー: ${err.message}`);
      }
      return;
    }

    const ledger = JSON.parse(localStorage.getItem(LOCAL_LEDGER_KEY) || "[]");
    const target = ledger.find((r) => String(r.ticketId).toUpperCase() === upperId);
    if (!target || target.status === "used") return;
    target.status = "cancelled";
    localStorage.setItem(LOCAL_LEDGER_KEY, JSON.stringify(ledger));
    playFeedbackSound("success");
    await loadLedger();
    showToast(`✓ チケット（${upperId}）を無効化し、集計から除外しました。`);
  }

  function showScanResult(type, title, detail) {
    els.scanResultBox.className = `scan-result-box is-${type}`;
    els.scanResultTitle.textContent = title;
    els.scanResultDetail.textContent = detail;
    els.scanResultBox.hidden = false;
  }

  // ---------- 1段階目：スタッフログイン（ユーザー名＋パスワードのみ） ----------
  els.staffLoginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const now = Date.now();
    if (now < state.loginLockedUntil) {
      els.loginError.textContent = `連続ミスによりロック中です（あと ${Math.ceil((state.loginLockedUntil - now) / 1000)} 秒）。`;
      els.loginError.hidden = false;
      return;
    }

    const username = els.loginUsernameInput.value.trim();
    const password = els.loginPasswordInput.value;
    const inputGasUrl = els.loginGasUrlInput.value.trim();

    if (!username || !password) {
      els.loginError.textContent = "ユーザー名とパスワードを入力してください。";
      els.loginError.hidden = false;
      return;
    }

    els.loginSubmitBtn.disabled = true;
    els.loginSubmitBtn.textContent = "ログイン確認中...";
    els.loginError.hidden = true;

    try {
      const targetGasUrl = inputGasUrl || state.gasUrl;
      if (targetGasUrl) {
        const data = await callStaffGas(targetGasUrl, { action: "login", username, password });
        if (!data.ok) {
          throw new Error(data.error || "ユーザー名またはパスワードが正しくありません。");
        }
        state.gasUrl = targetGasUrl;
        localStorage.setItem(STAFF_GAS_URL_KEY, targetGasUrl);
        state.rawRecords = data.records || [];
        if (data.config) {
          state.siteConfig = { ...state.siteConfig, ...data.config };
        }
      } else {
        const passHash = await sha256Hex(password);
        if (username !== LOCAL_USERNAME || passHash !== LOCAL_PASSWORD_SHA256) {
          throw new Error("ユーザー名またはパスワードが正しくありません。");
        }
        state.rawRecords = JSON.parse(localStorage.getItem(LOCAL_LEDGER_KEY) || "[]");
      }

      state.loggedIn = true;
      state.username = username;
      state.password = password;
      state.loginFailures = 0;
      els.loginPasswordInput.value = "";
      updateSecurityUI();
      await rebuildDisplayRecords();
      els.syncStatusText.textContent = state.gasUrl
        ? `Googleスプレッドシート連携中（全${state.rawRecords.length}件）`
        : `ローカル暗号化台帳（全${state.rawRecords.length}件・テスト用）`;
      showToast("受付画面にログインしました（個人情報は保護されています）。");
    } catch (err) {
      state.loginFailures += 1;
      if (state.loginFailures >= MAX_FAILURES) {
        state.loginLockedUntil = Date.now() + LOCKOUT_MS;
        state.loginFailures = 0;
        els.loginError.textContent = "5回連続で失敗したため30秒間ロックしました。";
      } else {
        els.loginError.textContent = err.message;
      }
      els.loginError.hidden = false;
    } finally {
      els.loginSubmitBtn.disabled = false;
      els.loginSubmitBtn.textContent = "ログインして受付を開始する";
    }
  });

  // ---------- 2段階目：個人情報の復号（秘密鍵ファイル＋パスフレーズ） ----------
  function openPiiModal() {
    els.unlockPiiError.hidden = true;
    els.unlockPassphraseInput.value = "";
    els.piiUnlockModal.hidden = false;
  }

  function closePiiModal() {
    els.piiUnlockModal.hidden = true;
  }

  async function lockPiiOnly() {
    state.privateCryptoKey = null;
    state.privacyMask = false;
    els.togglePrivacyMaskBtn.textContent = "氏名マスク：OFF";
    els.togglePrivacyMaskBtn.setAttribute("aria-pressed", "false");
    updateSecurityUI();
    await rebuildDisplayRecords();
    showToast("メモリ上の個人情報を消去し、受付専用モードに戻りました。");
  }

  async function logoutAll() {
    if (state.cameraRunning && state.html5QrCode) {
      try { await state.html5QrCode.stop(); } catch { /* ignore */ }
      state.cameraRunning = false;
    }
    state.loggedIn = false;
    state.username = "";
    state.password = "";
    state.privateCryptoKey = null;
    state.rawRecords = [];
    state.displayRecords = [];
    els.rosterTableBody.innerHTML = "";
    els.scanResultBox.hidden = true;
    updateSecurityUI();
    showToast("ログアウトし、メモリ上のデータをすべて消去しました。");
  }

  els.openPiiModalBtn.addEventListener("click", openPiiModal);
  els.bannerUnlockPiiBtn.addEventListener("click", openPiiModal);
  els.closePiiModalBtn.addEventListener("click", closePiiModal);
  els.cancelPiiModalBtn.addEventListener("click", closePiiModal);
  els.lockPiiBtn.addEventListener("click", lockPiiOnly);
  els.logoutBtn.addEventListener("click", logoutAll);

  els.piiTabUnlock.addEventListener("click", () => {
    els.piiTabUnlock.classList.add("is-active");
    els.piiTabSetup.classList.remove("is-active");
    els.unlockPiiForm.hidden = false;
    els.setupKeyForm.hidden = true;
  });

  els.piiTabSetup.addEventListener("click", () => {
    els.piiTabSetup.classList.add("is-active");
    els.piiTabUnlock.classList.remove("is-active");
    els.setupKeyForm.hidden = false;
    els.unlockPiiForm.hidden = true;
  });

  els.privateKeyFileInput.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      state.selectedKeyFileObj = JSON.parse(await file.text());
      els.loadedKeyHint.textContent = `✓ 秘密鍵ファイル「${file.name}」を読み込みました。`;
      els.unlockPiiError.hidden = true;
    } catch {
      state.selectedKeyFileObj = null;
      els.unlockPiiError.textContent = "秘密鍵ファイルの読み込みに失敗しました。";
      els.unlockPiiError.hidden = false;
    }
  });

  els.unlockPiiForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const now = Date.now();
    if (now < state.piiLockedUntil) {
      els.unlockPiiError.textContent = `ロック中です（あと ${Math.ceil((state.piiLockedUntil - now) / 1000)} 秒）。`;
      els.unlockPiiError.hidden = false;
      return;
    }
    if (!state.selectedKeyFileObj) {
      els.unlockPiiError.textContent = "① 秘密鍵ファイル（.json）を選択してください。";
      els.unlockPiiError.hidden = false;
      return;
    }

    els.unlockPiiSubmitBtn.disabled = true;
    els.unlockPiiSubmitBtn.textContent = "復号中...";
    try {
      const privKey = await unlockProtectedKeyFile(state.selectedKeyFileObj, els.unlockPassphraseInput.value);
      state.privateCryptoKey = privKey;
      state.piiFailures = 0;
      closePiiModal();
      updateSecurityUI();
      await rebuildDisplayRecords();
      showToast("秘密鍵で個人情報をメモリ上に復号しました。");
    } catch (err) {
      state.piiFailures += 1;
      if (state.piiFailures >= MAX_FAILURES) {
        state.piiLockedUntil = Date.now() + LOCKOUT_MS;
        state.piiFailures = 0;
        els.unlockPiiError.textContent = "5回連続で失敗したため30秒間ロックしました。";
      } else {
        els.unlockPiiError.textContent = `${err.message}（残り試行回数: ${MAX_FAILURES - state.piiFailures}回）`;
      }
      els.unlockPiiError.hidden = false;
    } finally {
      els.unlockPiiSubmitBtn.disabled = false;
      els.unlockPiiSubmitBtn.textContent = "個人情報を復号して表示";
    }
  });

  els.setupKeyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const p1 = els.newPassphraseInput.value;
    const p2 = els.newPassphraseConfirmInput.value;
    if (p1.length < 8) {
      els.setupError.textContent = "パスフレーズは8文字以上で設定してください。";
      els.setupError.hidden = false;
      return;
    }
    if (p1 !== p2) {
      els.setupError.textContent = "確認用パスフレーズが一致しません。";
      els.setupError.hidden = false;
      return;
    }
    els.setupError.hidden = true;
    els.generateKeyBtn.disabled = true;
    els.generateKeyBtn.textContent = "鍵ペア生成中...";
    try {
      const bundle = await generateProtectedKeyPair(p1);
      state.generatedBundle = bundle;
      localStorage.setItem(LOCAL_PUBKEY_KEY, JSON.stringify(bundle.publicKeyJwk));
      els.generatedKeyResult.hidden = false;
      showToast("暗号化鍵ペアを生成しました。秘密鍵ファイルを保存してください。");
    } catch (err) {
      els.setupError.textContent = `鍵生成エラー: ${err.message}`;
      els.setupError.hidden = false;
    } finally {
      els.generateKeyBtn.disabled = false;
      els.generateKeyBtn.textContent = "暗号化鍵ペアを生成する";
    }
  });

  els.downloadPrivateKeyBtn.addEventListener("click", () => {
    if (!state.generatedBundle) return;
    const blob = new Blob([JSON.stringify(state.generatedBundle.protectedKeyFile, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "souai58_staff_private_key.json";
    a.click();
    URL.revokeObjectURL(url);
    showToast("秘密鍵ファイルを保存しました。");
  });

  els.copyPublicKeyBtn.addEventListener("click", async () => {
    if (!state.generatedBundle) return;
    await navigator.clipboard.writeText(JSON.stringify(state.generatedBundle.publicKeyJwk));
    showToast("公開鍵(JWK)をコピーしました。");
  });

  els.applyGeneratedKeyBtn.addEventListener("click", async () => {
    if (!state.generatedBundle) return;
    state.privateCryptoKey = state.generatedBundle.privateCryptoKey;
    closePiiModal();
    updateSecurityUI();
    await rebuildDisplayRecords();
    showToast("生成した秘密鍵で個人情報を復号しました。");
  });

  // ---------- その他操作 ----------
  els.togglePrivacyMaskBtn.addEventListener("click", () => {
    state.privacyMask = !state.privacyMask;
    els.togglePrivacyMaskBtn.textContent = `氏名マスク：${state.privacyMask ? "ON" : "OFF"}`;
    els.togglePrivacyMaskBtn.setAttribute("aria-pressed", String(state.privacyMask));
    renderRoster();
  });

  els.syncRefreshBtn.addEventListener("click", async () => {
    try {
      await loadLedger();
      showToast("台帳を最新に更新しました。");
    } catch (err) {
      showScanResult("error", "✕ 同期エラー", err.message);
      showToast("同期に失敗しました。");
    }
  });

  els.manualScanForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = els.manualTicketIdInput.value.trim();
    if (!id) return;
    processCheckIn(id);
    els.manualTicketIdInput.value = "";
  });

  els.toggleCameraBtn.addEventListener("click", async () => {
    if (state.cameraRunning) {
      if (state.html5QrCode) await state.html5QrCode.stop();
      state.cameraRunning = false;
      els.scannerIdleOverlay.hidden = false;
      els.toggleCameraBtn.textContent = "カメラを起動";
      els.cameraStatusBadge.textContent = "待機中";
      els.cameraStatusBadge.classList.remove("is-live");
      return;
    }
    if (!window.isSecureContext) {
      showScanResult("error", "✕ HTTPS環境が必要です", "カメラ起動にはHTTPS公開が必要です。");
      return;
    }
    if (!state.html5QrCode) state.html5QrCode = new window.Html5Qrcode("qrReaderElement");
    try {
      els.scannerIdleOverlay.hidden = true;
      await state.html5QrCode.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: (w, h) => ({ width: Math.min(200, Math.floor(Math.min(w, h) * 0.7)), height: Math.min(200, Math.floor(Math.min(w, h) * 0.7)) }) },
        (txt) => {
          const now = Date.now();
          if (txt === state.lastScannedRaw && now - state.lastScannedAt < 2500) return;
          state.lastScannedRaw = txt;
          state.lastScannedAt = now;
          processCheckIn(txt);
        },
        () => {}
      );
      state.cameraRunning = true;
      els.toggleCameraBtn.textContent = "カメラを停止";
      els.cameraStatusBadge.textContent = "スキャン中";
      els.cameraStatusBadge.classList.add("is-live");
    } catch {
      els.scannerIdleOverlay.hidden = false;
      showToast("カメラを起動できませんでした。");
    }
  });

  els.qrFileInput.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!state.html5QrCode) state.html5QrCode = new window.Html5Qrcode("qrReaderElement");
    try {
      const txt = await state.html5QrCode.scanFile(file, false);
      processCheckIn(txt);
    } catch {
      showScanResult("error", "✕ 読取失敗", "QRコード画像から読み取れませんでした。");
    } finally {
      els.qrFileInput.value = "";
    }
  });

  els.rosterSearchInput.addEventListener("input", () => {
    state.rosterSearch = els.rosterSearchInput.value;
    renderRoster();
  });

  els.rosterTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      state.rosterFilter = tab.dataset.filter;
      els.rosterTabs.forEach((t) => t.classList.toggle("is-active", t === tab));
      renderRoster();
    });
  });

  els.exportCsvBtn.addEventListener("click", () => {
    if (!state.privateCryptoKey) return;
    const header = ["チケットID", "グループID", "来場者氏名", "電話番号下4桁", "役割", "代表者氏名", "ご来場区分", "ステータス", "申込日時", "入場日時"];
    const rows = state.displayRecords.map((r) => [
      r.ticketId, r.groupId, r.name, r.phoneLast4 || "", r.role, r.representativeName, r.relation,
      r.status === "used" ? "入場済" : r.status === "cancelled" ? "無効" : "未入場", formatDateTimeFull(r.createdAt), formatDateTimeFull(r.checkedInAt),
    ]);
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = "\uFEFF" + [header, ...rows].map((row) => row.map(esc).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "souai58_decrypted_roster.csv";
    a.click();
    URL.revokeObjectURL(url);
    showToast("復号済み名簿をCSV出力しました（取り扱い厳重注意）。");
  });

  els.openGasConfigBtn.addEventListener("click", () => {
    els.staffGasUrlInput.value = state.gasUrl;
    els.gasConfigModal.hidden = false;
  });
  els.closeGasModalBtn.addEventListener("click", () => { els.gasConfigModal.hidden = true; });
  els.cancelGasModalBtn.addEventListener("click", () => { els.gasConfigModal.hidden = true; });
  els.gasConfigForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const newUrl = els.staffGasUrlInput.value.trim();
    state.gasUrl = newUrl;
    if (newUrl) localStorage.setItem(STAFF_GAS_URL_KEY, newUrl);
    else localStorage.removeItem(STAFF_GAS_URL_KEY);
    els.gasConfigModal.hidden = true;
    try {
      await loadLedger();
      els.scanResultBox.hidden = true;
      showToast("スプレッドシートと接続・同期しました！");
    } catch (err) {
      showScanResult("error", "✕ スプレッドシート同期エラー", err.message);
      showToast("同期に失敗しました。エラー内容を確認してください。");
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === LOCAL_LEDGER_KEY && state.loggedIn && !state.gasUrl) {
      loadLedger();
    }
  });

  // ---------- サイト設定（オプション）モーダル ----------
  function updateOptionsPreview() {
    const p = els.optThemePrimary.value || "#0b162c";
    const a = els.optThemeAccent.value || "#b89246";
    const bg = els.optThemeBg.value || "#f3efe6";
    els.optPreviewBar.style.background = p;
    els.optPreviewBar.style.borderBottomColor = a;
    els.optPreviewCard.style.borderColor = a;
    els.optPreviewBody.style.background = bg;
    els.optPreviewTitle.textContent = els.optConcertTitle.value.trim() || "公演名";
    els.optPreviewMeta.textContent = `${els.optConcertDate.value.trim()} ${els.optConcertTime.value.trim()}　${els.optConcertVenue.value.trim()}`;

    const hasLogo = Boolean(state.editingLogoDataUrl && state.editingLogoDataUrl.startsWith("data:image/"));
    els.optPreviewDefaultSvg.hidden = hasLogo;
    els.optPreviewLogoImg.hidden = !hasLogo;
    if (hasLogo) els.optPreviewLogoImg.src = state.editingLogoDataUrl;
  }

  function resizeLogoImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 140;
          const ratio = Math.min(maxDim / img.width, maxDim / img.height, 1);
          const w = Math.max(1, Math.round(img.width * ratio));
          const h = Math.max(1, Math.round(img.height * ratio));
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          const ctx = c.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          resolve(c.toDataURL("image/png"));
        };
        img.onerror = () => reject(new Error("画像を読み込めませんでした"));
        img.src = reader.result;
      };
      reader.onerror = () => reject(new Error("ファイル読み込み失敗"));
      reader.readAsDataURL(file);
    });
  }

  function openSiteOptionsModal() {
    const c = state.siteConfig;
    els.optConcertTitle.value = c.concertTitle || "";
    els.optSubtitleEn.value = c.concertSubtitleEn || "";
    els.optEditionNumber.value = c.editionNumber || "58";
    els.optSealText.value = c.sealText || "奏愛";
    els.optConcertDate.value = c.concertDate || "";
    els.optConcertTime.value = c.concertTime || "";
    els.optConcertVenue.value = c.concertVenue || "";
    els.optAcceptingStatus.value = c.acceptingStatus === "停止中" ? "停止中" : "受付中";
    els.optThemePrimary.value = /^#[0-9a-fA-F]{6}$/.test(c.themePrimary) ? c.themePrimary : "#0b162c";
    els.optThemeAccent.value = /^#[0-9a-fA-F]{6}$/.test(c.themeAccent) ? c.themeAccent : "#b89246";
    els.optThemeBg.value = /^#[0-9a-fA-F]{6}$/.test(c.themeBg) ? c.themeBg : "#f3efe6";
    state.editingLogoDataUrl = c.logoDataUrl || "";
    els.optLogoFileInput.value = "";
    els.optNewStaffPassInput.value = "";
    els.optNewStaffPassConfirmInput.value = "";
    els.optChangePassError.hidden = true;
    els.optCurrentRecordCount.textContent = String(state.rawRecords.length);
    els.optDeleteConfirmInput.value = "";
    els.optClearAllDataBtn.disabled = true;
    els.optClearDataError.hidden = true;
    updateOptionsPreview();
    els.siteOptionsModal.hidden = false;
  }

  function closeSiteOptionsModal() {
    els.siteOptionsModal.hidden = true;
  }

  els.openSiteOptionsBtn.addEventListener("click", openSiteOptionsModal);
  els.closeSiteOptionsBtn.addEventListener("click", closeSiteOptionsModal);
  els.cancelSiteOptionsBtn.addEventListener("click", closeSiteOptionsModal);
  els.siteOptionsModal.addEventListener("click", (e) => {
    if (e.target === els.siteOptionsModal) closeSiteOptionsModal();
  });

  els.themePresets.forEach((btn) => {
    btn.addEventListener("click", () => {
      els.optThemePrimary.value = btn.dataset.primary;
      els.optThemeAccent.value = btn.dataset.accent;
      els.optThemeBg.value = btn.dataset.bg;
      updateOptionsPreview();
    });
  });

  [els.optThemePrimary, els.optThemeAccent, els.optThemeBg, els.optConcertTitle, els.optConcertDate, els.optConcertTime, els.optConcertVenue]
    .forEach((el) => el.addEventListener("input", updateOptionsPreview));

  els.optLogoFileInput.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      state.editingLogoDataUrl = await resizeLogoImage(file);
      updateOptionsPreview();
      showToast("ロゴ画像をプレビューに反映しました（保存ボタンで確定）。");
    } catch (err) {
      showToast(err.message);
    }
  });

  els.optClearLogoBtn.addEventListener("click", () => {
    state.editingLogoDataUrl = "";
    els.optLogoFileInput.value = "";
    updateOptionsPreview();
  });

  els.siteOptionsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const newConfig = {
      ...state.siteConfig,
      concertTitle: els.optConcertTitle.value.trim(),
      concertSubtitleEn: els.optSubtitleEn.value.trim(),
      editionNumber: els.optEditionNumber.value.trim() || "58",
      sealText: els.optSealText.value.trim() || "奏愛",
      concertDate: els.optConcertDate.value.trim(),
      concertTime: els.optConcertTime.value.trim(),
      concertVenue: els.optConcertVenue.value.trim(),
      acceptingStatus: els.optAcceptingStatus.value,
      themePrimary: els.optThemePrimary.value,
      themeAccent: els.optThemeAccent.value,
      themeBg: els.optThemeBg.value,
      logoDataUrl: state.editingLogoDataUrl,
    };

    els.saveSiteOptionsBtn.disabled = true;
    els.saveSiteOptionsBtn.textContent = "保存中...";
    try {
      if (state.gasUrl) {
        const res = await callStaffGas(state.gasUrl, {
          action: "saveConfig",
          config: newConfig,
          username: state.username,
          password: state.password,
        });
        if (!res.ok) throw new Error(res.error || "保存に失敗しました");
        state.siteConfig = { ...newConfig, ...(res.config || {}) };
      } else {
        state.siteConfig = newConfig;
      }
      closeSiteOptionsModal();
      showToast("サイト設定を保存しました！お客さん用サイトを再読み込みすると反映されます。");
    } catch (err) {
      showToast(`設定の保存に失敗しました: ${err.message}`);
    } finally {
      els.saveSiteOptionsBtn.disabled = false;
      els.saveSiteOptionsBtn.textContent = "この設定を保存してサイトへ反映";
    }
  });

  // ---------- 年間メンテナンス：パスワード変更 ＆ 申込データ全削除 ----------
  els.optChangePassBtn.addEventListener("click", async () => {
    const p1 = els.optNewStaffPassInput.value.trim();
    const p2 = els.optNewStaffPassConfirmInput.value.trim();
    els.optChangePassError.hidden = true;

    if (p1.length < 6 || p1.length > 64) {
      els.optChangePassError.textContent = "新しいパスワードは6文字以上64文字以内で入力してください。";
      els.optChangePassError.hidden = false;
      return;
    }
    if (p1 !== p2) {
      els.optChangePassError.textContent = "確認用パスワードが一致しません。";
      els.optChangePassError.hidden = false;
      return;
    }

    els.optChangePassBtn.disabled = true;
    els.optChangePassBtn.textContent = "変更中...";
    try {
      if (state.gasUrl) {
        const res = await callStaffGas(state.gasUrl, {
          action: "changePassword",
          username: state.username,
          password: state.password,
          newPassword: p1,
        });
        if (!res.ok) throw new Error(res.error || "パスワード変更に失敗しました。");
      }
      state.password = p1;
      els.optNewStaffPassInput.value = "";
      els.optNewStaffPassConfirmInput.value = "";
      showToast("受付スタッフ用パスワードを変更しました！新しいパスワードをメモしてください。");
    } catch (err) {
      els.optChangePassError.textContent = `変更失敗: ${err.message}`;
      els.optChangePassError.hidden = false;
    } finally {
      els.optChangePassBtn.disabled = false;
      els.optChangePassBtn.textContent = "パスワードを変更する";
    }
  });

  els.optDeleteConfirmInput.addEventListener("input", () => {
    els.optClearAllDataBtn.disabled = els.optDeleteConfirmInput.value.trim() !== "削除";
  });

  els.optClearAllDataBtn.addEventListener("click", async () => {
    if (els.optDeleteConfirmInput.value.trim() !== "削除") return;
    els.optClearDataError.hidden = true;

    const count = state.rawRecords.length;
    const confirmed = window.confirm(
      `本当に申込データ（現在 ${count} 件）をすべて削除しますか？\n削除したデータは元に戻せません。`
    );
    if (!confirmed) return;

    els.optClearAllDataBtn.disabled = true;
    els.optClearAllDataBtn.textContent = "削除中...";
    try {
      if (state.gasUrl) {
        const res = await callStaffGas(state.gasUrl, {
          action: "clearAllData",
          confirmPhrase: "DELETE_ALL",
          username: state.username,
          password: state.password,
        });
        if (!res.ok) throw new Error(res.error || "データ削除に失敗しました。");
      } else {
        localStorage.removeItem(LOCAL_LEDGER_KEY);
      }
      els.optDeleteConfirmInput.value = "";
      await loadLedger();
      els.optCurrentRecordCount.textContent = String(state.rawRecords.length);
      showToast("すべての申込データを削除しました（次年度リセット完了）。");
    } catch (err) {
      els.optClearDataError.textContent = `削除失敗: ${err.message}`;
      els.optClearDataError.hidden = false;
      els.optClearAllDataBtn.disabled = els.optDeleteConfirmInput.value.trim() !== "削除";
    } finally {
      els.optClearAllDataBtn.textContent = "申込データを全削除";
    }
  });

  // ---------- 初期化 ----------
  document.querySelectorAll(".toggle-pass-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-target");
      const input = document.getElementById(targetId);
      if (!input) return;
      const showPlain = input.type === "password";
      input.type = showPlain ? "text" : "password";
      const openIcon = btn.querySelector(".eye-open");
      const closedIcon = btn.querySelector(".eye-closed");
      if (openIcon) openIcon.hidden = showPlain;
      if (closedIcon) closedIcon.hidden = !showPlain;
      btn.setAttribute("aria-pressed", String(showPlain));
      btn.setAttribute("aria-label", showPlain ? "パスワードを隠す" : "パスワードを表示");
    });
  });

  els.loginGasUrlInput.value = state.gasUrl;
  updateSecurityUI();
})();
