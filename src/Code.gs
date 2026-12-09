/**
 * ============================================================================
 * 🏢 マンション・集合住宅 安否確認システム (Open Source Edition v2.5)
 * Condo / Apartment Resident Safety Check System — Google Apps Script Backend
 * ============================================================================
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

function getSettingValue(key) {
  const ss = getTargetSpreadsheet();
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
function getOrCreateYearFolder() {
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
function getTargetSpreadsheet() {
  let ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;

  const yearFolder = getOrCreateYearFolder();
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

  const allFiles = DriveApp.getFilesByName(DEFAULT_CONFIG.DRIVE_DB_FILE_NAME);
  if (allFiles.hasNext()) {
    const file = allFiles.next();
    try { file.moveTo(yearFolder); } catch (ignore) {}
    ss = SpreadsheetApp.open(file);
    props.setProperty(propKey, ss.getId());
    return ss;
  }

  ss = SpreadsheetApp.create(DEFAULT_CONFIG.DRIVE_DB_FILE_NAME);
  try { DriveApp.getFileById(ss.getId()).moveTo(yearFolder); } catch (ignore) {}
  props.setProperty(propKey, ss.getId());
  return ss;
}

/**
 * Webアプリ画面の描画 (index.html を返す)
 * Serves the main web application HTML.
 */
function doGet(e) {
  initSpreadsheetIfNeeded();
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle(DEFAULT_CONFIG.BUILDING_NAME_JA + ' 安否確認システム / ' + DEFAULT_CONFIG.BUILDING_NAME_EN + ' Safety Check')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

const INITIAL_DATA_CACHE_KEY = 'INITIAL_DATA_CACHE_V1';
const INITIAL_DATA_CACHE_TTL_SEC = 20;

function invalidateInitialDataCache_() {
  try {
    CacheService.getScriptCache().remove(INITIAL_DATA_CACHE_KEY);
  } catch (e) {}
}

/**
 * 初期データの取得 (クライアント起動時に呼び出し)
 * Fetches initial household list, latest safety status, and system settings.
 * ※発災直後の同時アクセス集中対策として CacheService（20秒キャッシュ）を使用し、
 *   書き込み・設定変更時は即座にキャッシュを破棄して最新状態を保証します。
 */
function getInitialData() {
  try {
    const cached = CacheService.getScriptCache().get(INITIAL_DATA_CACHE_KEY);
    if (cached) {
      return JSON.parse(cached);
    }
  } catch (e) {}

  initSpreadsheetIfNeeded();
  const ss = getTargetSpreadsheet();
  const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
  const settingsSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);

  const safetyAnswers = {};
  if (statusSheet && statusSheet.getLastRow() > 1) {
    const rows = statusSheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const [roomNumber, lastUpdated, updatedBy, safetyStatus, memberCount, safeCount, isPowerOutage, isWaterOutage, memo, isProxy, isDoorTag, isDoorStuck, isOtherIssue] = rows[i];
      if (roomNumber) {
        safetyAnswers[String(roomNumber)] = {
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
          pinCode: String(pinCode || buildDefaultPinCode(roomStr)),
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
    success: true,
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
 * 管理者ログイン時のGoogleアカウント1対1照合（他室の選択・なりすまし防止）
 * Verifies whether the Google email is registered as an Admin and returns its 1-to-1 bound Unit Number.
 */
function verifyAdminRoleByGoogleSession(clientEmailInput) {
  const sessionEmail = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const targetEmail = String(clientEmailInput || sessionEmail || '').trim().toLowerCase();

  if (!targetEmail) {
    return { isAdmin: false, email: '', roomNumber: null, reason: 'NO_EMAIL' };
  }

  // 1. スプレッドシートの m_users シートからメールアドレスで部屋番号を1対1逆引き
  const ss = getTargetSpreadsheet();
  const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
  let matchedRoom = null;

  if (usersSheet && usersSheet.getLastRow() > 1) {
    const rows = usersSheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const room = String(rows[i][0]).trim();
      const email = String(rows[i][2]).trim().toLowerCase();
      const isAdmin = Boolean(rows[i][5]);
      if (isAdmin && email && email === targetEmail) {
        matchedRoom = room;
        break;
      }
    }
  }

  // 2. m_settings の ADMIN_ROOMS 取得（未設定時は DEFAULT_CONFIG.ADMIN_ROOMS）
  let activeAdminRooms = DEFAULT_CONFIG.ADMIN_ROOMS.slice();
  const settingsSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (settingsSheet && settingsSheet.getLastRow() > 1) {
    const sRows = settingsSheet.getDataRange().getValues();
    for (let i = 1; i < sRows.length; i++) {
      if (String(sRows[i][0]) === 'ADMIN_ROOMS' && String(sRows[i][1] || '').trim()) {
        activeAdminRooms = String(sRows[i][1]).split(',').map(function(s) { return s.trim(); }).filter(Boolean);
        break;
      }
    }
  }

  // 3. DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL からのフォールバック照合
  if (!matchedRoom) {
    for (const r in DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL) {
      if (String(DEFAULT_CONFIG.ADMIN_ROOM_TO_EMAIL[r]).trim().toLowerCase() === targetEmail) {
        if (activeAdminRooms.indexOf(r) !== -1) {
          matchedRoom = r;
        }
        break;
      }
    }
  }

  // 4. 役員専用Googleグループ (ADMIN_GOOGLE_GROUP) のメンバー、または
  //    住民グループ (RESIDENT_GOOGLE_GROUP) のオーナー/マネージャー権限を確認
  let isBoardGroupMember = false;
  let isResidentGroupOwner = false;

  if (DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP && DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP.indexOf('example') === -1 && DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP.indexOf('your-condo') === -1) {
    try {
      const adminGroup = GroupsApp.getGroupByEmail(DEFAULT_CONFIG.ADMIN_GOOGLE_GROUP);
      if (adminGroup && adminGroup.hasUser(targetEmail)) {
        isBoardGroupMember = true;
      }
    } catch (e) {}
  }

  if (DEFAULT_CONFIG.RESIDENT_GOOGLE_GROUP && DEFAULT_CONFIG.RESIDENT_GOOGLE_GROUP.indexOf('example') === -1) {
    try {
      const resGroup = GroupsApp.getGroupByEmail(DEFAULT_CONFIG.RESIDENT_GOOGLE_GROUP);
      if (resGroup) {
        const role = resGroup.getRole(targetEmail);
        if (role === GroupsApp.Role.OWNER || role === GroupsApp.Role.MANAGER) {
          isResidentGroupOwner = true;
        }
      }
    } catch (e) {}
  }

  // m_users / ADMIN_ROOM_TO_EMAIL に一致せず、かつ役員グループ／オーナー権限もない場合は拒否
  if (!matchedRoom && !isBoardGroupMember && !isResidentGroupOwner) {
    return { isAdmin: false, email: targetEmail, roomNumber: null, reason: 'NOT_ADMIN_OR_BOARD_GROUP' };
  }

  // 役員グループ／オーナー権限はあるが m_users に個別メール未紐付けの場合でも管理者として許可
  const pkInfo = getStoredPasskeyByEmail(targetEmail);
  return {
    isAdmin: true,
    email: targetEmail,
    roomNumber: matchedRoom || '401',
    isBoardGroupMember: isBoardGroupMember,
    isResidentGroupOwner: isResidentGroupOwner,
    hasPasskey: Boolean(pkInfo),
    credentialId: pkInfo ? pkInfo.credentialId : ''
  };
}

/**
 * 登録済みパスキー（WebAuthn credentialId）をメールアドレスから検索
 */
function getStoredPasskeyByEmail(email) {
  const ss = getTargetSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.PASSKEYS);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toLowerCase() === cleanEmail && rows[i][2]) {
      return {
        email: cleanEmail,
        roomNumber: String(rows[i][1] || ''),
        credentialId: String(rows[i][2] || '')
      };
    }
  }
  return null;
}

/**
 * WebAuthn パスキー（Credential ID）をスプレッドシートへ登録・更新
 */
function registerAdminPasskey(email, roomNumber, credentialId) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const credStr = String(credentialId || '').trim();
    if (!cleanEmail || !credStr) return { success: false, error: 'INVALID_PARAMS' };

    const ss = getTargetSpreadsheet();
    let sheet = ss.getSheetByName(SHEET_NAMES.PASSKEYS);
    if (!sheet) {
      sheet = ss.insertSheet(SHEET_NAMES.PASSKEYS);
      sheet.appendRow(['email', 'room_number', 'credential_id', 'updated_at']);
    }

    const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    const rows = sheet.getDataRange().getValues();
    let foundRow = -1;
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim().toLowerCase() === cleanEmail) {
        foundRow = i + 1;
        break;
      }
    }
    if (foundRow > 0) {
      sheet.getRange(foundRow, 2, 1, 3).setValues([[String(roomNumber || ''), credStr, nowStr]]);
    } else {
      sheet.appendRow([cleanEmail, String(roomNumber || ''), credStr, nowStr]);
    }
    return { success: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * WebAuthn パスキーの Credential ID 一致検証
 */
function verifyAdminPasskeyAssertion(email, credentialId) {
  const stored = getStoredPasskeyByEmail(email);
  if (!stored) return { verified: false, reason: 'NO_PASSKEY_REGISTERED' };
  const verified = (stored.credentialId === String(credentialId || '').trim());
  return { verified: verified };
}

/* ============================================================================
 * [v2.1.0 コメントアウト保持]
 * 災害発生時はメール遅延やコード入力の手間が初動の妨げとなるため、
 * ワンタイムパスワード（OTP）メール送信・検証は使用せずコメントとして保持します。
 * 管理者認証はパスキー認証（保存済みデバイス生体認証 ／ 未保存時はGoogleアカウント認証Popup）のみで行います。
 * ============================================================================
function sendAdminOtpEmail(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return { success: false, error: 'NO_EMAIL' };

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = Date.now() + 5 * 60 * 1000;
  PropertiesService.getScriptProperties().setProperty(
    'ADMIN_OTP_' + cleanEmail,
    JSON.stringify({ otp: otp, expiresAt: expiresAt })
  );

  try {
    MailApp.sendEmail({
      to: cleanEmail,
      subject: '【' + DEFAULT_CONFIG.BUILDING_NAME_JA + ' 安否確認システム】管理者ログイン確認コード',
      body: '管理者ダッシュボードへのログイン確認コードをお送りします。\n\n' +
            '確認コード（5分間有効）: ' + otp + '\n\n' +
            '※このメールに心当たりがない場合は破棄してください。'
    });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

function verifyAdminOtp(email, otpInput) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty('ADMIN_OTP_' + cleanEmail);
  if (!raw) return { verified: false, reason: 'OTP_NOT_FOUND' };

  try {
    const data = JSON.parse(raw);
    if (Date.now() > Number(data.expiresAt || 0)) {
      props.deleteProperty('ADMIN_OTP_' + cleanEmail);
      return { verified: false, reason: 'OTP_EXPIRED' };
    }
    if (String(otpInput || '').trim() === String(data.otp)) {
      props.deleteProperty('ADMIN_OTP_' + cleanEmail);
      return { verified: true };
    }
    return { verified: false, reason: 'OTP_MISMATCH' };
  } catch (e) {
    return { verified: false, reason: 'OTP_PARSE_ERROR' };
  }
}
============================================================================ */

/**
 * 安否回答の登録・上書き保存（住民自己申告 および 管理者による代行入力の両対応）
 * Saves or updates a household's safety status (supports both resident self-report and admin proxy override).
 */
function submitSafetyAnswer(payload) {
  // [v2.5.1] 再送時の二重登録防止: 同じ送信IDは6時間以内なら処理済みとして返す
  const submissionId = String((payload && payload.clientSubmissionId) || '');
  const cache = CacheService.getScriptCache();
  const cacheKey = submissionId ? ('sub_' + submissionId).slice(0, 240) : '';
  if (cacheKey) {
    const done = cache.get(cacheKey);
    if (done) return { success: true, timestamp: done, duplicate: true };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (cacheKey) {
      const doneInLock = cache.get(cacheKey);
      if (doneInLock) return { success: true, timestamp: doneInLock, duplicate: true };
    }
    const ss = getTargetSpreadsheet();
    const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
    const logSheet = ss.getSheetByName(SHEET_NAMES.LOGS);
    const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');

    const roomStr = String(payload.roomNumber);
    const updatedBy = String(payload.updatedBy || ('Room ' + roomStr));
    const status = String(payload.safetyStatus || '無事在宅');
    const memberCount = Number(payload.memberCount || 1);
    const safeCount = Number(payload.safeCount || 0);
    const isPower = Boolean(payload.isPowerOutage);
    const isWater = Boolean(payload.isWaterOutage);
    const memo = String(payload.memo || '');
    const isProxy = Boolean(payload.isProxy);
    const isDoorTag = Boolean(payload.isDoorTag);
    const isDoorStuck = Boolean(payload.isDoorStuck);
    const isOtherIssue = Boolean(payload.isOtherIssue);

    // 1. 履歴シート (t_safety_logs) へ追記
    if (logSheet) {
      logSheet.appendRow([
        Utilities.getUuid(),
        nowStr,
        roomStr,
        updatedBy,
        status,
        memberCount,
        safeCount,
        isPower,
        isWater,
        memo,
        isProxy,
        isDoorTag,
        isDoorStuck,
        isOtherIssue
      ]);
    }

    // 2. 最新状態シート (t_latest_status) の該当部屋を上書き
    if (statusSheet) {
      const rows = statusSheet.getDataRange().getValues();
      let foundRowIndex = -1;
      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0]) === roomStr) {
          foundRowIndex = i + 1;
          break;
        }
      }
      const rowValues = [roomStr, nowStr, updatedBy, status, memberCount, safeCount, isPower, isWater, memo, isProxy, isDoorTag, isDoorStuck, isOtherIssue];
      if (foundRowIndex > 0) {
        statusSheet.getRange(foundRowIndex, 1, 1, rowValues.length).setValues([rowValues]);
      } else {
        statusSheet.appendRow(rowValues);
      }
    }

    if (cacheKey) cache.put(cacheKey, nowStr, 21600);
    invalidateInitialDataCache_();
    return { success: true, timestamp: nowStr };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 訓練モード切替 / Toggles drill vs. real emergency mode
 */
function toggleTrainingMode(isTraining) {
  const trainingFlag = Boolean(isTraining);
  upsertSetting('TRAINING_MODE', trainingFlag);

  let trainingMsg = getSettingValue('TRAINING_ANNOUNCEMENT');
  let emergencyMsg = getSettingValue('EMERGENCY_ANNOUNCEMENT');
  const legacyMsg = getSettingValue('SYSTEM_ANNOUNCEMENT');

  if (!trainingMsg) {
    trainingMsg = (legacyMsg && !isEmergencyDefaultAnnouncementText(legacyMsg) && isTrainingAnnouncementText(legacyMsg))
      ? legacyMsg
      : DEFAULT_TRAINING_ANNOUNCEMENT;
    upsertSetting('TRAINING_ANNOUNCEMENT', trainingMsg);
  }
  if (!emergencyMsg) {
    emergencyMsg = (legacyMsg && !isTrainingAnnouncementText(legacyMsg) && !isEmergencyDefaultAnnouncementText(legacyMsg))
      ? legacyMsg
      : DEFAULT_EMERGENCY_ANNOUNCEMENT;
    upsertSetting('EMERGENCY_ANNOUNCEMENT', emergencyMsg);
  }

  const nextMsg = trainingFlag ? trainingMsg : emergencyMsg;
  upsertSetting('SYSTEM_ANNOUNCEMENT', nextMsg);
  return {
    success: true,
    announcement: nextMsg,
    trainingAnnouncement: trainingMsg,
    emergencyAnnouncement: emergencyMsg
  };
}

/**
 * 一般世帯への全体状況マップ公開設定切替 / Toggles resident public map visibility
 */
function togglePublicMap(allow) {
  upsertSetting('ALLOW_RESIDENT_PUBLIC_MAP', Boolean(allow));
  return { success: true };
}

/**
 * 要配慮世帯フラグの管理者事前設定・更新
 * Updates pre-registered support-needed flag and note for a unit (Admin only).
 */
function updateUserSupportFlag(roomNumber, needsSupport, supportNote) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getTargetSpreadsheet();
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
        usersSheet.getRange(i + 1, 9).setValue(String(supportNote || ''));
        updated = true;
        break;
      }
    }
    invalidateInitialDataCache_();
    return { success: updated };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 年度・管理者（TERM_TITLE / ADMIN_ROOMS / m_users 1対1紐付け）の一括更新
 * Updates board term title, ADMIN_ROOMS in m_settings, and admin mappings in m_users.
 */
function updateTermAndAdminConfig(termTitle, adminRoomToEmailMap) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (termTitle) {
      upsertSetting('TERM_TITLE', String(termTitle).trim(), true);
    }
    if (adminRoomToEmailMap && typeof adminRoomToEmailMap === 'object') {
      const newAdminRooms = Object.keys(adminRoomToEmailMap).map(function(r) { return String(r).trim(); }).filter(Boolean);
      upsertSetting('ADMIN_ROOMS', newAdminRooms.join(','), true);

      const ss = getTargetSpreadsheet();
      const usersSheet = ss.getSheetByName(SHEET_NAMES.USERS);
      if (usersSheet && usersSheet.getLastRow() > 1) {
        const rows = usersSheet.getDataRange().getValues();
        for (let i = 1; i < rows.length; i++) {
          const room = String(rows[i][0]).trim();
          if (Object.prototype.hasOwnProperty.call(adminRoomToEmailMap, room)) {
            const newEmail = String(adminRoomToEmailMap[room] || '').trim().toLowerCase();
            usersSheet.getRange(i + 1, 3).setValue(newEmail);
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
    return { success: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * お知らせメッセージ更新 / Updates HQ announcement banner
 */
function updateAnnouncement(msg) {
  const nextMsg = String(msg || '');
  const rawMode = getSettingValue('TRAINING_MODE');
  const isTraining = (rawMode === '' ? true : String(rawMode).toLowerCase() === 'true');
  if (isTraining) {
    upsertSetting('TRAINING_ANNOUNCEMENT', nextMsg);
  } else {
    upsertSetting('EMERGENCY_ANNOUNCEMENT', nextMsg);
  }
  upsertSetting('SYSTEM_ANNOUNCEMENT', nextMsg);
  return {
    success: true,
    announcement: nextMsg,
    isTrainingMode: isTraining
  };
}

/**
 * 全回答リセット（訓練開始前・終了後用） / Resets all safety responses
 */
function resetAllAnswers() {
  const ss = getTargetSpreadsheet();
  const statusSheet = ss.getSheetByName(SHEET_NAMES.STATUS);
  if (statusSheet && statusSheet.getLastRow() > 1) {
    statusSheet.getRange(2, 1, statusSheet.getLastRow() - 1, statusSheet.getLastColumn()).clearContent();
  }
  invalidateInitialDataCache_();
  return { success: true };
}

function upsertSetting(key, value, skipLock) {
  const keyStr = String(key).trim();
  const lock = skipLock ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(10000);
  try {
    const ss = getTargetSpreadsheet();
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
 * 操作監査ログの記録（Googleドライブ内スプレッドシート ＆ 年度フォルダ内CSVへ自動保存）
 * Records an audit log entry to both the `t_audit_logs` sheet and the Drive CSV file.
 */
function recordAuditLog(entry) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    const activeGoogleUser = String(Session.getActiveUser().getEmail() || '');
    const rowData = [
      Utilities.getUuid(),
      nowStr,
      String(entry.term || DEFAULT_CONFIG.TERM_TITLE_JA),
      String(entry.mode || '訓練/Drill'),
      String(entry.actionType || 'UNKNOWN'),
      String(entry.actor || activeGoogleUser || 'Unknown'),
      String(entry.targetRoom || '-'),
      String(entry.detail || '')
    ];

    const ss = getTargetSpreadsheet();
    if (ss) {
      let auditSheet = ss.getSheetByName(SHEET_NAMES.AUDIT_LOGS);
      if (!auditSheet) {
        auditSheet = ss.insertSheet(SHEET_NAMES.AUDIT_LOGS);
        auditSheet.appendRow(['audit_id', 'timestamp', 'term', 'mode', 'action_type', 'actor', 'target_room', 'detail']);
      }
      auditSheet.appendRow(rowData);
    }

    appendAuditLogToDriveCsv(rowData);
    return { success: true };
  } catch (e) {
    console.warn('Audit log write warning: ' + e.toString());
    return { success: false, error: e.toString() };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 年度フォルダ内へ監査ログCSVを自動生成・追記
 */
function appendAuditLogToDriveCsv(rowData) {
  try {
    const folder = getOrCreateYearFolder();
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
function initSpreadsheetIfNeeded() {
  const ss = getTargetSpreadsheet();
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
