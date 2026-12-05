/**
 * 第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛
 * 【運営受付専用】Google Apps Script (StaffReception.gs)
 *
 * ■ アクセス制御（2段階セキュリティ）
 * 1. 当日受付アクセス（複数スタッフ用）：
 *    スクリプトプロパティ「STAFF_USERNAME」「STAFF_PASSWORD」による
 *    ユーザー名＋パスワード認証で、QRチェックインと人数累計・暗号化台帳取得を許可します。
 * 2. 個人情報の閲覧（責任者のみ）：
 *    スプレッドシート内にはE2EE暗号文しか保存されておらず、受付スタッフの端末では
 *    氏名は復号できません。氏名を確認する責任者端末でのみ「秘密鍵ファイル＋パスフレーズ」で
 *    ブラウザのメモリ上に復号します。
 *
 * ■ スクリプトプロパティ設定（プロジェクトの設定 → スクリプトプロパティ）
 * - STAFF_USERNAME : 受付用ユーザー名（初期値: reception）
 * - STAFF_PASSWORD : 受付用パスワード（初期値: souai58 ※本番前に必ず変更してください）
 */

const SHEET_NAME = "暗号化チケット台帳";
const CONFIG_SHEET_NAME = "演奏会設定";
const SPREADSHEET_ID = "1kNphpe_19qeq9oPm2vQri_TKE7yhc7v2atpTZxCOeiQ";
const HEADERS_LEN = 8;

const DEFAULT_USERNAME = "reception";
const DEFAULT_PASSWORD = "souai58";

function constantTimeEquals(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (!s1 || s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function isStaffAuthorized(payload) {
  const props = PropertiesService.getScriptProperties();
  const expectedUser = props.getProperty("STAFF_USERNAME") || DEFAULT_USERNAME;
  const expectedPass = props.getProperty("STAFF_PASSWORD") || DEFAULT_PASSWORD;

  // ユーザー名＋パスワード認証
  if (payload.username && payload.password) {
    return (
      constantTimeEquals(payload.username, expectedUser) &&
      constantTimeEquals(payload.password, expectedPass)
    );
  }

  // 旧APIトークン方式との後方互換
  const expectedToken = props.getProperty("STAFF_API_TOKEN") || "";
  if (expectedToken && payload.apiToken) {
    return constantTimeEquals(payload.apiToken, expectedToken);
  }

  return false;
}

function formatJstCell(val) {
  if (!val) return "";
  if (val instanceof Date) {
    return Utilities.formatDate(val, "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
  }
  const s = String(val).trim();
  if (!s) return "";
  // 既存の ISO (UTC) 文字列も日本時間へ変換して返す
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      return Utilities.formatDate(d, "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    }
  }
  return s;
}

function readConcertConfig(ss) {
  const sheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  const map = {};
  if (sheet && sheet.getLastRow() >= 2) {
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
    for (let i = 0; i < values.length; i++) {
      const k = String(values[i][0] || "").trim();
      const v = String(values[i][1] || "").trim();
      if (k) map[k] = v;
    }
  }
  return {
    concertTitle: map["公演名"] || "第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛",
    concertSubtitleEn: map["英語サブタイトル"] || "THE 58TH ANNUAL REGULAR CONCERT — SOUAI",
    editionNumber: map["回数"] || "58",
    sealText: map["印章文字"] || "奏愛",
    concertDate: map["開催日"] || "令和9年5月3日（月・祝）",
    concertTime: map["開場・開演時間"] || "開場 17:00 ／ 開演 18:00",
    concertVenue: map["会場名"] || "アクロス福岡シンフォニーホール",
    acceptingStatus: map["申込受付ステータス"] || "受付中",
    themePrimary: map["テーマメイン色"] || "#0b162c",
    themeAccent: map["テーマアクセント色"] || "#b89246",
    themeBg: map["テーマ背景色"] || "#f3efe6",
    logoDataUrl: map["ロゴ画像"] || "",
    publicKeyJwkText: map["公開鍵(JWK)"] || "",
  };
}

function saveConcertConfig(ss, cfg) {
  let sheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG_SHEET_NAME);
  }
  const rows = [
    ["項目（変更しないでください）", "設定値（運営サイトのオプション画面から自動更新されます）"],
    ["公演名", String(cfg.concertTitle || "").slice(0, 120)],
    ["英語サブタイトル", String(cfg.concertSubtitleEn || "").slice(0, 120)],
    ["回数", String(cfg.editionNumber || "58").slice(0, 10)],
    ["印章文字", String(cfg.sealText || "").slice(0, 10)],
    ["開催日", String(cfg.concertDate || "").slice(0, 60)],
    ["開場・開演時間", String(cfg.concertTime || "").slice(0, 60)],
    ["会場名", String(cfg.concertVenue || "").slice(0, 100)],
    ["申込受付ステータス", cfg.acceptingStatus === "停止中" ? "停止中" : "受付中"],
    ["テーマメイン色", String(cfg.themePrimary || "#0b162c").slice(0, 20)],
    ["テーマアクセント色", String(cfg.themeAccent || "#b89246").slice(0, 20)],
    ["テーマ背景色", String(cfg.themeBg || "#f3efe6").slice(0, 20)],
    ["ロゴ画像", String(cfg.logoDataUrl || "").slice(0, 45000)],
    ["公開鍵(JWK)", String(cfg.publicKeyJwkText || "").slice(0, 4000)],
  ];
  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  sheet.getRange(1, 1, 1, 2)
    .setBackground("#0B162C")
    .setFontColor("#F6F3EC")
    .setFontWeight("bold");
  sheet.setColumnWidth(1, 220);
  sheet.setColumnWidth(2, 520);
  sheet.setFrozenRows(1);
  return readConcertConfig(ss);
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return jsonResponse({ ok: false, error: "Unauthorized" });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const payload = JSON.parse(e.postData.contents || "{}");

    if (!isStaffAuthorized(payload)) {
      return jsonResponse({
        ok: false,
        code: "UNAUTHORIZED",
        error: "ユーザー名またはパスワードが正しくありません。",
      });
    }

    const ss = SPREADSHEET_ID
      ? SpreadsheetApp.openById(SPREADSHEET_ID)
      : SpreadsheetApp.getActiveSpreadsheet();

    if (payload.action === "saveConfig") {
      const updated = saveConcertConfig(ss, payload.config || {});
      return jsonResponse({ ok: true, config: updated });
    }

    if (payload.action === "changePassword") {
      const newPass = String(payload.newPassword || "").trim();
      if (newPass.length < 6 || newPass.length > 64) {
        return jsonResponse({
          ok: false,
          error: "新しいパスワードは6文字以上64文字以内で設定してください。",
        });
      }
      PropertiesService.getScriptProperties().setProperty("STAFF_PASSWORD", newPass);
      return jsonResponse({ ok: true, code: "PASSWORD_CHANGED" });
    }

    if (payload.action === "clearAllData") {
      if (payload.confirmPhrase !== "DELETE_ALL") {
        return jsonResponse({ ok: false, error: "確認フレーズが一致しません。" });
      }
      const targetSheet = ss.getSheetByName(SHEET_NAME);
      let deletedCount = 0;
      if (targetSheet && targetSheet.getLastRow() > 1) {
        const rowsToClear = targetSheet.getLastRow() - 1;
        const colsToClear = Math.max(HEADERS_LEN, targetSheet.getLastColumn());
        targetSheet.getRange(2, 1, rowsToClear, colsToClear).clearContent();
        deletedCount = rowsToClear;
      }
      return jsonResponse({ ok: true, code: "DATA_CLEARED", deletedCount });
    }

    const sheet = ss.getSheetByName(SHEET_NAME);

    if (!sheet || sheet.getLastRow() <= 1) {
      if (payload.action === "list" || payload.action === "login") {
        return jsonResponse({ ok: true, records: [], config: readConcertConfig(ss) });
      }
      return jsonResponse({ ok: false, code: "NOT_FOUND", error: "台帳にデータがありません。" });
    }

    const lastRow = sheet.getLastRow();
    const values = sheet.getRange(2, 1, lastRow - 1, HEADERS_LEN).getValues();

    if (payload.action === "list" || payload.action === "login") {
      const records = values
        .filter((row) => String(row[0] || "").trim() !== "")
        .map((row) => {
          const st = String(row[5] || "");
          const status = st === "入場済" ? "used" : st === "キャンセル" ? "cancelled" : "unused";
          return {
            ticketId: String(row[0]),
            groupId: String(row[1]),
            role: String(row[2]),
            relation: String(row[3]),
            encryptedProfile: String(row[4]),
            status,
            createdAt: formatJstCell(row[6]),
            checkedInAt: formatJstCell(row[7]) || null,
          };
        })
        .reverse();
      return jsonResponse({ ok: true, records, config: readConcertConfig(ss) });
    }

    if (payload.action === "cancel") {
      const targetId = String(payload.ticketId || "").trim().toUpperCase();
      for (let i = 0; i < values.length; i++) {
        if (String(values[i][0] || "").trim().toUpperCase() === targetId) {
          if (String(values[i][5]) === "入場済") {
            return jsonResponse({ ok: false, error: "入場済みのチケットはキャンセルできません。" });
          }
          sheet.getRange(i + 2, 6).setValue("キャンセル");
          return jsonResponse({ ok: true, code: "CANCELLED", ticketId: targetId });
        }
      }
      return jsonResponse({ ok: false, code: "NOT_FOUND", error: "登録されていません。" });
    }

    if (payload.action === "checkin") {
      const targetId = String(payload.ticketId || "").trim().toUpperCase();
      for (let i = 0; i < values.length; i++) {
        if (String(values[i][0] || "").trim().toUpperCase() === targetId) {
          const record = {
            ticketId: String(values[i][0]),
            groupId: String(values[i][1]),
            role: String(values[i][2]),
            relation: String(values[i][3]),
            encryptedProfile: String(values[i][4]),
          };
          const currentStatus = String(values[i][5] || "");
          if (currentStatus === "キャンセル") {
            return jsonResponse({ ok: false, code: "CANCELLED", record });
          }
          if (currentStatus === "入場済") {
            return jsonResponse({
              ok: false,
              code: "ALREADY_USED",
              record,
              checkedInAt: formatJstCell(values[i][7]) || null,
            });
          }
          const nowJst = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
          sheet.getRange(i + 2, 6).setValue("入場済");
          sheet.getRange(i + 2, 8).setValue(nowJst);
          return jsonResponse({ ok: true, code: "CHECKED_IN", record, checkedInAt: nowJst });
        }
      }
      return jsonResponse({ ok: false, code: "NOT_FOUND", error: "登録されていません。" });
    }

    return jsonResponse({ ok: false, error: "不明なアクションです。" });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
