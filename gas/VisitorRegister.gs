/**
 * 第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛
 * 【来場者申込専用】Google Apps Script (VisitorRegister.gs) - ゼロコード設定シート対応版
 *
 * ■ ゼロコード運用（毎年コード編集不要）
 * - 初回実行時に「演奏会設定」シートを自動作成します。
 * - 来年以降は「演奏会設定」シートのB列（公演名・日時・会場・公開鍵・受付ステータス等）を
 *   書き換えるだけで、サイトもチケット画像も自動で来年度仕様に切り替わります。
 * - doGet() は公開用の「演奏会設定」のみを返し、名簿データは一切返しません。
 */

const SHEET_NAME = "暗号化チケット台帳";
const CONFIG_SHEET_NAME = "演奏会設定";

const HEADERS = [
  "チケットID",
  "グループID",
  "役割",
  "ご来場区分",
  "暗号化氏名データ(E2EE)",
  "ステータス",
  "申込日時",
  "入場日時",
];

const DEFAULT_CONFIG_ROWS = [
  ["項目（変更しないでください）", "設定値（ここを書き換えるだけでサイトに反映されます）"],
  ["公演名", "第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛"],
  ["英語サブタイトル", "THE 58TH ANNUAL REGULAR CONCERT — SOUAI"],
  ["回数", "58"],
  ["印章文字", "奏愛"],
  ["開催日", "令和9年5月3日（月・祝）"],
  ["開場・開演時間", "開場 17:00 ／ 開演 18:00"],
  ["会場名", "アクロス福岡シンフォニーホール"],
  ["申込受付ステータス", "受付中"],
  ["テーマメイン色", "#0b162c"],
  ["テーマアクセント色", "#b89246"],
  ["テーマ背景色", "#f3efe6"],
  ["ロゴ画像", ""],
  ["公開鍵(JWK)", ""],
];

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length)
      .setBackground("#0B162C")
      .setFontColor("#F6F3EC")
      .setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getOrCreateConfigSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG_SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, DEFAULT_CONFIG_ROWS.length, 2).setValues(DEFAULT_CONFIG_ROWS);
    sheet.getRange(1, 1, 1, 2)
      .setBackground("#0B162C")
      .setFontColor("#F6F3EC")
      .setFontWeight("bold");
    sheet.setColumnWidth(1, 220);
    sheet.setColumnWidth(2, 520);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readPublicConfig() {
  const sheet = getOrCreateConfigSheet();
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow >= 2) {
    const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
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

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * GET: 公開用の「演奏会設定」のみを返却（個人情報は一切含まない）
 */
function doGet() {
  try {
    const config = readPublicConfig();
    return jsonResponse({ ok: true, config });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

/**
 * POST: 来場者申込（書き込み専用・暗号文のみ保存）
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const payload = JSON.parse(e.postData.contents || "{}");
    if (payload.action !== "register") {
      return jsonResponse({ ok: false, error: "許可されていない操作です。" });
    }

    const config = readPublicConfig();
    if (config.acceptingStatus !== "受付中") {
      return jsonResponse({ ok: false, error: "現在、事前チケット申込の受付を停止しています。" });
    }

    const records = Array.isArray(payload.records) ? payload.records : [];
    if (records.length === 0 || records.length > 10) {
      return jsonResponse({ ok: false, error: "申込人数が不正です（1〜10名）。" });
    }

    const sheet = getOrCreateSheet();
    const nowJst = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");

    const rows = records.map((r) => [
      String(r.ticketId || "").slice(0, 40),
      String(r.groupId || "").slice(0, 40),
      String(r.role || "同伴者").slice(0, 20),
      String(r.relation || "一般のお客様").slice(0, 30),
      String(r.encryptedProfile || "").slice(0, 4000),
      "未入場",
      nowJst,
      "",
    ]);

    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEADERS.length).setValues(rows);
    return jsonResponse({ ok: true, count: rows.length });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
