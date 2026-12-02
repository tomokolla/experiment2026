/**
 * 実験データ2026 受信用 Apps Script（2026年12月版）
 *
 * このファイルは「実験データ2026」スプレッドシートに紐づいた Apps Script
 * （拡張機能 → Apps Script）の「コード.gs」に、全文を貼り付けて使う。
 * GitHub上のこのファイルは控え（記録用）であり、ここを書き換えても
 * 実際の受信処理は変わらない。
 *
 * 動作：
 *  1. 実験プログラムから {part, submission_id, data} を受け取る
 *  2. 学生1人分のデータを、CSVファイル1枚としてGoogleドライブに保存する
 *       マイドライブ / 実験データ2026_CSV / 1日目_Part1 （または 2日目_Part2）
 *  3. 同じデータを、Partごとの新しいシートに追記する
 *       シート「12月_1日目_Part1」「12月_2日目_Part2」
 *     （5月のデータが入っている元のシートには一切書き込まない）
 *  4. 同じ submission_id が再送信されても、二重に保存しない
 *
 * 初回だけ：エディタ上部の関数選択で「setup」を選んで「実行」し、
 *           Googleドライブへのアクセスを許可する。
 */

var CONFIG = {
  ROOT_FOLDER_NAME: '実験データ2026_CSV',
  PARTS: {
    part1: { sheet: '12月_1日目_Part1', folder: '1日目_Part1' },
    part2: { sheet: '12月_2日目_Part2', folder: '2日目_Part2' }
  },
  // 旧形式（partの指定がないデータ）が届いた場合の行き先
  UNKNOWN: { sheet: '受信_Part不明', folder: 'Part不明' },
  TZ: 'Asia/Tokyo'
};

// シートに書き込む試行の種類（CSVには全試行をそのまま保存する）
var SHEET_TRIAL_TYPES = ['html-keyboard-response', 'html-button-response', 'survey-html-form'];

/** 初回に1回だけ手動で実行：権限の許可と、シート・フォルダの事前作成 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var root = getOrCreateFolder_(DriveApp.getRootFolder(), CONFIG.ROOT_FOLDER_NAME);
  Object.keys(CONFIG.PARTS).forEach(function (k) {
    var p = CONFIG.PARTS[k];
    getOrCreateSheet_(ss, p.sheet);
    getOrCreateFolder_(root, p.folder);
  });
  Logger.log('準備完了：シートとフォルダを確認しました。保存先フォルダ: ' + root.getUrl());
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000); // 多人数が同時に送信しても書き込みが混ざらないようにする
  } catch (err) {
    return json_({ status: 'error', message: 'busy' });
  }

  try {
    var body = JSON.parse(e.postData.contents);
    var part, submissionId, data;
    if (Array.isArray(body)) {           // 旧形式（配列だけ）
      part = null;
      data = body;
      submissionId = 'legacy_' + new Date().getTime();
    } else {
      part = body.part;
      data = body.data || [];
      submissionId = String(body.submission_id || ('noid_' + new Date().getTime()));
    }
    var dest = CONFIG.PARTS[part] || CONFIG.UNKNOWN;

    // ── 1. CSVファイル（1人1枚） ──
    var root = getOrCreateFolder_(DriveApp.getRootFolder(), CONFIG.ROOT_FOLDER_NAME);
    var folder = getOrCreateFolder_(root, dest.folder);

    // 再送信の判定：同じ submission_id のファイルが既にあれば保存済み
    var safeId = submissionId.replace(/[^A-Za-z0-9_\-]/g, '');
    var existing = folder.searchFiles('title contains "' + safeId + '"');
    if (existing.hasNext()) {
      return json_({ status: 'success', duplicate: true });
    }

    var name = '';
    for (var i = 0; i < data.length; i++) {
      if (data[i].participant_name) { name = String(data[i].participant_name); break; }
    }
    var safeName = name.replace(/[\\\/:*?"<>|\s]/g, '').slice(0, 30) || '名前なし';
    var stamp = Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyyMMdd_HHmmss');
    var fileName = dest.folder + '_' + stamp + '_' + safeName + '_' + safeId + '.csv';

    var csvSaved = false, sheetSaved = false, errors = [];
    try {
      // 先頭のBOMでExcelでも文字化けせずに開ける
      folder.createFile(fileName, '﻿' + toCsv_(data), MimeType.CSV);
      csvSaved = true;
    } catch (err) {
      errors.push('csv: ' + err);
    }

    // ── 2. スプレッドシート（Partごとのシート） ──
    try {
      var sheet = getOrCreateSheet_(SpreadsheetApp.getActiveSpreadsheet(), dest.sheet);
      var rows = data.filter(function (r) { return SHEET_TRIAL_TYPES.indexOf(r.trial_type) !== -1; });
      rows.forEach(function (r) { r.submission_id = submissionId; });
      appendRows_(sheet, rows);
      sheetSaved = true;
    } catch (err) {
      errors.push('sheet: ' + err);
    }

    if (csvSaved || sheetSaved) {
      return json_({ status: 'success', csv: csvSaved, sheet: sheetSaved, errors: errors });
    }
    return json_({ status: 'error', errors: errors });
  } catch (err) {
    return json_({ status: 'error', message: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// ── 以下、補助関数 ──────────────────────────────────────────

function appendRows_(sheet, rows) {
  if (rows.length === 0) return;
  var header;
  if (sheet.getLastRow() === 0) {
    header = [];
  } else {
    header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  }
  var headerChanged = false;
  rows.forEach(function (r) {
    Object.keys(r).forEach(function (k) {
      if (header.indexOf(k) === -1) { header.push(k); headerChanged = true; }
    });
  });
  if (headerChanged) {
    sheet.getRange(1, 1, 1, header.length).setValues([header]);
  }
  var values = rows.map(function (r) {
    return header.map(function (k) {
      var v = r[k];
      if (v === undefined || v === null) return '';
      if (typeof v === 'object') return JSON.stringify(v);
      return v;
    });
  });
  // 1行ずつではなくまとめて書き込む（速くて取りこぼしにくい）
  sheet.getRange(sheet.getLastRow() + 1, 1, values.length, header.length).setValues(values);
}

function toCsv_(data) {
  var header = [];
  data.forEach(function (r) {
    Object.keys(r).forEach(function (k) { if (header.indexOf(k) === -1) header.push(k); });
  });
  var lines = [header.map(csvCell_).join(',')];
  data.forEach(function (r) {
    lines.push(header.map(function (k) { return csvCell_(r[k]); }).join(','));
  });
  return lines.join('\r\n');
}

// カンマ・改行・引用符を含む値も列がずれないように処理する
function csvCell_(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') v = JSON.stringify(v);
  var s = String(v);
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function getOrCreateFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
