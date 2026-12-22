(() => {
  "use strict";

  // =========================================================================
  // 本番公開時の設定（運営専用サイトで生成した公開鍵と申込専用GAS URLを貼る）
  // =========================================================================
  const VISITOR_GAS_URL = "https://script.google.com/macros/s/AKfycbxpE8uh70e_h9aImgN1gEWDKlYETPG-QFrMao_GgAxneibKTs_wRrxO2OrQrpT2UgiX/exec";
  const PUBLIC_ENCRYPTION_KEY_JWK = {"alg":"RSA-OAEP-256","e":"AQAB","ext":true,"key_ops":["encrypt"],"kty":"RSA","n":"ld71yQYHbpcf5I7OPGKi-LzBNF_mPlfXK6hkhniPcf2_nVfGysDAnfA-JreuIc8rC_boDDbyKL8IL39y7bbZFLS-b37e2ytcvfbwoeEfYbDiHADmmz3E_PKAimrYbUsf9mLAihMVnVdsGpVnsi2BrkdlMZlgkZeuKalomZqwzwxI7NSkTHjXJ5Pzox_B0b8uSb11Ef5QjENq8lJHVsqUATLnsUcWR4oY74mpM6_O1MXlV2279GJFn2mWvjY7z1B7_tsowH7y_OMtya8n_Pqnx7e5ACvH-qDUkBrbI_LVLzA9CrWkOj19hS1NN5mAfHb-vr6tD71NtCBR-zF23LsnyQ"};

  // ローカルテスト連携用キー（同一ブラウザで運営サイトと暗号化テストを行うため）
  const LOCAL_LEDGER_KEY = "souai58_e2ee_ledger_v1";
  const LOCAL_PUBKEY_KEY = "souai58_e2ee_public_key_jwk_v1";
  // この端末自身の直近発行チケット再表示用（他人データは入らない）
  const MY_LAST_TICKETS_KEY = "souai58_my_last_tickets_v1";

  // 演奏会設定（スプレッドシートの「演奏会設定」シートから自動で上書きされます）
  const concertConfig = {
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
    remotePublicKeyJwk: null,
  };
  const MAX_COMPANIONS = 9;

  // ---------- 暗号化ユーティリティ（公開鍵のみ：暗号化専用・復号不可） ----------
  function bytesToBase64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function getActivePublicKeyJwk() {
    if (concertConfig.remotePublicKeyJwk) return concertConfig.remotePublicKeyJwk;
    if (PUBLIC_ENCRYPTION_KEY_JWK) return PUBLIC_ENCRYPTION_KEY_JWK;
    try {
      const raw = localStorage.getItem(LOCAL_PUBKEY_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * RSA-OAEP (2048bit / SHA-256) + AES-256-GCM ハイブリッド暗号化
   * サーバーには暗号文のみを送信し、平文の個人情報を一切残さない。
   */
  async function encryptProfileWithPublicKey(profileObj, publicKeyJwk) {
    const rsaPubKey = await window.crypto.subtle.importKey(
      "jwk",
      publicKeyJwk,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"]
    );

    const aesKey = await window.crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt"]
    );

    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const plainBytes = new TextEncoder().encode(JSON.stringify(profileObj));
    const cipherBuf = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plainBytes);

    const rawAesKey = await window.crypto.subtle.exportKey("raw", aesKey);
    const wrappedKeyBuf = await window.crypto.subtle.encrypt({ name: "RSA-OAEP" }, rsaPubKey, rawAesKey);

    const envelope = {
      v: 1,
      alg: "RSA-OAEP-256+A256GCM",
      ek: bytesToBase64Url(new Uint8Array(wrappedKeyBuf)),
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(new Uint8Array(cipherBuf)),
    };
    return `ENCv1:${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(envelope)))}`;
  }

  // ---------- 一般ユーティリティ ----------
  function randomCode(length) {
    const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    const arr = new Uint8Array(length);
    window.crypto.getRandomValues(arr);
    let out = "";
    for (let i = 0; i < length; i++) out += chars[arr[i] % chars.length];
    return out;
  }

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

  function saveEncryptedRecordsLocally(records) {
    try {
      const existing = JSON.parse(localStorage.getItem(LOCAL_LEDGER_KEY) || "[]");
      const merged = [...records, ...(Array.isArray(existing) ? existing : [])];
      localStorage.setItem(LOCAL_LEDGER_KEY, JSON.stringify(merged));
    } catch {
      // ignore
    }
  }

  async function sendEncryptedRecordsToGas(records) {
    const res = await fetch(VISITOR_GAS_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "register", records }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "登録に失敗しました");
  }

  // ---------- DOM & 状態 ----------
  const state = {
    issuedBatch: [],
    activeIndex: 0,
    previewRecord: null,
    previewDataUrl: "",
    toastTimer: null,
  };

  const els = {
    e2eeStatusPill: document.getElementById("e2eeStatusPill"),
    e2eeStatusText: document.getElementById("e2eeStatusText"),
    keyMissingBanner: document.getElementById("keyMissingBanner"),
    closedBanner: document.getElementById("closedBanner"),
    headerSubtitleEn: document.getElementById("headerSubtitleEn"),
    headerConcertTitle: document.getElementById("headerConcertTitle"),
    brandDefaultSvg: document.getElementById("brandDefaultSvg"),
    brandLogoImg: document.getElementById("brandLogoImg"),
    heroLogoImg: document.getElementById("heroLogoImg"),
    heroSubtitleEn: document.getElementById("heroSubtitleEn"),
    heroConcertTitle: document.getElementById("heroConcertTitle"),
    heroConcertMeta: document.getElementById("heroConcertMeta"),
    ticketConcertTitle: document.getElementById("ticketConcertTitle"),
    ticketDateVal: document.getElementById("ticketDateVal"),
    ticketTimeVal: document.getElementById("ticketTimeVal"),
    ticketVenueVal: document.getElementById("ticketVenueVal"),
    ticketSealEdition: document.getElementById("ticketSealEdition"),
    ticketSealText: document.getElementById("ticketSealText"),
    savedTicketsBanner: document.getElementById("savedTicketsBanner"),
    savedTicketsSummary: document.getElementById("savedTicketsSummary"),
    restoreSavedTicketsBtn: document.getElementById("restoreSavedTicketsBtn"),
    clearSavedTicketsBtn: document.getElementById("clearSavedTicketsBtn"),

    applyForm: document.getElementById("applyForm"),
    applySubmitBtn: document.getElementById("applySubmitBtn"),
    repNameInput: document.getElementById("repNameInput"),
    repNameError: document.getElementById("repNameError"),
    companionsList: document.getElementById("companionsList"),
    addCompanionBtn: document.getElementById("addCompanionBtn"),
    liveCountBadge: document.getElementById("liveCountBadge"),
    phoneLast4Input: document.getElementById("phoneLast4Input"),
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

    ticketImageModal: document.getElementById("ticketImageModal"),
    ticketImagePreviewEl: document.getElementById("ticketImagePreviewEl"),
    closeTicketImageModalBtn: document.getElementById("closeTicketImageModalBtn"),
    shareTicketImageBtn: document.getElementById("shareTicketImageBtn"),
    directDownloadTicketBtn: document.getElementById("directDownloadTicketBtn"),

    toast: document.getElementById("toast"),
  };

  function showToast(msg) {
    clearTimeout(state.toastTimer);
    els.toast.textContent = msg;
    els.toast.hidden = false;
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 3200);
  }

  function adjustHexColor(hex, amount) {
    const clean = String(hex || "").replace("#", "");
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
    const clamp = (v) => Math.max(0, Math.min(255, v));
    const r = clamp(parseInt(clean.slice(0, 2), 16) + amount);
    const g = clamp(parseInt(clean.slice(2, 4), 16) + amount);
    const b = clamp(parseInt(clean.slice(4, 6), 16) + amount);
    return `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  }

  function applyThemeAndLogo() {
    const root = document.documentElement;
    if (/^#[0-9a-fA-F]{6}$/.test(concertConfig.themePrimary)) {
      root.style.setProperty("--navy-deep", concertConfig.themePrimary);
      root.style.setProperty("--navy-main", adjustHexColor(concertConfig.themePrimary, 14));
      root.style.setProperty("--navy-soft", adjustHexColor(concertConfig.themePrimary, 28));
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) metaTheme.setAttribute("content", concertConfig.themePrimary);
    }
    if (/^#[0-9a-fA-F]{6}$/.test(concertConfig.themeAccent)) {
      root.style.setProperty("--gold-main", concertConfig.themeAccent);
      root.style.setProperty("--gold-light", adjustHexColor(concertConfig.themeAccent, 38));
      root.style.setProperty("--gold-dark", adjustHexColor(concertConfig.themeAccent, -30));
    }
    if (/^#[0-9a-fA-F]{6}$/.test(concertConfig.themeBg)) {
      root.style.setProperty("--bg-page", concertConfig.themeBg);
    }

    const hasLogo = Boolean(concertConfig.logoDataUrl && concertConfig.logoDataUrl.startsWith("data:image/"));
    if (els.brandDefaultSvg) els.brandDefaultSvg.hidden = hasLogo;
    if (els.brandLogoImg) {
      els.brandLogoImg.hidden = !hasLogo;
      if (hasLogo) els.brandLogoImg.src = concertConfig.logoDataUrl;
    }
    if (els.heroLogoImg) {
      els.heroLogoImg.hidden = !hasLogo;
      if (hasLogo) els.heroLogoImg.src = concertConfig.logoDataUrl;
    }
  }

  function applyConcertConfigToUI() {
    document.title = `${concertConfig.concertTitle} | デジタルチケット申込`;
    if (els.headerSubtitleEn) els.headerSubtitleEn.textContent = concertConfig.concertSubtitleEn;
    if (els.headerConcertTitle) els.headerConcertTitle.textContent = concertConfig.concertTitle;
    if (els.heroSubtitleEn) els.heroSubtitleEn.textContent = concertConfig.concertSubtitleEn;
    if (els.heroConcertTitle) els.heroConcertTitle.textContent = concertConfig.concertTitle;
    if (els.heroConcertMeta) {
      els.heroConcertMeta.textContent = `${concertConfig.concertDate} ${concertConfig.concertTime}　${concertConfig.concertVenue}`;
    }
    if (els.ticketConcertTitle) els.ticketConcertTitle.textContent = concertConfig.concertTitle;
    if (els.ticketDateVal) els.ticketDateVal.textContent = concertConfig.concertDate;
    if (els.ticketTimeVal) els.ticketTimeVal.textContent = concertConfig.concertTime;
    if (els.ticketVenueVal) els.ticketVenueVal.textContent = concertConfig.concertVenue;
    if (els.ticketSealEdition) els.ticketSealEdition.textContent = `${concertConfig.editionNumber}TH`;
    if (els.ticketSealText) els.ticketSealText.textContent = concertConfig.sealText;

    const isClosed = concertConfig.acceptingStatus !== "受付中";
    if (els.closedBanner) els.closedBanner.hidden = !isClosed;
    applyThemeAndLogo();
    updateEncryptionBanner();
  }

  async function loadRemoteConcertConfig() {
    if (!VISITOR_GAS_URL) return;
    try {
      const res = await fetch(VISITOR_GAS_URL, { method: "GET" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.ok || !data.config) return;
      const c = data.config;
      if (c.concertTitle) concertConfig.concertTitle = c.concertTitle;
      if (c.concertSubtitleEn) concertConfig.concertSubtitleEn = c.concertSubtitleEn;
      if (c.editionNumber) concertConfig.editionNumber = String(c.editionNumber).replace(/\D/g, "") || "58";
      if (c.sealText) concertConfig.sealText = c.sealText;
      if (c.concertDate) concertConfig.concertDate = c.concertDate;
      if (c.concertTime) concertConfig.concertTime = c.concertTime;
      if (c.concertVenue) concertConfig.concertVenue = c.concertVenue;
      if (c.acceptingStatus) concertConfig.acceptingStatus = c.acceptingStatus;
      if (c.themePrimary) concertConfig.themePrimary = c.themePrimary;
      if (c.themeAccent) concertConfig.themeAccent = c.themeAccent;
      if (c.themeBg) concertConfig.themeBg = c.themeBg;
      if (c.logoDataUrl !== undefined) concertConfig.logoDataUrl = c.logoDataUrl;
      if (c.publicKeyJwkText) {
        try {
          concertConfig.remotePublicKeyJwk = JSON.parse(c.publicKeyJwkText);
        } catch {
          // ignore malformed key
        }
      }
      applyConcertConfigToUI();
    } catch {
      // オフライン・通信失敗時はデフォルト設定で継続
    }
  }

  function updateEncryptionBanner() {
    const pubKey = getActivePublicKeyJwk();
    const ready = Boolean(pubKey);
    const isClosed = concertConfig.acceptingStatus !== "受付中";
    els.keyMissingBanner.hidden = ready;
    if (els.e2eeStatusPill) els.e2eeStatusPill.classList.toggle("is-unconfigured", !ready);
    if (els.e2eeStatusText) els.e2eeStatusText.textContent = ready ? "暗号化保護（E2EE有効）" : "公開鍵未設定";
    els.applySubmitBtn.disabled = !ready || isClosed;
    if (isClosed) {
      els.applySubmitBtn.textContent = "現在、申込受付を停止しています";
    } else if (!els.applySubmitBtn.textContent.includes("発行中")) {
      els.applySubmitBtn.textContent = "個別デジタルチケットを発行する";
    }
  }

  // ---------- 同伴者入力 ----------
  function addCompanionField() {
    const count = els.companionsList.querySelectorAll(".companion-row").length;
    if (count >= MAX_COMPANIONS) {
      showToast(`同伴者は最大${MAX_COMPANIONS}名まで追加できます。`);
      return;
    }
    const row = document.createElement("div");
    row.className = "companion-row";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "form-input companion-input";
    input.placeholder = `同伴者 ${count + 1} の氏名（任意）`;
    input.maxLength = 40;
    input.addEventListener("input", updateLiveCount);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "remove-companion-btn";
    del.setAttribute("aria-label", "削除");
    del.textContent = "×";
    del.addEventListener("click", () => {
      row.remove();
      els.companionsList.querySelectorAll(".companion-input").forEach((el, i) => {
        el.placeholder = `同伴者 ${i + 1} の氏名（任意）`;
      });
      updateLiveCount();
    });

    row.appendChild(input);
    row.appendChild(del);
    els.companionsList.appendChild(row);
    updateLiveCount();
  }

  function getFormNames() {
    const rep = els.repNameInput.value.trim();
    const companions = Array.from(els.companionsList.querySelectorAll(".companion-input"))
      .map((el) => el.value.trim())
      .filter(Boolean);
    return { rep, companions };
  }

  function updateLiveCount() {
    const { rep, companions } = getFormNames();
    const total = Math.max(1, (rep ? 1 : 0) + companions.length);
    els.liveCountBadge.textContent = `計 ${total} 名（個別券 ${total}枚）`;
  }

  // ---------- 暗号化申込＆チケット発行 ----------
  async function handleSubmit(e) {
    e.preventDefault();
    const pubKey = getActivePublicKeyJwk();
    if (!pubKey) {
      showToast("公開鍵が未設定のため申込できません。");
      return;
    }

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
    els.applySubmitBtn.disabled = true;
    els.applySubmitBtn.classList.add("is-loading");
    els.applySubmitBtn.textContent = "チケットを発行中...（少々お待ちください）";
    showToast("チケットを発行しています...");

    try {
      const groupCode = randomCode(6);
      const groupId = `GRP-${groupCode}`;
      const relation = els.relationSelect.value;
      const phoneLast4 = (els.phoneLast4Input.value || "").replace(/\D/g, "").slice(0, 4);
      const jstParts = new Intl.DateTimeFormat("ja-JP", {
        timeZone: "Asia/Tokyo",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
      }).formatToParts(new Date());
      const jpGet = (t) => jstParts.find((p) => p.type === t)?.value || "00";
      const nowIso = `${jpGet("year")}/${jpGet("month")}/${jpGet("day")} ${jpGet("hour")}:${jpGet("minute")}:${jpGet("second")}`;

      const members = [
        { name: rep, role: "代表者" },
        ...companions.map((name) => ({ name, role: "同伴者" })),
      ];

      // サーバー送信用レコード（氏名・下4桁はE2EE暗号文のみ・平文は一切含まない）
      const encryptedRecords = [];
      // 画面表示＆PNG保存用
      const displayBatch = [];

      const edPrefix = String(concertConfig.editionNumber || "58").padStart(3, "0");
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        const ticketId = `WB-${edPrefix}-${groupCode}-${String(i + 1).padStart(2, "0")}`;
        const encryptedProfile = await encryptProfileWithPublicKey(
          { name: m.name, representativeName: rep, phoneLast4 },
          pubKey
        );

        encryptedRecords.push({
          ticketId,
          groupId,
          role: m.role,
          relation,
          encryptedProfile,
          status: "unused",
          createdAt: nowIso,
          checkedInAt: null,
        });

        displayBatch.push({
          ticketId,
          groupId,
          name: m.name,
          role: m.role,
          representativeName: rep,
          relation,
        });
      }

      if (VISITOR_GAS_URL) {
        await sendEncryptedRecordsToGas(encryptedRecords);
      } else {
        // ローカルテスト時のみ、暗号化されたレコードだけを共有ストレージに保存（平文は保存しない）
        saveEncryptedRecordsLocally(encryptedRecords);
      }

      state.issuedBatch = displayBatch;
      state.activeIndex = 0;
      saveMyLastTickets(displayBatch);
      updateSavedTicketsBanner();
      renderIssuedTicket();

      if (window.innerWidth <= 920) {
        requestAnimationFrame(() => {
          els.issuedTicketCard.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
      showToast(`✓ 個別デジタルチケット（${displayBatch.length}枚）を発行しました！`);
    } catch (err) {
      showToast(`発行エラー: ${err.message}`);
    } finally {
      els.applySubmitBtn.disabled = false;
      els.applySubmitBtn.classList.remove("is-loading");
      els.applySubmitBtn.textContent = "個別デジタルチケットを発行する";
    }
  }

  function renderIssuedTicket() {
    const batch = state.issuedBatch;
    if (!batch.length) {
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
      batch.forEach((p, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "person-tab" + (idx === state.activeIndex ? " is-active" : "");
        btn.textContent = `${idx + 1}. ${p.name}`;
        btn.addEventListener("click", () => {
          state.activeIndex = idx;
          renderIssuedTicket();
        });
        els.issuedPersonTabs.appendChild(btn);
      });
    }

    const active = batch[state.activeIndex];
    els.activeTicketRole.textContent = active.role;
    els.activeTicketName.textContent = active.name;
    els.activeTicketGroupMeta.textContent = isMultiple
      ? `申込グループ: ${active.representativeName} 様（全${batch.length}名中 ${state.activeIndex + 1}人目）`
      : "個別入場チケット";
    els.activeTicketRelation.textContent = active.relation;
    els.activeTicketId.textContent = active.ticketId;
    els.saveCurrentQrLabel.textContent = `${active.name} 様のデジタルチケット画像を保存`;

    els.visitorQrCanvasWrap.innerHTML = "";
    const qrCanvas = buildQrCanvas(active.ticketId, 220);
    if (qrCanvas) els.visitorQrCanvasWrap.appendChild(qrCanvas);
  }

  // ---------- チケットPNG生成＆スマホ保存 ----------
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
    ctx.fillText(concertConfig.concertTitle, width / 2, 94);

    ctx.fillStyle = "#d5dfec";
    ctx.font = "400 14px 'Zen Kaku Gothic New', sans-serif";
    ctx.fillText(concertConfig.concertSubtitleEn, width / 2, 128);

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
    const drawRow = (label, value, x, y) => {
      ctx.fillStyle = "#7f8999";
      ctx.font = "700 13px 'Zen Kaku Gothic New', sans-serif";
      ctx.fillText(label, x, y);
      ctx.fillStyle = "#0b162c";
      ctx.font = "700 20px 'Shippori Mincho', serif";
      ctx.fillText(value, x, y + 28);
    };
    drawRow("開催日 / DATE", concertConfig.concertDate, 84, 330);
    drawRow("時間 / TIME", concertConfig.concertTime, 370, 330);
    drawRow("会場 / VENUE", concertConfig.concertVenue, 84, 404);
    drawRow("ご来場区分", `${record.relation}（1名様・個別券）`, 84, 474);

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
    ctx.font = "700 22px monospace";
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

  function triggerDownload(dataUrl, record) {
    const safeName = record.name.replace(/[\s/\\:*?"<>|]+/g, "_");
    const link = document.createElement("a");
    link.download = `souai58_ticket_${record.ticketId}_${safeName}.png`;
    link.href = dataUrl;
    link.click();
  }

  async function openImageModal(record) {
    const dataUrl = buildTicketPngDataUrl(record);
    if (!dataUrl) return;
    state.previewRecord = record;
    state.previewDataUrl = dataUrl;
    els.ticketImagePreviewEl.src = dataUrl;

    let canShare = false;
    try {
      if (navigator.share && navigator.canShare) {
        const blob = await (await fetch(dataUrl)).blob();
        const file = new File([blob], `ticket_${record.ticketId}.png`, { type: "image/png" });
        canShare = navigator.canShare({ files: [file] });
      }
    } catch {
      canShare = false;
    }
    els.shareTicketImageBtn.hidden = !canShare;
    els.ticketImageModal.hidden = false;
  }

  // ---------- イベント登録 ----------
  els.repNameInput.addEventListener("input", () => {
    if (els.repNameInput.value.trim()) {
      els.repNameInput.classList.remove("is-invalid");
      els.repNameError.hidden = true;
    }
    updateLiveCount();
  });

  els.addCompanionBtn.addEventListener("click", addCompanionField);
  els.applyForm.addEventListener("submit", handleSubmit);

  els.saveCurrentQrBtn.addEventListener("click", () => {
    const active = state.issuedBatch[state.activeIndex];
    if (!active) return;
    if (window.innerWidth <= 920 || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0)) {
      openImageModal(active);
    } else {
      const url = buildTicketPngDataUrl(active);
      if (url) triggerDownload(url, active);
      showToast(`${active.name} 様のチケット画像を保存しました。`);
    }
  });

  els.saveAllQrBtn.addEventListener("click", () => {
    state.issuedBatch.forEach((rec, i) => {
      setTimeout(() => {
        const url = buildTicketPngDataUrl(rec);
        if (url) triggerDownload(url, rec);
      }, i * 250);
    });
    showToast(`全員分（${state.issuedBatch.length}枚）を保存しています...`);
  });

  els.resetFormBtn.addEventListener("click", () => {
    els.applyForm.reset();
    els.companionsList.innerHTML = "";
    addCompanionField();
    state.issuedBatch = [];
    state.activeIndex = 0;
    renderIssuedTicket();
    updateLiveCount();
    els.repNameInput.focus();
  });

  els.closeTicketImageModalBtn.addEventListener("click", () => { els.ticketImageModal.hidden = true; });
  els.ticketImageModal.addEventListener("click", (e) => {
    if (e.target === els.ticketImageModal) els.ticketImageModal.hidden = true;
  });

  els.shareTicketImageBtn.addEventListener("click", async () => {
    if (!state.previewRecord || !state.previewDataUrl) return;
    try {
      const blob = await (await fetch(state.previewDataUrl)).blob();
      const file = new File([blob], `souai58_${state.previewRecord.ticketId}.png`, { type: "image/png" });
      await navigator.share({ title: concertConfig.concertTitle, files: [file] });
    } catch {
      // ignore abort
    }
  });

  els.directDownloadTicketBtn.addEventListener("click", () => {
    if (!state.previewRecord || !state.previewDataUrl) return;
    triggerDownload(state.previewDataUrl, state.previewRecord);
    showToast("チケット画像をダウンロードしました。");
  });

  // ---------- この端末で発行済みのチケット再表示 ----------
  function saveMyLastTickets(batch) {
    try {
      localStorage.setItem(MY_LAST_TICKETS_KEY, JSON.stringify(batch));
    } catch {
      // ignore
    }
  }

  function loadMyLastTickets() {
    try {
      const raw = localStorage.getItem(MY_LAST_TICKETS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function updateSavedTicketsBanner() {
    const saved = loadMyLastTickets();
    if (saved.length === 0) {
      els.savedTicketsBanner.hidden = true;
      return;
    }
    const repName = saved[0].representativeName || saved[0].name;
    els.savedTicketsSummary.textContent = `${repName} 様ほか計 ${saved.length} 名分（保存し忘れた場合は再登録せずこちらから再表示できます）`;
    els.savedTicketsBanner.hidden = false;
  }

  els.phoneLast4Input.addEventListener("input", () => {
    els.phoneLast4Input.value = els.phoneLast4Input.value.replace(/\D/g, "").slice(0, 4);
  });

  els.restoreSavedTicketsBtn.addEventListener("click", () => {
    const saved = loadMyLastTickets();
    if (saved.length === 0) return;
    state.issuedBatch = saved;
    state.activeIndex = 0;
    renderIssuedTicket();
    if (window.innerWidth <= 920) {
      els.issuedTicketCard.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    showToast(`発行済みのチケット（${saved.length}名分）を再表示しました。`);
  });

  els.clearSavedTicketsBtn.addEventListener("click", () => {
    try { localStorage.removeItem(MY_LAST_TICKETS_KEY); } catch { /* ignore */ }
    updateSavedTicketsBanner();
    showToast("この端末の表示履歴を消去しました。");
  });

  window.addEventListener("storage", (e) => {
    if (e.key === LOCAL_PUBKEY_KEY) updateEncryptionBanner();
  });

  // ---------- 初期化 ----------
  addCompanionField();
  updateLiveCount();
  applyConcertConfigToUI();
  updateSavedTicketsBanner();
  loadRemoteConcertConfig();
})();
