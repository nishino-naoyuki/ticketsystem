/**
 * 第58回筑紫丘高等学校吹奏楽部定期演奏会　奏愛
 * Google スプレッドシート連携用 Google Apps Script (GAS) - セキュリティ強化版
 *
 * 【個人情報保護の仕組み】
 * 1. GET リクエストでは名簿を一切返しません（URL漏洩による名簿流出を防止）。
 * 2. 名簿取得（list）およびチェックイン（checkin）は、スクリプトプロパティに設定した
 *    運営用パスコード（STAFF_PASSCODE）との一致が必須です。
 * 3. 来場者の申込（register）のみ公開で受け付け、書き込み専用として動作します。
 * 4. LockService による排他制御で二重入場を防止します。
 */

const SHEET_NAME = "来場者名簿";
const DEFAULT_PASSCODE = "souai58"; // 初回テスト用。必ずスクリプトプロパティ「STAFF_PASSCODE」で変更してください。
const HEADERS = [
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

function getStaffPasscode() {
  const props = PropertiesService.getScriptProperties();
  return props.getProperty("STAFF_PASSCODE") || DEFAULT_PASSCODE;
}

function isAuthorized(passcode) {
  const expected = String(getStaffPasscode());
  const actual = String(passcode || "");
  if (!expected || expected.length !== actual.length) return false;
  // タイミング攻撃を避ける定時間比較
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  }
  return diff === 0;
}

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

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * GET: 個人情報保護のため名簿データは返却しない
 */
function doGet() {
  return jsonResponse({
    ok: false,
    code: "METHOD_NOT_ALLOWED",
    error: "個人情報保護のため、名簿の閲覧には運営パスコード認証が必要です。",
  });
}

/**
 * POST:
 * - action: "register"  (来場者申込・公開書き込み専用)
 * - action: "list"      (名簿一覧取得・パスコード必須)
 * - action: "checkin"   (個別チェックイン・パスコード必須)
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const payload = JSON.parse(e.postData.contents || "{}");
    const action = payload.action;
    const sheet = getOrCreateSheet();

    // 1. 来場者からの申込（書き込み専用）
    if (action === "register") {
      const records = Array.isArray(payload.attendees) ? payload.attendees : [];
      if (records.length === 0 || records.length > 10) {
        return jsonResponse({ ok: false, error: "申込人数が不正です（1〜10名）。" });
      }

      const rows = records.map((r) => [
        String(r.ticketId || "").slice(0, 40),
        String(r.groupId || "").slice(0, 40),
        String(r.name || "").slice(0, 40),
        String(r.role || "同伴者").slice(0, 20),
        String(r.representativeName || "").slice(0, 40),
        String(r.relation || "一般のお客様").slice(0, 30),
        "未入場",
        r.createdAt || new Date().toISOString(),
        "",
      ]);

      sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEADERS.length).setValues(rows);
      return jsonResponse({ ok: true, count: rows.length });
    }

    // 以降は運営専用API：パスコード必須
    if (!isAuthorized(payload.passcode)) {
      return jsonResponse({
        ok: false,
        code: "UNAUTHORIZED",
        error: "運営パスコードが正しくありません。",
      });
    }

    // 2. 名簿一覧取得（運営専用）
    if (action === "list") {
      const lastRow = sheet.getLastRow();
      if (lastRow <= 1) {
        return jsonResponse({ ok: true, attendees: [] });
      }

      const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
      const attendees = values
        .filter((row) => String(row[0] || "").trim() !== "")
        .map((row) => ({
          ticketId: String(row[0]),
          groupId: String(row[1]),
          name: String(row[2]),
          role: String(row[3]),
          representativeName: String(row[4]),
          relation: String(row[5]),
          status: String(row[6]) === "入場済" ? "used" : "unused",
          createdAt: row[7] ? new Date(row[7]).toISOString() : "",
          checkedInAt: row[8] ? new Date(row[8]).toISOString() : null,
        }))
        .reverse();

      return jsonResponse({ ok: true, attendees });
    }

    // 3. 個別チェックイン（運営専用・1回限り）
    if (action === "checkin") {
      const targetId = String(payload.ticketId || "").trim().toUpperCase();
      if (!targetId) {
        return jsonResponse({ ok: false, code: "INVALID", error: "チケットIDが空です。" });
      }

      const lastRow = sheet.getLastRow();
      if (lastRow <= 1) {
        return jsonResponse({ ok: false, code: "NOT_FOUND", error: "名簿に登録されていません。" });
      }

      const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
      for (let i = 0; i < values.length; i++) {
        const rowId = String(values[i][0] || "").trim().toUpperCase();
        if (rowId === targetId) {
          const currentStatus = String(values[i][6] || "");
          const attendee = {
            ticketId: String(values[i][0]),
            groupId: String(values[i][1]),
            name: String(values[i][2]),
            role: String(values[i][3]),
            representativeName: String(values[i][4]),
            relation: String(values[i][5]),
          };

          if (currentStatus === "入場済") {
            return jsonResponse({
              ok: false,
              code: "ALREADY_USED",
              attendee,
              checkedInAt: values[i][8] ? new Date(values[i][8]).toISOString() : null,
            });
          }

          const nowIso = new Date().toISOString();
          const rowNum = i + 2;
          sheet.getRange(rowNum, 7).setValue("入場済");
          sheet.getRange(rowNum, 9).setValue(nowIso);

          return jsonResponse({
            ok: true,
            code: "CHECKED_IN",
            attendee,
            checkedInAt: nowIso,
          });
        }
      }

      return jsonResponse({ ok: false, code: "NOT_FOUND", error: "名簿に登録されていません。" });
    }

    return jsonResponse({ ok: false, error: "不明なアクションです。" });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
