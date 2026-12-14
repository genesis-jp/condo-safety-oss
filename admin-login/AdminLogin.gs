/**
 * 安否確認システム 管理者ログイン用 Webアプリ（OSS v2.6）
 * ============================================================================
 * 本体とは別のGASプロジェクトとして作成してください（本体のDriveやメール権限を持たせないため）。
 *
 * 役割: Googleアカウントでログインした人のメールアドレスを、Googleの確認結果として本体へ渡すだけ。
 *       Googleアカウントにパスキーを設定していれば、ログインは端末のパスキー（顔・指紋）で行われます。
 *       このプロジェクトはスプレッドシートを一切読み書きしません。管理者かどうかの判定は本体が行います。
 *
 * デプロイ設定:
 *   - 次のユーザーとして実行: 「ウェブアプリケーションにアクセスしているユーザー」
 *   - アクセスできるユーザー: 「Google アカウントを持つ全員」
 *
 * スクリプトプロパティ（プロジェクトの設定 ＞ スクリプト プロパティ）:
 *   - ADMIN_TICKET_SECRET : 本体の setupAdminLoginSecret() の実行ログに表示された値
 *   - MAIN_APP_URL        : 本体のWebアプリURL（https://script.google.com/macros/s/.../exec）
 * ============================================================================
 */

const TICKET_TTL_MS = 3 * 60 * 1000;

function doGet(e) {
  const props = PropertiesService.getScriptProperties();
  const secret = cleanProp_(props.getProperty('ADMIN_TICKET_SECRET'));
  const mainUrl = cleanProp_(props.getProperty('MAIN_APP_URL'));
  const nonce = String((e && e.parameter && e.parameter.n) || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 64);
  const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();

  const t = HtmlService.createTemplate(PAGE_HTML_);
  t.email = email;
  t.ok = false;
  t.message = '';
  t.returnUrl = '';

  const setupError = checkSetup_(secret, mainUrl);
  if (setupError) {
    t.message = setupError;
  } else if (!email) {
    t.message = 'Googleアカウントのメールアドレスを取得できませんでした。複数のGoogleアカウントにログインしている場合は、シークレットタブで開き直してください。';
  } else if (!nonce) {
    t.message = '安否確認システムの「管理者としてログイン」ボタンから開いてください。';
  } else {
    const now = Date.now();
    const ticket = sign_({ email: email, n: nonce, jti: Utilities.getUuid(), iat: now, exp: now + TICKET_TTL_MS }, secret);
    t.ok = true;
    t.returnUrl = mainUrl + '?adminTicket=' + encodeURIComponent(ticket);
  }

  return t.evaluate()
    .setTitle('管理者ログイン（Googleアカウント）')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// 貼り付け時に入りやすい空白・改行・引用符を取り除く
function cleanProp_(v) {
  return String(v || '').replace(/[\s\u3000"'“”‘’]/g, '');
}

function checkSetup_(secret, mainUrl) {
  const missing = [];
  if (secret.length < 32) missing.push('ADMIN_TICKET_SECRET（本体で setupAdminLoginSecret を実行して表示された値）');
  if (!/^https:\/\/script\.google\.com\/(a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/[A-Za-z0-9_-]+\/exec$/.test(mainUrl)) {
    missing.push('MAIN_APP_URL（本体のWebアプリURL。https://script.google.com/macros/s/…/exec の形。末尾が /dev のテスト用URLは不可）');
  }
  if (!missing.length) return '';
  return '管理者ログインの初期設定が完了していません。この「管理者ログイン用」プロジェクトのスクリプトプロパティに次を設定してください: ' + missing.join(' / ');
}

/**
 * 【設定確認用】GASエディタでこの関数を実行すると、スクリプトプロパティの設定状況を実行ログに表示します。
 */
function checkSetup() {
  const props = PropertiesService.getScriptProperties();
  const secret = cleanProp_(props.getProperty('ADMIN_TICKET_SECRET'));
  const mainUrl = cleanProp_(props.getProperty('MAIN_APP_URL'));
  Logger.log('ADMIN_TICKET_SECRET: ' + (secret ? ('設定あり（' + secret.length + '文字、先頭 ' + secret.slice(0, 6) + '…）') : '未設定'));
  Logger.log('MAIN_APP_URL: ' + (mainUrl || '未設定'));
  Logger.log(checkSetup_(secret, mainUrl) || '✅ 設定はOKです');
}

function sign_(payload, secret) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify(payload), Utilities.Charset.UTF_8);
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, secret));
  return body + '.' + sig;
}

const PAGE_HTML_ = '<!DOCTYPE html><html><head><base target="_top"><meta charset="utf-8">' +
  '<style>body{font-family:"Noto Sans JP",sans-serif;background:#f8fafc;margin:0;padding:2rem 1rem;color:#0f172a}' +
  '.box{max-width:420px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:1.5rem;text-align:center}' +
  'a.btn{display:block;margin-top:1.2rem;padding:1rem;background:#0f766e;color:#fff;border-radius:10px;font-weight:800;text-decoration:none;font-size:1.05rem}' +
  '.err{color:#dc2626;font-weight:700}.sub{font-size:.85rem;color:#64748b;margin-top:.8rem}</style></head><body><div class="box">' +
  '<? if (ok) { ?>' +
  '<div style="font-size:2rem">✅</div><h3>Googleアカウントを確認しました</h3><div><?= email ?></div>' +
  '<a class="btn" href="<?= returnUrl ?>">安否確認システムに戻ってログイン</a>' +
  '<div class="sub">このボタンは3分間有効です。</div>' +
  '<? } else { ?>' +
  '<div style="font-size:2rem">⚠️</div><p class="err"><?= message ?></p>' +
  '<? } ?>' +
  '</div></body></html>';
