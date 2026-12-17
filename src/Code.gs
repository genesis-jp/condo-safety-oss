/**
 * ============================================================================
 * 🏢 マンション・集合住宅 安否確認システム (Open Source Edition v2.7)
 * Condo / Apartment Resident Safety Check System — Google Apps Script Backend
 * ============================================================================
 *
 * [v2.7 負荷対策・追加のセキュリティ修正]
 * - 回答保存でシステム全体の鍵を取らない（部屋ごとの行へ直接書き込み）。部屋→行の対応表をキャッシュ
 * - ログイン時の操作記録は鍵なし・シートのみ（監査CSVの全文書き直しは管理操作だけ）
 * - 存在しない部屋番号へのログイン失敗は記録しない（記録の大量書き込みを防ぐ）
 * - PINの連続失敗による停止を「部屋単位」から「端末単位」に変更（他人の部屋を締め出せないように）
 * - 全体マップ公開時も、未ログインの人には他室の状況を返さない。住民には他室の「要救助／回答済み」だけを返す
 * - PINを変えると、その部屋の古いログイン（トークン）は使えなくなる
 * - 初期データ取得を軽量化（キャッシュ、シートの自動補正は管理者表示時のみ）
 * - 部屋番号が分からない管理者を「401号室」扱いにしない。ドライブ全体から同名ファイルを拾う処理を削除
 *
 * [v2.6 セキュリティ強化]
 * - すべての画面用サーバー関数でセッショントークン（HMAC署名）を検証。未ログイン・住民は管理操作不可
 * - 住民のPIN照合をサーバーへ移動。未ログイン時に氏名・メール・PIN・要配慮情報・メモを返さない
 * - 管理者ログインを「Googleアカウント（パスキー）」に変更（別プロジェクト admin-login/ を経由）
 * - スプレッドシートへの数式インジェクション対策、監査ログの操作者をサーバー側で決定
 * - 他サイトへの埋め込み（ALLOWALL）を廃止
 * 導入手順は docs/05_admin_login_setup.md を参照してください。
 *
 * [毎年の年度更新・URL切替手順]
 * 1. スプレッドシートの「m_settings」シートで TERM_TITLE（例: 2027年度 第13期）と ADMIN_ROOMS を更新。
 * 2. 新年度の役員Googleグループを作成・更新し、住民グループのオーナー/マネージャー権限を引き継ぐ。
 * 3. GASエディタ右上「デプロイ ＞ デプロイを管理」から前年度のデプロイを「アーカイブ（削除）」し、
 *    「新しいデプロイ」で新年度専用のWebアプリURLを発行する。
 *
 * [★ 導入時のカスタマイズ箇所 / ★ CUSTOMIZE HERE FOR YOUR BUILDING]
 * 下記の `DEFAULT_CONFIG` ブロックのみ、ご自身のマンション・建物に合わせて書き換えてください。
 * ============================================================================
 */

const DEFAULT_CONFIG = {
  // 1. マンション・建物名称 (Building / Condo Name)
  BUILDING_NAME_JA: 'サンプルレジデンス',
  BUILDING_NAME_EN: 'Sunrise Condominium',

  // 2. 現在の運用期・年度ラベル (Current Board Term / Fiscal Year)
  TERM_TITLE_JA: '2026年度 (第12期)',
  TERM_TITLE_EN: 'FY2026 (Term 12)',

  // 3. Googleドライブ内の保存フォルダ名 (Google Drive Folder Hierarchy)
  DRIVE_ROOT_FOLDER_NAME: '安否確認システム',
  DRIVE_YEAR_FOLDER_NAME: '2026年版',
  DRIVE_DB_FILE_NAME: 'マンション安否確認データベース_2026年度',
  DRIVE_AUDIT_FILE_NAME: '操作監査ログ_2026年度.csv',

  // 4. 理事会・防災委員会のGoogleグループアドレス (Board Admin Group & Resident Group)
  ADMIN_GOOGLE_GROUP: 'your-condo-board@googlegroups.com',
  RESIDENT_GOOGLE_GROUP: '',

  // 5. 各階の戸数・部屋番号設定 (Floor Layout — v2.5: 10階以上・アルファベット・欠番に完全対応)
  //    次の3形式を自由に混在できます:
  //    (A) 数値指定: 12: 15  → 1201〜1215 を自動生成（10階以上のタワーマンションも対応）
  //    (B) 配列指定: 4: ['401','402','403','405'] / 10: ['A-1001','1002B'] / PH: ['PH1','PH2']（欠番・英字・屋上/地下対応）
  //    (C) オブジェクト指定: 12: { count: 10, exclude: [4, 9], prefix: 'A-', suffix: '' }（欠番除外・接頭辞/接尾辞）
  FLOOR_CONFIG: { 7: 8, 6: 11, 5: 15, 4: 16, 3: 17, 2: 16, 1: 14 },

  // 6. 理事・管理者（役員）の部屋番号リスト & 「部屋番号 : Googleメールアドレス」1対1紐付けマスタ
  ADMIN_ROOMS: ['103', '202', '301', '317', '401', '413', '501', '513', '514', '610', '611'],
  ADMIN_ROOM_TO_EMAIL: {
    '103': 'board103@example.com',
    '202': 'board202@example.com',
    '301': 'board301@example.com',
    '317': 'board317@example.com',
    '401': 'board401@example.com',
    '413': 'board413@example.com',
    '501': 'board501@example.com',
    '513': 'board513@example.com',
    '514': 'board514@example.com',
    '610': 'board610@example.com',
    '611': 'board611@example.com'
  },

  // 6-2. [v2.6] 部屋番号に紐づかない管理者アカウント（管理組合の共用アカウント等）: { 'メール': '表示上の部屋番号' }
  //      ※Googleアカウントへのログインによる本人確認が必須です（入力しただけでは入れません）
  EXTRA_ADMIN_EMAILS: {},

  // 7. 一般世帯への全体安否マップ（個人情報マスク済み）の閲覧公開初期値（デフォルト: 非表示）
  ALLOW_RESIDENT_PUBLIC_MAP: false
};

const DEFAULT_TRAINING_ANNOUNCEMENT = '【防災訓練 / Safety Drill】現在、大規模地震を想定したマンション安否確認訓練を実施中です。各世帯は速やかに安否状況を報告してください。';
const DEFAULT_EMERGENCY_ANNOUNCEMENT = 'これは防災訓練ではありません。安全確保ができたらすぐに「アプリ報告」「安否札掲示」のどちらでも結構ですので安否確認報告を行ってください。';

function isTrainingAnnouncementText(msg) {
  const s = String(msg || '').trim();
  if (!s) return false;
  if (s.indexOf('防災訓練ではありません') !== -1 || /not a drill/i.test(s)) return false;
  return (
    s === DEFAULT_TRAINING_ANNOUNCEMENT ||
    s.indexOf('【防災訓練】現在、大規模地震を想定したマンション安否確認訓練を実施中です') === 0 ||
    s.indexOf('【防災訓練 / Safety Drill】現在、大規模地震を想定したマンション安否確認訓練を実施中です') === 0 ||
    s.indexOf('[Safety Drill] We are currently conducting a building-wide earthquake safety drill.') === 0
  );
}

function isEmergencyDefaultAnnouncementText(msg) {
  const s = String(msg || '').trim();
  if (!s) return false;
  return (
    s === DEFAULT_EMERGENCY_ANNOUNCEMENT ||
    s === 'これは防災訓練ではありません。安全確保ができたらすぐにアプリか安否札の掲示かどちらか一方でも結構ですので安否確認を行ってください。' ||
    s === 'This is NOT a drill. Once your safety is secured, please report your status immediately via this app or by displaying your door safety tag (either one is sufficient).'
  );
}

function getSettingValue_(key) {
  const ss = getTargetSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (!sheet || sheet.getLastRow() < 2) return '';
  const keyStr = String(key).trim();
  const rows = sheet.getDataRange().getValues();
  let matched = '';
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === keyStr) {
      matched = (rows[i][1] === undefined || rows[i][1] === null) ? '' : String(rows[i][1]);
    }
  }
  return matched;
}

// スプレッドシート内のシート名定義 (Internal Sheet Names)
const SHEET_NAMES = {
  USERS: 'm_users',
  LOGS: 't_safety_logs',
  STATUS: 't_latest_status',
  SETTINGS: 'm_settings',
  AUDIT_LOGS: 't_audit_logs',
  PASSKEYS: 'm_passkeys'
};

/**
 * [v2.5] 階キーのソート順位を算出（PH/R系 > 数値階 > B地下階）
 */
function getFloorSortRank(floorKey) {
  const s = String(floorKey || '').trim().toUpperCase();
  if (/^(PH|R|RF)/.test(s)) {
    const n = parseInt(s.replace(/[^0-9]/g, ''), 10);
    return 10000 + (isNaN(n) ? 0 : n);
  }
  if (/^B\d+/.test(s)) {
    const n = parseInt(s.replace(/[^0-9]/g, ''), 10);
    return -1 * (isNaN(n) ? 1 : n);
  }
  if (/^M\d+/.test(s)) {
    const n = parseInt(s.replace(/[^0-9]/g, ''), 10);
    return (isNaN(n) ? 1 : n) + 0.5;
  }
  const num = Number(s);
  if (!isNaN(num)) return num;
  return 0;
}

function sortFloorKeysAsc(keys) {
  return keys.slice().sort(function(a, b) {
    const diff = getFloorSortRank(a) - getFloorSortRank(b);
    return diff !== 0 ? diff : String(a).localeCompare(String(b));
  });
}

/**
 * [v2.5] FLOOR_CONFIG の1フロア定義から部屋番号リストを生成（数値・配列・オブジェクト形式対応）
 */
function buildRoomsForFloor(floorKey, spec) {
  const fStr = String(floorKey).trim();
  if (Array.isArray(spec)) {
    return spec.map(function(r) { return String(r).trim(); }).filter(Boolean);
  }
  if (spec && typeof spec === 'object') {
    const count = Number(spec.count || 0);
    const start = Number(spec.start || 1);
    const padDigits = Number(spec.padDigits || 2);
    const prefix = String(spec.prefix || '');
    const suffix = String(spec.suffix || '');
    const excludeList = Array.isArray(spec.exclude) ? spec.exclude.map(function(x) { return String(x).trim().toUpperCase(); }) : [];
    const rooms = [];
    for (let i = start; i < start + count; i++) {
      const seqStr = String(i).padStart(padDigits, '0');
      const room = prefix + fStr + seqStr + suffix;
      if (excludeList.indexOf(String(i)) !== -1 || excludeList.indexOf(seqStr) !== -1 || excludeList.indexOf(room.toUpperCase()) !== -1) {
        continue;
      }
      rooms.push(room);
    }
    return rooms;
  }
  const count = Number(spec || 0);
  const rooms = [];
  for (let i = 1; i <= count; i++) {
    rooms.push(fStr + (i < 10 ? '0' + i : '' + i));
  }
  return rooms;
}

/**
 * [v2.5] 部屋番号から階キーを正確に推定（10階以上・英字付き・地下・PH対応）
 */
function inferFloorFromRoom(roomNumber, floorConfig) {
  const raw = String(roomNumber || '').trim();
  if (!raw) return '1';
  const upper = raw.toUpperCase();

  if (floorConfig && typeof floorConfig === 'object') {
    const keys = Object.keys(floorConfig);
    for (let k = 0; k < keys.length; k++) {
      const rooms = buildRoomsForFloor(keys[k], floorConfig[keys[k]]);
      for (let j = 0; j < rooms.length; j++) {
        if (String(rooms[j]).trim().toUpperCase() === upper) {
          return String(keys[k]);
        }
      }
    }
  }

  // 地下階 (例: B101 -> B1, B203 -> B2, B1-01 -> B1)
  const bMatch = upper.match(/^B(\d+)(?:[-_][A-Z0-9]+)?$/);
  if (bMatch) {
    const bDigits = bMatch[1];
    if (bDigits.length >= 3) {
      return 'B' + parseInt(bDigits.slice(0, -2), 10);
    }
    return 'B' + parseInt(bDigits, 10);
  }

  // ペントハウス等 (例: PH1, PH-2)
  const phMatch = upper.match(/^(PH|RF?)(?:[-_]?\d+)?$/);
  if (phMatch) return phMatch[1];

  // 通常・高層・英字付き (例: 101 -> 1, 1205 -> 12, A-1205 -> 12, 302B -> 3)
  const numMatch = upper.match(/^(?:[A-Z]+[-_]?)?(\d+)(?:[-_]?[A-Z]+)?$/);
  if (numMatch) {
    const digits = numMatch[1];
    if (digits.length >= 3) {
      return String(parseInt(digits.slice(0, -2), 10));
    }
    return String(parseInt(digits, 10));
  }
  return '1';
}

/**
 * [v2.5] 既定PINコード生成（3桁以下の数字部屋は '0' + 部屋番号、4桁以上や英字付きは部屋番号そのまま）
 */
function buildDefaultPinCode(roomNumber) {
  const clean = String(roomNumber || '').trim();
  if (/^\d{1,3}$/.test(clean)) return '0' + clean;
  return clean;
}

/**
 * Googleドライブ内の「安否確認システム ＞ 2026年版」フォルダを取得（未作成なら自動生成）
 * Gets or creates the annual folder inside Google Drive.
 */
function getOrCreateYearFolder_() {
  const rootIter = DriveApp.getFoldersByName(DEFAULT_CONFIG.DRIVE_ROOT_FOLDER_NAME);
  const rootFolder = rootIter.hasNext()
    ? rootIter.next()
    : DriveApp.createFolder(DEFAULT_CONFIG.DRIVE_ROOT_FOLDER_NAME);

  const yearIter = rootFolder.getFoldersByName(DEFAULT_CONFIG.DRIVE_YEAR_FOLDER_NAME);
  const yearFolder = yearIter.hasNext()
    ? yearIter.next()
    : rootFolder.createFolder(DEFAULT_CONFIG.DRIVE_YEAR_FOLDER_NAME);

  return yearFolder;
}

/**
 * データベース用スプレッドシートを取得（未作成なら年度フォルダ内に自動生成）
 * Gets or creates the target Google Spreadsheet inside the annual folder.
 */
function getTargetSpreadsheet_() {
  let ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;

  const yearFolder = getOrCreateYearFolder_();
  const props = PropertiesService.getScriptProperties();
  const propKey = 'SPREADSHEET_ID_' + DEFAULT_CONFIG.DRIVE_YEAR_FOLDER_NAME;
  const savedId = props.getProperty(propKey);

  if (savedId) {
    try {
      ss = SpreadsheetApp.openById(savedId);
      if (ss) {
        try { DriveApp.getFileById(ss.getId()).moveTo(yearFolder); } catch (ignore) {}
        return ss;
      }
    } catch (e) {}
  }

  const folderFiles = yearFolder.getFilesByName(DEFAULT_CONFIG.DRIVE_DB_FILE_NAME);
  if (folderFiles.hasNext()) {
    ss = SpreadsheetApp.open(folderFiles.next());
    props.setProperty(propKey, ss.getId());
    return ss;
  }

  // [v2.7] ドライブ全体から同名ファイルを拾う処理は削除（別年度・別マンションのファイルを誤って開くのを防ぐ）

  ss = SpreadsheetApp.create(DEFAULT_CONFIG.DRIVE_DB_FILE_NAME);
  try { DriveApp.getFileById(ss.getId()).moveTo(yearFolder); } catch (ignore) {}
  props.setProperty(propKey, ss.getId());
  return ss;
}

/**
 * Webアプリ画面の描画 (index.html を返す)
 * Serves the main web application HTML.
 * [v2.6] 他サイトへの埋め込み（クリックジャッキング）を防ぐため ALLOWALL を廃止
 */
function doGet(e) {
  initSpreadsheetIfNeeded_();
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle(DEFAULT_CONFIG.BUILDING_NAME_JA + ' 安否確認システム / ' + DEFAULT_CONFIG.BUILDING_NAME_EN + ' Safety Check')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ============================================================================
 * [v2.6] 認証・セッション（サーバー側で検証）
 * ----------------------------------------------------------------------------
 * - google.script.run から呼べる関数は、第1引数にセッショントークンを受け取り、
 *   サーバー側で「誰が・どの権限で」呼んでいるかを必ず確認します。
 * - トークンはスクリプトプロパティ SESSION_SECRET（初回自動生成）による HMAC 署名付き。
 *   全員を強制ログアウトしたい場合は SESSION_SECRET を削除してください（次回自動で再生成）。
 * - 住民: 部屋番号 + PIN をサーバーで照合（10回失敗で15分ロック）。
 * - 管理者: Googleアカウント（パスキー）でログイン。下記「管理者ログイン」参照。
 * - 末尾が _ の関数は google.script.run から呼べない内部関数です。
 * ============================================================================ */

const RESIDENT_SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 住民: 30日
const ADMIN_SESSION_TTL_SEC = 60 * 60 * 12;          // 管理者: 12時間
const PIN_MAX_FAILS = 10;
const PIN_LOCK_SEC = 15 * 60;
const ALLOWED_STATUSES = ['無事在宅', '無事', '玄関ドア安否掲出中', '救助要請', '要支援', '避難中'];
const AUTH_REQUIRED = { success: false, error: 'AUTH_REQUIRED' };
const FORBIDDEN = { success: false, error: 'FORBIDDEN' };

const INITIAL_DATA_CACHE_KEY = 'INITIAL_DATA_CACHE_V1';
const INITIAL_DATA_CACHE_TTL_SEC = 20;

function invalidateInitialDataCache_() {
  try {
    CacheService.getScriptCache().remove(INITIAL_DATA_CACHE_KEY);
  } catch (e) {}
}

function isValidWebAppUrl_(url) {
  const u = String(url || '').trim();
  if (!u) return true;
  return /^https:\/\/script\.google\.com\/(a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/[A-Za-z0-9_-]+\/exec(\?[A-Za-z0-9=&_-]*)?$/.test(u);
}

function getSessionSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('SESSION_SECRET');
  if (!secret) {
    secret = randomKey_();
    props.setProperty('SESSION_SECRET', secret);
  }
  return secret;
}

function randomKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function bytesToHex_(bytes) {
  return bytes.map(function(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function sha256Hex_(text) {
  return bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8));
}

function safeEquals_(a, b) {
  a = String(a || '');
  b = String(b || '');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function signToken_(payload) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify(payload), Utilities.Charset.UTF_8);
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, getSessionSecret_()));
  return body + '.' + sig;
}

function readToken_(token) {
  return readSignedPayload_(token, getSessionSecret_());
}

function readSignedPayload_(token, secret) {
  const str = String(token || '');
  const dot = str.indexOf('.');
  if (dot <= 0) return null;
  const body = str.slice(0, dot);
  const sig = str.slice(dot + 1);
  const expected = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, secret));
  if (!safeEquals_(sig, expected)) return null;
  try {
    const payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString('UTF-8'));
    if (!payload || Number(payload.exp || 0) < Date.now()) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

/**
 * セッションを検証して { role, room, email } を返す（無効なら null）。
 * 管理者は呼び出しのたびに「現在も管理者か」を確認（10分キャッシュ）。退任・解除後は使えません。
 */
function getSession_(token) {
  const p = readToken_(token);
  if (!p) return null;
  if (p.role === 'resident' && p.room) {
    // [v2.7] 部屋が名簿にあり、PINが発行時から変わっていないことを確認（PIN変更で古いログインを無効化）
    const room = String(p.room);
    const tag = getRoomIndex_()[room];
    if (!tag || !p.pv || !safeEquals_(String(p.pv), pinVersion_(tag))) return null;
    return { role: 'resident', room: room, email: '' };
  }
  if (p.role === 'admin' && p.email) {
    const adm = resolveAdminByEmailCached_(p.email);
    if (!adm) return null;
    return { role: 'admin', room: adm.room, email: adm.email };
  }
  return null;
}

function requireAdmin_(token) {
  const s = getSession_(token);
  return (s && s.role === 'admin') ? s : null;
}

function actorLabel_(session) {
  if (!session) return 'Anonymous';
  return session.role === 'admin'
    ? ('Unit ' + session.room + ' (' + session.email + ')')
    : ('Unit ' + session.room + ' (PIN)');
}

function normalizeEmail_(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail_(email) {
  return /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/.test(String(email || ''));
}

/**
 * スプレッドシートのセルへ書く文字列の無害化（数式インジェクション対策）と長さ制限
 */
function safeCell_(value, maxLen) {
  let s = (value === undefined || value === null) ? '' : String(value);
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return s;
}

function clampInt_(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function getActiveAdminRooms_(ss) {
  let rooms = DEFAULT_CONFIG.ADMIN_ROOMS.slice();
  const sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (sheet && sheet.getLastRow() > 1) {
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]) === 'ADMIN_ROOMS' && String(rows[i][1] || '').trim()) {
        rooms = String(rows[i][1]).split(',').map(function(s) { return s.trim(); }).filter(Boolean);
        break;
      }
    }
  }
  return rooms;
}

/**
 * メールアドレスが管理者かどうかを判定し、{ email, room } を返す（管理者でなければ null）
 * ※この関数は「本人確認済みのメールアドレス」に対してのみ使うこと（Googleログインのチケット検証後）
 */
function resolveAdminByEmail_(email) {
  const target = normalizeEmail_(email);
  if (!target) return null;

  const extra = DEFAULT_CONFIG.EXTRA_ADMIN_EMAILS || {};
  for (const e in extra) {
    if (normalizeEmail_(e) === target) return { email: target, room: String(extra[e]) };
  }

  const ss = getTargetSpreadsheet_();
  const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
  if (usersSheet && usersSheet.getLastRow() > 1) {
    const rows = usersSheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (Boolean(rows[i][5]) && normalizeEmail_(rows[i][2]) === target) {
        return { email: target, room: String(rows[i][0]).trim() };
      }
    }
  }

  const activeAdminRooms = getActiveAdminRooms_(ss);
  for (const r in DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL) {
    if (normalizeEmail_(DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL[r]) === target && activeAdminRooms.indexOf(r) !== -1) {
      return { email: target, room: r };
    }
  }

  let isGroupAdmin = false;
  if (DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP && DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP.indexOf('example') === -1 && DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP.indexOf('your-condo') === -1) {
    try {
      const g = GroupsApp.getGroupByEmail(DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP);
      if (g && g.hasUser(target)) isGroupAdmin = true;
    } catch (e) {}
  }
  if (!isGroupAdmin && DEFAULT_CONFIG.RESIDENT_GOOGLE_GROUP && DEFAULT_CONFIG.RESIDENT_GOOGLE_GROUP.indexOf('example') === -1) {
    try {
      const g = GroupsApp.getGroupByEmail(DEFAULT_CONFIG.RESIDENT_GOOGLE_GROUP);
      if (g) {
        const role = g.getRole(target);
        if (role === GroupsApp.Role.OWNER || role === GroupsApp.Role.MANAGER) isGroupAdmin = true;
      }
    } catch (e) {}
  }
  // [v2.7] 部屋番号に紐づかないグループ管理者は「-」（以前は管理者部屋リストの先頭の部屋として扱い、記録や代行入力の表示が別の部屋になっていた）
  if (isGroupAdmin) return { email: target, room: '-' };
  return null;
}

function resolveAdminByEmailCached_(email) {
  const target = normalizeEmail_(email);
  const cache = CacheService.getScriptCache();
  const key = 'admchk_' + sha256Hex_(target).slice(0, 32);
  const hit = cache.get(key);
  if (hit) {
    if (hit === 'NO') return null;
    try { return JSON.parse(hit); } catch (e) {}
  }
  const adm = resolveAdminByEmail_(target);
  cache.put(key, adm ? JSON.stringify(adm) : 'NO', 600);
  return adm;
}

function clearAdminCheckCache_() {
  // 管理者構成の変更時は、キャッシュ切れ（最大10分）を待たずに反映させるためキーを無効化
  try {
    const cache = CacheService.getScriptCache();
    const ss = getTargetSpreadsheet_();
    const emails = {};
    const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
    if (usersSheet && usersSheet.getLastRow() > 1) {
      usersSheet.getDataRange().getValues().slice(1).forEach(function(r) { if (r[2]) emails[normalizeEmail_(r[2])] = true; });
    }
    Object.keys(DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL).forEach(function(r) { emails[normalizeEmail_(DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL[r])] = true; });
    cache.removeAll(Object.keys(emails).map(function(e) { return 'admchk_' + sha256Hex_(e).slice(0, 32); }));
  } catch (e) {}
}

/* ============================================================================
 * [v2.7] 部屋の索引（キャッシュ）: { 部屋番号: PINのハッシュ }
 * - ログイン・回答保存・セッション確認のたびに名簿シートを読まないためのもの
 * - 名簿シートでPINや部屋を直接書き換えた場合、反映は最大10分後。すぐ反映したいときは
 *   GASエディタで refreshCaches を実行する
 * ============================================================================ */
const ROOM_INDEX_CACHE_KEY = 'roomidx_v27';
const ROOM_INDEX_TTL_SEC = 600;

function normPin_(v) {
  v = String(v || '').trim();
  // スプレッドシートが "0305" を数値 305 に変換している場合があるため、数字だけのPINは先頭の0を無視して比較
  return /^\d+$/.test(v) ? v.replace(/^0+/, '') : v;
}

function pinTag_(roomStr, pin) {
  return sha256Hex_(roomStr + '|' + normPin_(pin)).slice(0, 32);
}

function pinVersion_(tag) {
  return sha256Hex_(String(tag) + '|' + getSessionSecret_()).slice(0, 16);
}

function getRoomIndex_(force) {
  const cache = CacheService.getScriptCache();
  if (!force) {
    const hit = cache.get(ROOM_INDEX_CACHE_KEY);
    if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  }
  const idx = {};
  const ss = getTargetSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.USERS);
  if (sheet && sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues().forEach(function(r) {
      const room = String(r[0] || '').trim();
      if (!room || idx[room]) return;
      const pin = String(r[4] || '').trim() || buildDefaultPinCode(room);
      idx[room] = pinTag_(room, pin);
    });
  }
  try { cache.put(ROOM_INDEX_CACHE_KEY, JSON.stringify(idx), ROOM_INDEX_TTL_SEC); } catch (e) {}
  return idx;
}

/**
 * 【GASエディタから実行】名簿（部屋・PIN）や回答シートを直接編集した後、キャッシュをすぐ作り直す
 */
function refreshCaches() {
  assertEditorRun_();
  const cache = CacheService.getScriptCache();
  cache.removeAll([ROOM_INDEX_CACHE_KEY, STATUS_ROWMAP_CACHE_KEY, INITIAL_DATA_CACHE_KEY, PUBLIC_MAP_CACHE_KEY, INIT_OK_CACHE_KEY]);
  const idx = getRoomIndex_(true);
  const ss = getTargetSpreadsheet_();
  ensureStatusRows_(ss.getSheetByName(SHEET_NAMES.STATUS), Object.keys(idx));
  Logger.log('キャッシュを作り直しました（部屋数: ' + Object.keys(idx).length + '）');
}

/* ============================================================================
 * [v2.7] 最新状態シートの「部屋 → 行番号」対応表（キャッシュ）
 * - 回答保存は該当部屋の行だけを書き換えるため、システム全体の鍵を取らない
 * - 行は削除しない（未回答に戻すときは2列目以降を消すだけ）ので、行番号は変わらない
 * ============================================================================ */
const STATUS_ROWMAP_CACHE_KEY = 'statusrows_v27';
const STATUS_COLS = 13;

function getStatusRowMap_(statusSheet, force) {
  const cache = CacheService.getScriptCache();
  if (!force) {
    const hit = cache.get(STATUS_ROWMAP_CACHE_KEY);
    if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  }
  const map = {};
  const last = statusSheet.getLastRow();
  if (last > 1) {
    statusSheet.getRange(2, 1, last - 1, 1).getValues().forEach(function(r, i) {
      const room = String(r[0] || '').trim();
      if (room && !map[room]) map[room] = i + 2;
    });
  }
  try { cache.put(STATUS_ROWMAP_CACHE_KEY, JSON.stringify(map), 21600); } catch (e) {}
  return map;
}

/** 該当部屋の行番号を返す。行がなければ（鍵を取って）追加する */
function getStatusRow_(statusSheet, roomStr) {
  let map = getStatusRowMap_(statusSheet, false);
  let row = map[roomStr];
  if (row && String(statusSheet.getRange(row, 1).getValue()).trim() === roomStr) return row;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    map = getStatusRowMap_(statusSheet, true);
    row = map[roomStr];
    if (!row) {
      statusSheet.appendRow([roomStr]);
      row = statusSheet.getLastRow();
      map[roomStr] = row;
      try { CacheService.getScriptCache().put(STATUS_ROWMAP_CACHE_KEY, JSON.stringify(map), 21600); } catch (e) {}
    }
    return row;
  } finally {
    lock.releaseLock();
  }
}

/** 名簿の全部屋について最新状態シートに行を用意しておく（発災時に行の追加で待たないため） */
function ensureStatusRows_(statusSheet, rooms) {
  if (!statusSheet) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const map = getStatusRowMap_(statusSheet, true);
    const missing = rooms.filter(function(r) { return !map[r]; });
    if (missing.length) {
      const start = Math.max(statusSheet.getLastRow(), 1) + 1;
      statusSheet.getRange(start, 1, missing.length, 1).setNumberFormat('@').setValues(missing.map(function(r) { return [r]; }));
    }
    getStatusRowMap_(statusSheet, true);
  } finally {
    lock.releaseLock();
  }
}

function readStatusRowFor_(statusSheet, roomStr) {
  if (!statusSheet || statusSheet.getLastRow() < 2) return null;
  const map = getStatusRowMap_(statusSheet, false);
  const row = map[roomStr];
  if (!row) return null;
  const vals = statusSheet.getRange(row, 1, 1, STATUS_COLS).getValues()[0];
  if (String(vals[0]).trim() !== roomStr) {
    const fresh = getStatusRowMap_(statusSheet, true)[roomStr];
    return fresh ? statusSheet.getRange(fresh, 1, 1, STATUS_COLS).getValues()[0] : null;
  }
  return vals;
}

function findUserRow_(ss, roomStr) {
  const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
  if (!usersSheet || usersSheet.getLastRow() < 2) return null;
  const rows = usersSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === roomStr) return rows[i];
  }
  return null;
}

/**
 * 住民ログイン（部屋番号 + PIN をサーバーで照合）
 */
function loginResident(_token, roomNumber, pinCode, deviceId) {
  const roomStr = String(roomNumber || '').trim().slice(0, 20);
  const pinStr = String(pinCode || '').trim().slice(0, 40);
  if (!roomStr || !pinStr) return { success: false, error: 'INVALID_CREDENTIALS' };

  // [v2.7] 連続失敗の停止は「部屋＋端末」単位。部屋単位だと、他人が10回間違えるだけで本人が15分ログインできなくなるため
  const dev = String(deviceId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'nodevice';
  const cache = CacheService.getScriptCache();
  const failKey = 'pinfail_' + sha256Hex_(roomStr + '|' + dev).slice(0, 32);
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= PIN_MAX_FAILS) {
    return { success: false, error: 'LOCKED' };
  }

  const tag = getRoomIndex_()[roomStr];
  if (!tag || !safeEquals_(tag, pinTag_(roomStr, pinStr))) {
    const n = fails + 1;
    cache.put(failKey, String(n), PIN_LOCK_SEC);
    // 存在する部屋だけ、1回目と停止時だけ記録（記録の大量書き込みを防ぐ）
    if (tag && (n === 1 || n === PIN_MAX_FAILS)) {
      writeAuditLog_({ actionType: 'RESIDENT_LOGIN_FAILED', actor: 'Unit ' + roomStr + ' (PIN)', targetRoom: roomStr, detail: 'PIN mismatch (' + n + ')' }, { light: true });
    }
    return { success: false, error: 'INVALID_CREDENTIALS' };
  }
  if (fails) cache.remove(failKey);

  const exp = Date.now() + RESIDENT_SESSION_TTL_SEC * 1000;
  const token = signToken_({ role: 'resident', room: roomStr, pv: pinVersion_(tag), exp: exp });
  writeAuditLog_({ actionType: 'RESIDENT_LOGIN_SUCCESS', actor: 'Unit ' + roomStr + ' (PIN)', targetRoom: roomStr, detail: 'Resident login success' }, { light: true });
  return { success: true, token: token, role: 'resident', roomNumber: roomStr, expiresAt: exp };
}

/**
 * 管理者ログイン（Googleアカウント／パスキー）
 * ----------------------------------------------------------------------------
 * GASの画面は Google のサンドボックス iframe 内で動くため、iframe 内では端末パスキー（WebAuthn）が
 * ブラウザの制限で使えません。そこで別プロジェクトの小さな「管理者ログイン用Webアプリ」
 * （AdminLogin.gs：実行ユーザー＝アクセスしているユーザー、アクセス＝Googleアカウントを持つ全員）で
 * Googleにログインしてもらい、Googleが確認したメールアドレスを署名付きチケットにして本体へ戻します。
 * Googleアカウントにパスキーを設定していれば、Googleのログインは端末のパスキー（顔・指紋）で行われます。
 *
 * - チケットは ADMIN_TICKET_SECRET（本体とログイン用の両方のスクリプトプロパティに同じ値）で HMAC 署名
 * - 有効期限3分・1回限り・ログインを開始した端末（nonce）でのみ有効
 */
const ADMIN_TICKET_MAX_AGE_MS = 3 * 60 * 1000;

function getAdminLoginUrl_() {
  const url = String(PropertiesService.getScriptProperties().getProperty('ADMIN_LOGIN_URL') || '').replace(/[\s\u3000"'“”‘’]/g, '');
  return isValidWebAppUrl_(url) ? url : '';
}

function loginAdminWithGoogleTicket(_token, ticket, nonce) {
  const secret = String(PropertiesService.getScriptProperties().getProperty('ADMIN_TICKET_SECRET') || '').replace(/[\s\u3000"'“”‘’]/g, '');
  if (secret.length < 32) return { success: false, error: 'LOGIN_NOT_CONFIGURED' };

  const p = readSignedPayload_(ticket, secret);
  const nonceStr = String(nonce || '');
  if (!p || !p.email || !p.jti || !nonceStr || !safeEquals_(String(p.n || ''), nonceStr)) {
    writeAuditLog_({ actionType: 'ADMIN_GOOGLE_LOGIN_REJECTED', actor: String((p && p.email) || 'unknown'), targetRoom: '-', detail: 'Invalid / expired / foreign ticket' }, { light: true });
    return { success: false, error: 'INVALID_TICKET' };
  }
  if (Number(p.iat || 0) + ADMIN_TICKET_MAX_AGE_MS < Date.now()) return { success: false, error: 'INVALID_TICKET' };

  const cache = CacheService.getScriptCache();
  const usedKey = 'tkt_' + sha256Hex_(String(p.jti)).slice(0, 32);
  if (cache.get(usedKey)) return { success: false, error: 'INVALID_TICKET' };
  cache.put(usedKey, '1', 600);

  const adm = resolveAdminByEmail_(p.email);
  if (!adm) {
    writeAuditLog_({ actionType: 'ADMIN_GOOGLE_LOGIN_REJECTED', actor: normalizeEmail_(p.email), targetRoom: '-', detail: 'Not an admin' }, { light: true });
    return { success: false, error: 'NOT_ADMIN', email: normalizeEmail_(p.email) };
  }
  const exp = Date.now() + ADMIN_SESSION_TTL_SEC * 1000;
  const token = signToken_({ role: 'admin', email: adm.email, exp: exp });
  writeAuditLog_({ actionType: 'ADMIN_LOGIN_SUCCESS', actor: adm.email, targetRoom: adm.room, detail: 'Google account login' });
  return { success: true, token: token, role: 'admin', email: adm.email, roomNumber: adm.room, expiresAt: exp };
}

/**
 * 【初回設定】GASエディタでこの関数を1回実行してください。
 * 共有用の ADMIN_TICKET_SECRET を作成し、実行ログに表示します（ログイン用プロジェクトへ貼り付ける値）。
 */
function setupAdminLoginSecret() {
  assertEditorRun_();
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('ADMIN_TICKET_SECRET');
  if (!secret) {
    secret = randomKey_();
    props.setProperty('ADMIN_TICKET_SECRET', secret);
  }
  Logger.log('ADMIN_TICKET_SECRET = ' + secret);
  Logger.log('この値を「管理者ログイン用」プロジェクトのスクリプトプロパティ ADMIN_TICKET_SECRET に貼り付けてください。');
  Logger.log('本体の WebアプリURL（MAIN_APP_URL に設定）: ' + ScriptApp.getService().getUrl());
}

/* ============================================================================
 * 初期データの取得 (クライアント起動時・ログイン後に呼び出し)
 * [v2.6] 返すデータを権限ごとに絞り込み
 * - 未ログイン: 部屋番号の一覧・お知らせ・モードのみ（全体マップ公開時は安否状況のみ）
 * - 住民      : 上記 ＋ 自室の回答内容
 * - 管理者    : 全データ（氏名・メール・要配慮情報・メモを含む）
 * ※PINコードは誰にも返しません
 * ============================================================================ */
const PUBLIC_MAP_CACHE_KEY = 'pubmap_v27';
const PUBLIC_CACHE_TTL_SEC = 15;
const RESCUE_STATUSES = ['救助要請', '要支援'];

/** [v2.7] 全体マップ公開時に住民へ返す他室の状況（「要救助」か「回答済み」かだけ）を15秒キャッシュ */
function getPublicMap_(statusSheet) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(PUBLIC_MAP_CACHE_KEY);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const map = {};
  if (statusSheet && statusSheet.getLastRow() > 1) {
    statusSheet.getRange(2, 1, statusSheet.getLastRow() - 1, 4).getValues().forEach(function(r) {
      const roomStr = String(r[0] || '').trim();
      const st = String(r[3] || '');
      if (!roomStr || !st || st === '未回答' || map[roomStr]) return;
      map[roomStr] = RESCUE_STATUSES.indexOf(st) !== -1 ? '救助要請' : '回答済み';
    });
  }
  try { cache.put(PUBLIC_MAP_CACHE_KEY, JSON.stringify(map), PUBLIC_CACHE_TTL_SEC); } catch (e) {}
  return map;
}

function statusRowToAnswer_(r) {
  return {
    roomNumber: String(r[0]).trim(),
    lastUpdated: String(r[1] || ''),
    updatedBy: String(r[2] || ''),
    safetyStatus: String(r[3] || '未回答'),
    memberCount: Number(r[4] || 1),
    safeCount: Number(r[5] || 0),
    isPowerOutage: Boolean(r[6]),
    isWaterOutage: Boolean(r[7]),
    memo: String(r[8] || ''),
    isProxy: Boolean(r[9]),
    isDoorTag: Boolean(r[10]),
    isDoorStuck: Boolean(r[11]),
    isOtherIssue: Boolean(r[12])
  };
}

/**
 * [v2.7] 返すデータ
 * - 未ログイン: 部屋番号の一覧・お知らせ・モードのみ（全体マップ公開時も他室の状況は返さない）
 * - 住民      : 上記 ＋ 自室の回答（シートから直接読むので常に最新）。全体マップ公開時は他室の「救助要請／回答済み」だけ
 * - 管理者    : 全データ（キャッシュを使わず最新を読む）
 * 回答の保存ではキャッシュを捨てない（発災直後の一斉回答で毎回全件を読み直さないため）。住民・未ログイン向けの部屋一覧や設定は最大20秒遅れる。
 */
function getInitialData(token) {
  const session = getSession_(token);
  const isAdmin = Boolean(session && session.role === 'admin');
  const full = getFullInitialData_(isAdmin);

  const safetyAnswers = {};
  if (isAdmin) {
    Object.keys(full.safetyAnswers).forEach(function(roomStr) {
      safetyAnswers[roomStr] = Object.assign({}, full.safetyAnswers[roomStr]);
    });
  } else if (session && session.role === 'resident') {
    const ss = getTargetSpreadsheet_();
    const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
    if (full.allowResidentPublicMap) {
      const pub = getPublicMap_(statusSheet);
      Object.keys(pub).forEach(function(room) {
        safetyAnswers[room] = {
          roomNumber: room, safetyStatus: pub[room], limited: true, lastUpdated: '',
          memberCount: 0, safeCount: 0, isPowerOutage: false, isWaterOutage: false,
          isProxy: false, isDoorTag: false, isDoorStuck: false, isOtherIssue: false
        };
      });
    }
    delete safetyAnswers[session.room];
    const own = readStatusRowFor_(statusSheet, session.room);
    if (own && own[3]) safetyAnswers[session.room] = statusRowToAnswer_(own);
  }

  const adminRoomToEmail = {};
  const users = full.users.map(function(src) {
    const u = {
      roomNumber: src.roomNumber,
      floor: src.floor,
      memberCount: src.memberCount,
      isAdmin: src.isAdmin,
      hasRegisteredEmail: src.hasRegisteredEmail,
      needsSupport: false,
      supportNote: ''
    };
    if (isAdmin) {
      u.ownerName = src.ownerName;
      u.primaryEmail = src.primaryEmail;
      u.needsSupport = src.needsSupport;
      u.supportNote = src.supportNote;
      if (src.isAdmin && src.primaryEmail) adminRoomToEmail[src.roomNumber] = src.primaryEmail;
    }
    return u;
  });

  const result = {
    success: true,
    role: session ? session.role : 'guest',
    sessionValid: Boolean(session),
    users: users,
    safetyAnswers: safetyAnswers,
    isTrainingMode: full.isTrainingMode,
    announcement: full.announcement,
    trainingAnnouncement: full.trainingAnnouncement,
    emergencyAnnouncement: full.emergencyAnnouncement,
    termTitle: full.termTitle,
    allowResidentPublicMap: full.allowResidentPublicMap,
    adminRooms: full.adminRooms,
    adminLoginUrl: getAdminLoginUrl_()
  };
  if (isAdmin) result.adminRoomToEmail = adminRoomToEmail;
  return result;
}

/**
 * 全データの読込（内部用）。発災直後の同時アクセス集中対策として CacheService（20秒）を使用し、
 * 書き込み・設定変更時は即座にキャッシュを破棄します。※PINコードはキャッシュにも含めません
 */
function getFullInitialData_(fresh) {
  if (!fresh) {
    try {
      const cached = CacheService.getScriptCache().get(INITIAL_DATA_CACHE_KEY);
      if (cached) return JSON.parse(cached);
    } catch (e) {}
  }

  initSpreadsheetIfNeeded_();
  const ss = getTargetSpreadsheet_();
  const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
  const settingsSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);

  const safetyAnswers = {};
  if (statusSheet && statusSheet.getLastRow() > 1) {
    const rows = statusSheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const [roomNumber, lastUpdated, updatedBy, safetyStatus, memberCount, safeCount, isPowerOutage, isWaterOutage, memo, isProxy, isDoorTag, isDoorStuck, isOtherIssue] = rows[i];
      if (roomNumber && safetyStatus && !safetyAnswers[String(roomNumber).trim()]) { // [v2.7] 行だけ用意された未回答の部屋は返さない
        safetyAnswers[String(roomNumber).trim()] = {
          roomNumber: String(roomNumber),
          lastUpdated: String(lastUpdated || ''),
          updatedBy: String(updatedBy || ''),
          safetyStatus: String(safetyStatus || '未回答'),
          memberCount: Number(memberCount || 1),
          safeCount: Number(safeCount || 0),
          isPowerOutage: Boolean(isPowerOutage),
          isWaterOutage: Boolean(isWaterOutage),
          memo: String(memo || ''),
          isProxy: Boolean(isProxy),
          isDoorTag: Boolean(isDoorTag),
          isDoorStuck: Boolean(isDoorStuck),
          isOtherIssue: Boolean(isOtherIssue)
        };
      }
    }
  }

  const users = [];
  if (usersSheet && usersSheet.getLastRow() > 1) {
    const uRows = usersSheet.getDataRange().getValues();
    for (let i = 1; i < uRows.length; i++) {
      const [roomNumber, ownerName, primaryEmail, memberCount, pinCode, isAdmin, hasRegisteredEmail, needsSupport, supportNote, floorCol] = uRows[i];
      if (roomNumber) {
        const roomStr = String(roomNumber).trim();
        const resolvedFloor = (floorCol !== undefined && floorCol !== null && String(floorCol).trim() !== '')
          ? String(floorCol).trim()
          : inferFloorFromRoom(roomStr, DEFAULT_CONFIG.FLOOR_CONFIG);
        users.push({
          roomNumber: roomStr,
          floor: resolvedFloor,
          ownerName: String(ownerName || ''),
          primaryEmail: String(primaryEmail || ''),
          memberCount: Number(memberCount || 2),
          isAdmin: Boolean(isAdmin),
          hasRegisteredEmail: Boolean(hasRegisteredEmail),
          needsSupport: Boolean(needsSupport),
          supportNote: String(supportNote || '')
        });
      }
    }
  }

  let isTrainingMode = true;
  let announcement = '';
  let trainingAnnouncement = '';
  let emergencyAnnouncement = '';
  let termTitle = DEFAULT_CONFIG.TERM_TITLE_JA;
  let allowResidentPublicMap = Boolean(DEFAULT_CONFIG.ALLOW_RESIDENT_PUBLIC_MAP);
  let adminRooms = DEFAULT_CONFIG.ADMIN_ROOMS.slice();

  if (settingsSheet && settingsSheet.getLastRow() > 1) {
    const sRows = settingsSheet.getDataRange().getValues();
    for (let i = 1; i < sRows.length; i++) {
      const [key, val] = sRows[i];
      if (key === 'TRAINING_MODE') isTrainingMode = (val === true || String(val).toLowerCase() === 'true');
      if (key === 'SYSTEM_ANNOUNCEMENT') announcement = String(val || '');
      if (key === 'TRAINING_ANNOUNCEMENT') trainingAnnouncement = String(val || '');
      if (key === 'EMERGENCY_ANNOUNCEMENT') emergencyAnnouncement = String(val || '');
      if (key === 'TERM_TITLE') termTitle = String(val || DEFAULT_CONFIG.TERM_TITLE_JA);
      if (key === 'ALLOW_RESIDENT_PUBLIC_MAP') allowResidentPublicMap = (val === true || String(val).toLowerCase() === 'true');
      if (key === 'ADMIN_ROOMS' && String(val || '').trim()) {
        adminRooms = String(val).split(',').map(function(s) { return s.trim(); }).filter(Boolean);
      }
    }
  }

  if (!trainingAnnouncement) {
    trainingAnnouncement = (isTrainingMode && announcement && !isEmergencyDefaultAnnouncementText(announcement))
      ? announcement
      : DEFAULT_TRAINING_ANNOUNCEMENT;
  }
  if (!emergencyAnnouncement) {
    emergencyAnnouncement = (!isTrainingMode && announcement && !isTrainingAnnouncementText(announcement) && !isEmergencyDefaultAnnouncementText(announcement))
      ? announcement
      : DEFAULT_EMERGENCY_ANNOUNCEMENT;
  }
  announcement = isTrainingMode ? trainingAnnouncement : emergencyAnnouncement;

  const result = {
    users: users,
    safetyAnswers: safetyAnswers,
    isTrainingMode: isTrainingMode,
    announcement: announcement,
    trainingAnnouncement: trainingAnnouncement,
    emergencyAnnouncement: emergencyAnnouncement,
    termTitle: termTitle,
    allowResidentPublicMap: allowResidentPublicMap,
    adminRooms: adminRooms
  };
  try {
    const serialized = JSON.stringify(result);
    if (serialized.length < 95000) {
      CacheService.getScriptCache().put(INITIAL_DATA_CACHE_KEY, serialized, INITIAL_DATA_CACHE_TTL_SEC);
    }
  } catch (e) {}
  return result;
}

/**
 * 安否回答の登録・上書き保存
 * [v2.6] 住民は自室のみ、管理者は全室（代行入力）。記録者名はサーバー側で決定。
 */
function submitSafetyAnswer(token, payload) {
  const session = getSession_(token);
  if (!session) return AUTH_REQUIRED;
  payload = payload || {};

  const roomStr = String(payload.roomNumber || '').trim();
  const isAdmin = session.role === 'admin';
  if (!roomStr || (!isAdmin && roomStr !== session.room)) return FORBIDDEN;

  // 再送時の二重登録防止: 同じ送信IDは6時間以内なら処理済みとして返す
  const submissionId = String(payload.clientSubmissionId || '').slice(0, 120);
  const cache = CacheService.getScriptCache();
  const cacheKey = submissionId ? ('sub_' + sha256Hex_(roomStr + '|' + submissionId).slice(0, 40)) : '';
  if (cacheKey) {
    const done = cache.get(cacheKey);
    if (done) return { success: true, timestamp: done, duplicate: true };
  }

  const status = String(payload.safetyStatus || '無事在宅');
  if (ALLOWED_STATUSES.indexOf(status) === -1) return { success: false, error: 'INVALID_STATUS' };
  const isProxy = isAdmin && (Boolean(payload.isProxy) || roomStr !== session.room);
  const updatedBy = isProxy
    ? ('管理者代行 / Admin Proxy (' + session.room + ': ' + session.email + ')')
    : ('本人回答 / Self Report (' + roomStr + ')');
  const memberCount = clampInt_(payload.memberCount, 0, 30, 1);
  const safeCount = clampInt_(payload.safeCount, 0, 30, 0);
  const isPower = Boolean(payload.isPowerOutage);
  const isWater = Boolean(payload.isWaterOutage);
  const memo = safeCell_(payload.memo, 500);
  const isDoorTag = Boolean(payload.isDoorTag);
  const isDoorStuck = Boolean(payload.isDoorStuck);
  const isOtherIssue = Boolean(payload.isOtherIssue);

  // [v2.7] 部屋の存在確認はキャッシュした索引で行い、システム全体の鍵は取らない
  if (!getRoomIndex_()[roomStr]) return { success: false, error: 'UNKNOWN_ROOM' };
  const ss = getTargetSpreadsheet_();
  const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
  const logSheet = ss.getSheetByName(SHEET_NAMES.LOGS);
  const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');

  // 1. 履歴シート (t_safety_logs) へ追記（appendRow は1行ずつ確実に追加される）
  if (logSheet) {
    logSheet.appendRow([
      Utilities.getUuid(), nowStr, roomStr, updatedBy, status, memberCount, safeCount,
      isPower, isWater, memo, isProxy, isDoorTag, isDoorStuck, isOtherIssue
    ]);
  }

  // 2. 最新状態シート (t_latest_status) の該当部屋の行だけを上書き（部屋ごとに行が決まっているので鍵は不要）
  if (statusSheet) {
    const row = getStatusRow_(statusSheet, roomStr);
    const rowValues = [roomStr, nowStr, updatedBy, status, memberCount, safeCount, isPower, isWater, memo, isProxy, isDoorTag, isDoorStuck, isOtherIssue];
    statusSheet.getRange(row, 1, 1, rowValues.length).setValues([rowValues]);
  }

  if (cacheKey) cache.put(cacheKey, nowStr, 21600);
  return { success: true, timestamp: nowStr };
}

/**
 * [v2.6] 管理者: 1部屋の回答を「未回答」に戻す（従来は画面上だけで、サーバーに反映されていなかった）
 */
function clearRoomAnswer(token, roomNumber) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;
  const roomStr = String(roomNumber || '').trim();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getTargetSpreadsheet_();
    const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
    if (statusSheet && statusSheet.getLastRow() > 1) {
      // [v2.7] 行は削除せず2列目以降を消す（部屋→行の対応がずれないように）
      const rows = statusSheet.getRange(2, 1, statusSheet.getLastRow() - 1, 1).getValues();
      for (let i = 0; i < rows.length; i++) {
        if (String(rows[i][0]).trim() === roomStr) statusSheet.getRange(i + 2, 2, 1, STATUS_COLS - 1).clearContent();
      }
    }
    invalidateInitialDataCache_();
  } finally {
    lock.releaseLock();
  }
  CacheService.getScriptCache().remove(PUBLIC_MAP_CACHE_KEY);
  writeAuditLog_({ actionType: 'ADMIN_OVERRIDE_RESET_ROOM', actor: actorLabel_(session), targetRoom: roomStr, detail: 'Reset unit status to Unconfirmed' });
  return { success: true };
}

/**
 * 訓練モード切替 / Toggles drill vs. real emergency mode（管理者のみ）
 */
function toggleTrainingMode(token, isTraining) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;
  const result = setTrainingMode_(Boolean(isTraining));
  writeAuditLog_({ actionType: 'ADMIN_TOGGLE_MODE', actor: actorLabel_(session), targetRoom: 'ALL', detail: 'TRAINING_MODE=' + Boolean(isTraining) });
  return result;
}

function setTrainingMode_(trainingFlag) {
  upsertSetting_('TRAINING_MODE', trainingFlag);

  let trainingMsg = getSettingValue_('TRAINING_ANNOUNCEMENT');
  let emergencyMsg = getSettingValue_('EMERGENCY_ANNOUNCEMENT');
  const legacyMsg = getSettingValue_('SYSTEM_ANNOUNCEMENT');

  if (!trainingMsg) {
    trainingMsg = (legacyMsg && !isEmergencyDefaultAnnouncementText(legacyMsg) && isTrainingAnnouncementText(legacyMsg))
      ? legacyMsg
      : DEFAULT_TRAINING_ANNOUNCEMENT;
    upsertSetting_('TRAINING_ANNOUNCEMENT', safeCell_(trainingMsg, 1000));
  }
  if (!emergencyMsg) {
    emergencyMsg = (legacyMsg && !isTrainingAnnouncementText(legacyMsg) && !isEmergencyDefaultAnnouncementText(legacyMsg))
      ? legacyMsg
      : DEFAULT_EMERGENCY_ANNOUNCEMENT;
    upsertSetting_('EMERGENCY_ANNOUNCEMENT', safeCell_(emergencyMsg, 1000));
  }

  const nextMsg = trainingFlag ? trainingMsg : emergencyMsg;
  upsertSetting_('SYSTEM_ANNOUNCEMENT', safeCell_(nextMsg, 1000));
  return {
    success: true,
    announcement: nextMsg,
    trainingAnnouncement: trainingMsg,
    emergencyAnnouncement: emergencyMsg
  };
}

/**
 * 一般世帯への全体状況マップ公開設定切替（管理者のみ）
 */
function togglePublicMap(token, allow) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;
  upsertSetting_('ALLOW_RESIDENT_PUBLIC_MAP', Boolean(allow));
  writeAuditLog_({ actionType: 'ADMIN_TOGGLE_PUBLIC_MAP', actor: actorLabel_(session), targetRoom: 'ALL', detail: 'ALLOW_RESIDENT_PUBLIC_MAP=' + Boolean(allow) });
  return { success: true };
}

/**
 * 要配慮世帯フラグの管理者事前設定・更新（管理者のみ）
 */
function updateUserSupportFlag(token, roomNumber, needsSupport, supportNote) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let result;
  try {
    const ss = getTargetSpreadsheet_();
    const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
    if (!usersSheet || usersSheet.getLastRow() < 1) {
      return { success: false, error: 'USERS_SHEET_NOT_FOUND' };
    }

    const lastCol = usersSheet.getLastColumn();
    if (lastCol < 9) {
      usersSheet.getRange(1, 8).setValue('needs_support');
      usersSheet.getRange(1, 9).setValue('support_note');
    }

    const roomStr = String(roomNumber).trim();
    const rows = usersSheet.getDataRange().getValues();
    let updated = false;
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === roomStr) {
        usersSheet.getRange(i + 1, 8).setValue(Boolean(needsSupport));
        usersSheet.getRange(i + 1, 9).setValue(safeCell_(supportNote, 300));
        updated = true;
        break;
      }
    }
    invalidateInitialDataCache_();
    result = { success: updated, dbFileName: ss.getName() };
  } finally {
    lock.releaseLock();
  }
  writeAuditLog_({ actionType: 'ADMIN_UPDATE_SUPPORT_FLAG', actor: actorLabel_(session), targetRoom: String(roomNumber), detail: 'needsSupport=' + Boolean(needsSupport) });
  return result;
}

/**
 * 年度・管理者（TERM_TITLE / ADMIN_ROOMS / m_users 1対1紐付け）の一括更新（管理者のみ）
 */
function updateTermAndAdminConfig(token, termTitle, adminRoomToEmailMap) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;

  let cleanMap = null;
  if (adminRoomToEmailMap && typeof adminRoomToEmailMap === 'object') {
    cleanMap = {};
    const ss0 = getTargetSpreadsheet_();
    for (const r in adminRoomToEmailMap) {
      const room = String(r).trim();
      const email = normalizeEmail_(adminRoomToEmailMap[r]);
      if (!room || !findUserRow_(ss0, room)) return { success: false, error: 'UNKNOWN_ROOM: ' + room };
      if (!isValidEmail_(email)) return { success: false, error: 'INVALID_EMAIL: ' + room };
      cleanMap[room] = email;
    }
    if (Object.keys(cleanMap).length === 0) cleanMap = null;
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (termTitle) {
      upsertSetting_('TERM_TITLE', safeCell_(String(termTitle).trim(), 60), true);
    }
    if (cleanMap) {
      upsertSetting_('ADMIN_ROOMS', Object.keys(cleanMap).join(','), true);
      const ss = getTargetSpreadsheet_();
      const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
      if (usersSheet && usersSheet.getLastRow() > 1) {
        const rows = usersSheet.getDataRange().getValues();
        for (let i = 1; i < rows.length; i++) {
          const room = String(rows[i][0]).trim();
          if (Object.prototype.hasOwnProperty.call(cleanMap, room)) {
            usersSheet.getRange(i + 1, 3).setValue(cleanMap[room]);
            usersSheet.getRange(i + 1, 6).setValue(true);
            usersSheet.getRange(i + 1, 7).setValue(true);
          } else if (Boolean(rows[i][5])) {
            // 退任した旧役員の管理者フラグを解除
            usersSheet.getRange(i + 1, 6).setValue(false);
          }
        }
      }
    }
    invalidateInitialDataCache_();
  } finally {
    lock.releaseLock();
  }
  clearAdminCheckCache_();
  writeAuditLog_({ actionType: 'ADMIN_UPDATE_TERM_CONFIG', actor: actorLabel_(session), targetRoom: 'ALL', detail: 'term=' + String(termTitle || '') + ' admins=' + (cleanMap ? Object.keys(cleanMap).join(',') : '(unchanged)') });
  return { success: true };
}

/**
 * お知らせメッセージ更新（管理者のみ）
 */
function updateAnnouncement(token, msg) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;
  const nextMsg = String(msg || '').slice(0, 1000);
  const rawMode = getSettingValue_('TRAINING_MODE');
  const isTraining = (rawMode === '' ? true : String(rawMode).toLowerCase() === 'true');
  upsertSetting_(isTraining ? 'TRAINING_ANNOUNCEMENT' : 'EMERGENCY_ANNOUNCEMENT', safeCell_(nextMsg, 1000));
  upsertSetting_('SYSTEM_ANNOUNCEMENT', safeCell_(nextMsg, 1000));
  writeAuditLog_({ actionType: 'ADMIN_UPDATE_ANNOUNCEMENT', actor: actorLabel_(session), targetRoom: 'ALL', detail: nextMsg.slice(0, 200) });
  return {
    success: true,
    announcement: nextMsg,
    isTrainingMode: isTraining
  };
}

/**
 * 全回答リセット（訓練開始前・終了後用・管理者のみ）
 */
function resetAllAnswers(token) {
  const session = requireAdmin_(token);
  if (!session) return AUTH_REQUIRED;
  const ss = getTargetSpreadsheet_();
  const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
  if (statusSheet && statusSheet.getLastRow() > 1) {
    // [v2.7] 部屋番号（1列目）は残して回答だけ消す。全部屋の行を用意しておき、発災時に行の追加で待たないようにする
    statusSheet.getRange(2, 2, statusSheet.getLastRow() - 1, Math.max(statusSheet.getLastColumn() - 1, 1)).clearContent();
  }
  ensureStatusRows_(statusSheet, Object.keys(getRoomIndex_(true)));
  CacheService.getScriptCache().remove(PUBLIC_MAP_CACHE_KEY);
  invalidateInitialDataCache_();
  writeAuditLog_({ actionType: 'ADMIN_RESET_ALL', actor: actorLabel_(session), targetRoom: 'ALL', detail: 'All answers reset' });
  return { success: true };
}

function upsertSetting_(key, value, skipLock) {
  const keyStr = String(key).trim();
  const lock = skipLock ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);
  try {
    const ss = getTargetSpreadsheet_();
    let sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
    if (!sheet) {
      sheet = ss.insertSheet(SHEET_NAMES.SETTINGS);
      sheet.appendRow(['key', 'value']);
    }
    const rows = sheet.getDataRange().getValues();
    const matchedRows = [];
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === keyStr) {
        matchedRows.push(i + 1);
      }
    }
    if (matchedRows.length > 0) {
      sheet.getRange(matchedRows[0], 2).setValue(value);
      for (let j = matchedRows.length - 1; j >= 1; j--) {
        sheet.deleteRow(matchedRows[j]);
      }
    } else {
      sheet.appendRow([keyStr, value]);
    }
    SpreadsheetApp.flush();
    invalidateInitialDataCache_();
  } finally {
    if (lock) lock.releaseLock();
  }
}

/**
 * 画面からの操作ログ記録（ログイン中のみ）。操作者はサーバー側で決定し、クライアントの申告は使いません。
 */
function recordAuditLog(token, entry) {
  const session = getSession_(token);
  if (!session) return AUTH_REQUIRED;
  entry = entry || {};
  const cache = CacheService.getScriptCache();
  const rlKey = 'auditrl_' + sha256Hex_(actorLabel_(session)).slice(0, 32);
  const count = Number(cache.get(rlKey) || 0);
  if (count >= 60) return { success: false, error: 'RATE_LIMITED' };
  cache.put(rlKey, String(count + 1), 600);
  return writeAuditLog_({
    mode: String(entry.mode || '').slice(0, 20),
    actionType: 'CLIENT_' + String(entry.actionType || 'UNKNOWN').replace(/[^A-Z0-9_]/gi, '').slice(0, 40),
    actor: actorLabel_(session),
    targetRoom: String(entry.targetRoom || '-').slice(0, 20),
    detail: String(entry.detail || '').slice(0, 500)
  }, { light: true });
}

/**
 * 操作監査ログの記録 ※内部用
 * [v2.7] シートへの追記は鍵を取らない（appendRow は1行ずつ確実に追加される）。
 *        年度フォルダ内CSVへの追記（ファイル全体の読み書き）は管理操作だけ行い、鍵を取る。
 *        opts.light = true（ログイン・画面操作など件数の多い記録）はシートのみ。
 */
function writeAuditLog_(entry, opts) {
  opts = opts || {};
  try {
    const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    const rowData = [
      Utilities.getUuid(),
      nowStr,
      safeCell_(entry.term || DEFAULT_CONFIG.TERM_TITLE_JA, 60),
      safeCell_(entry.mode || '-', 20),
      safeCell_(entry.actionType || 'UNKNOWN', 60),
      safeCell_(entry.actor || 'Unknown', 120),
      safeCell_(entry.targetRoom || '-', 20),
      safeCell_(entry.detail || '', 500)
    ];

    const ss = getTargetSpreadsheet_();
    if (ss) {
      const auditSheet = ss.getSheetByName(SHEET_NAMES.AUDIT_LOGS);
      if (auditSheet) auditSheet.appendRow(rowData);
    }

    if (!opts.light) {
      const lock = LockService.getScriptLock();
      if (lock.tryLock(5000)) {
        try { appendAuditLogToDriveCsv_(rowData); } finally { lock.releaseLock(); }
      }
    }
    return { success: true };
  } catch (e) {
    console.warn('Audit log write warning: ' + e.toString());
    return { success: false, error: 'AUDIT_WRITE_FAILED' };
  }
}

/**
 * 年度フォルダ内へ監査ログCSVを自動生成・追記
 */
function appendAuditLogToDriveCsv_(rowData) {
  try {
    const folder = getOrCreateYearFolder_();
    const csvLine = rowData.map(function(col) {
      return '"' + String(col).replace(/"/g, '""') + '"';
    }).join(',') + '\r\n';

    const fileIter = folder.getFilesByName(DEFAULT_CONFIG.DRIVE_AUDIT_FILE_NAME);
    if (fileIter.hasNext()) {
      const file = fileIter.next();
      const currentContent = file.getBlob().getDataAsString('UTF-8');
      file.setContent(currentContent + csvLine);
    } else {
      const header = '"audit_id","timestamp","term","mode","action_type","actor","target_room","detail"\r\n';
      folder.createFile(DEFAULT_CONFIG.DRIVE_AUDIT_FILE_NAME, '\uFEFF' + header + csvLine, MimeType.CSV);
    }
  } catch (e) {
    console.warn('Drive CSV append skipped: ' + e.toString());
  }
}

/**
 * 初回起動時にスプレッドシートの各シートと初期マスタを自動構築
 * Initializes all required sheets and sample unit data on first run.
 */
const INIT_OK_CACHE_KEY = 'initok_v27';

function initSpreadsheetIfNeeded_() {
  // [v2.7] 一度確認したら6時間は確認を省く（画面を開くたびにシートの有無を調べない）
  const cache = CacheService.getScriptCache();
  if (cache.get(INIT_OK_CACHE_KEY)) return;
  initSpreadsheetNow_();
  cache.put(INIT_OK_CACHE_KEY, '1', 21600);
}

function initSpreadsheetNow_() {
  const ss = getTargetSpreadsheet_();
  if (!ss) return;

  if (!ss.getSheetByName(SHEET_NAMES.USERS)) {
    const u = ss.insertSheet(SHEET_NAMES.USERS);
    u.appendRow(['room_number', 'owner_name', 'primary_email', 'member_count', 'pin_code', 'is_admin', 'has_registered_email', 'needs_support', 'support_note', 'floor']);

    const adminEmails = DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL;
    const floorConfig = DEFAULT_CONFIG.FLOOR_CONFIG;
    const floors = sortFloorKeysAsc(Object.keys(floorConfig));

    for (let idx = 0; idx < floors.length; idx++) {
      const f = floors[idx];
      const rooms = buildRoomsForFloor(f, floorConfig[f]);
      for (let i = 0; i < rooms.length; i++) {
        const room = rooms[i];
        const isAdmin = Boolean(adminEmails[room]);
        // サンプルとして約8割の世帯をメール登録済みとして初期化（スプレッドシート上で自由に変更可能）
        const hasReg = isAdmin || (((i + 1) % 5) !== 0);
        const email = adminEmails[room] || '';
        u.appendRow([room, '', email, 2, buildDefaultPinCode(room), isAdmin, hasReg, false, '', String(f)]);
      }
    }
  }

  if (!ss.getSheetByName(SHEET_NAMES.STATUS)) {
    const s = ss.insertSheet(SHEET_NAMES.STATUS);
    s.appendRow(['room_number', 'last_updated', 'updated_by', 'safety_status', 'member_count', 'safe_count', 'is_power_outage', 'is_water_outage', 'memo', 'is_proxy', 'is_door_tag', 'is_door_stuck', 'is_other_issue']);
    ensureStatusRows_(s, Object.keys(getRoomIndex_(true)));
  }

  if (!ss.getSheetByName(SHEET_NAMES.LOGS)) {
    const l = ss.insertSheet(SHEET_NAMES.LOGS);
    l.appendRow(['log_id', 'timestamp', 'room_number', 'updated_by', 'safety_status', 'member_count', 'safe_count', 'is_power_outage', 'is_water_outage', 'memo', 'is_proxy', 'is_door_tag', 'is_door_stuck', 'is_other_issue']);
  }

  if (!ss.getSheetByName(SHEET_NAMES.AUDIT_LOGS)) {
    const a = ss.insertSheet(SHEET_NAMES.AUDIT_LOGS);
    a.appendRow(['audit_id', 'timestamp', 'term', 'mode', 'action_type', 'actor', 'target_room', 'detail']);
  }

  if (!ss.getSheetByName(SHEET_NAMES.SETTINGS)) {
    const st = ss.insertSheet(SHEET_NAMES.SETTINGS);
    st.appendRow(['key', 'value']);
    st.appendRow(['TERM_TITLE', DEFAULT_CONFIG.TERM_TITLE_JA]);
    st.appendRow(['ADMIN_ROOMS', DEFAULT_CONFIG.ADMIN_ROOMS.join(',')]);
    st.appendRow(['TRAINING_MODE', true]);
    st.appendRow(['ALLOW_RESIDENT_PUBLIC_MAP', DEFAULT_CONFIG.ALLOW_RESIDENT_PUBLIC_MAP]);
    st.appendRow(['SYSTEM_ANNOUNCEMENT', '【防災訓練 / Safety Drill】現在、大規模地震を想定したマンション安否確認訓練を実施中です。各世帯は速やかに安否状況を報告してください。']);
  }

  const defaultSheet = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) {
    ss.deleteSheet(defaultSheet);
  }
}

/**
 * [v2.6] GASエディタ（所有者）からの実行以外を拒否する。
 * Webアプリ経由（匿名の利用者）では getActiveUser が空になるため、ここで止まります。
 */
function assertEditorRun_() {
  const active = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  const effective = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (!active || active !== effective) {
    throw new Error('この関数はGASエディタから所有者アカウントで実行してください。');
  }
}
