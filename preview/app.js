/**
 * さいたま市里親会 LIFF 会員登録アプリ
 *
 * 画面遷移:
 *   loading → agreement → choose → newHousehold → newMember(代表者)
 *                                 → searchHousehold → joinConfirm → joinMember → done
 *   loading → home (登録済み)
 */

const KU_OPTIONS = [
  '西区', '北区', '大宮区', '見沼区', '中央区',
  '桜区', '浦和区', '南区', '緑区', '岩槻区',
];
const FOSTER_TYPES = ['養育里親', '養子縁組里親', '親族里親', '専門里親', 'その他'];
const JOIN_ROLES = ['配偶者', '子ども', '同居家族', 'その他'];

// 同意取得時の文書バージョン（terms.html / privacy.html の版と一致させること）
const TERMS_VERSION = 'v0.2';
const PRIVACY_VERSION = 'v0.3';

const state = {
  profile: null,
  idToken: null,
  // 入力中データ
  agreedTerms: false,
  agreedPrivacy: false,
  newHousehold: null, // { ku, lastName, firstName, phone, fosterType }
  joinHousehold: null, // 検索ヒット結果
  events: null,        // listEvents の結果キャッシュ
  adminRoster: null,   // 管理: 行事名簿 { eventId, event, rows }
  adminEvents: null,   // 管理: 行事一覧（編集フォーム用）
  adminFees: null,     // 管理: 会費 { fiscalYear, households, unpaidOnly }
  adminMaterials: null,// 管理: 資料一覧
  isGuest: false,      // ゲスト（児相・共有パスコード）でログイン中か
  matView: { q: '', filter: 'all', sort: 'date' },   // 資料の絞り込み・並べ替え
  evtView: { q: '', filter: 'all', sort: 'date' },   // 行事の絞り込み・並べ替え
  botLogView: { q: '', filter: 'all', sort: 'date' }, // Q&Aボットログの絞り込み・並べ替え
};

// ===== 一覧の検索＋絞り込みチップ＋並べ替えバー（資料・行事で共用） =====
// opts: { view, filters:[{key,label,cls}], sorts:[{key,label}], placeholder, onChange }
function listControlsHtml(opts) {
  const v = opts.view;
  const chips = opts.filters.map(f =>
    `<button class="fchip${v.filter === f.key ? ' sel' : ''}${f.cls ? ' ' + f.cls : ''}" data-f="${f.key}">${escapeHtml(f.label)}</button>`).join('');
  const sorts = opts.sorts.map(s =>
    `<option value="${s.key}" ${v.sort === s.key ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('');
  return `
    <div class="toolbar">
      <span style="position:relative;flex:1 1 200px;display:flex;align-items:center">
        <span style="position:absolute;left:10px;color:var(--muted);display:flex">${icon('search')}</span>
        <input class="search-input" id="lc-q" style="padding-left:32px;flex:1" placeholder="${escapeHtml(opts.placeholder || '検索…')}" value="${escapeAttr(v.q)}">
      </span>
      <select class="sortselect" id="lc-sort">${sorts}</select>
    </div>
    <div class="filterbar" id="lc-filters">${chips}</div>`;
}
// onChange は「一覧部分だけ」を再描画する。検索欄・チップ自体は作り直さないので
// 入力中にフォーカスが外れない。
function wireListControls(opts) {
  const v = opts.view;
  const q = document.getElementById('lc-q');
  if (q) q.oninput = () => { v.q = q.value; opts.onChange(); };
  const sort = document.getElementById('lc-sort');
  if (sort) sort.onchange = () => { v.sort = sort.value; opts.onChange(); };
  document.querySelectorAll('#lc-filters .fchip').forEach(b => {
    b.onclick = () => {
      v.filter = b.dataset.f;
      document.querySelectorAll('#lc-filters .fchip').forEach(x => x.classList.toggle('sel', x === b));
      opts.onChange();
    };
  });
}
// 検索語の一致（タイトル・カテゴリ等の連結文字列に対して）
function matchQuery(q, text) {
  const s = (q || '').trim().toLowerCase();
  if (!s) return true;
  return String(text || '').toLowerCase().includes(s);
}

const $app = document.getElementById('app');

// ===== 起動 =====
async function init() {
  // ゲスト用URL（児相など）：LINEを使わず、共有パスコードで管理画面に入る
  if (window.GUEST_MODE) return initGuest();
  try {
    await liff.init({ liffId: window.APP_CONFIG.LIFF_ID });
  } catch (e) {
    return renderError('LIFFの初期化に失敗しました', e.message);
  }
  if (!liff.isLoggedIn()) {
    liff.login();
    return;
  }
  try {
    state.profile = await liff.getProfile();
    state.idToken = liff.getIDToken();
  } catch (e) {
    return renderError('プロフィール取得に失敗しました', e.message);
  }

  // PC等で古い（期限切れの）IDトークンが残っていると invalid_token になる。
  // その場合はログインし直してトークンを取り直す（ループ防止フラグ付き）。
  if (tokenLooksExpired(state.idToken)) {
    if (reauthFlagGet()) {
      reauthFlagSet(false);
      return renderError('ログイン情報の更新に失敗しました',
        'お手数ですが、LINEでこのページを開き直してください。解決しない場合は管理者へご連絡ください。\n[診断] ' + tokenDiag());
    }
    return reauthRedirect(); // リダイレクト（戻ってこない）
  }

  // 管理画面は登録の有無に関わらず、許可されたLINEユーザーのみ（認可はGAS側で検証）
  if (getView() === 'admin') {
    return renderAdmin();
  }

  const result = await callApi('checkUser', {});
  if (result.error === 'invalid_token') {
    return renderError('ログインの確認に失敗しました',
      'LINEでこのページを開き直してください。解決しない場合は管理者へご連絡ください。\n[診断] ' + tokenDiag());
  }
  if (result.ok && result.registered) {
    if (result.pending) return renderPending(result); // 承認待ちは内容を見せない
    routeByView(result);
  } else {
    // 未登録の場合は、どのビューで開かれても先に同意・登録を行う
    renderAgreement();
  }
}

// リッチメニュー等から渡される ?view= に応じて画面を振り分ける（登録済みユーザー向け）
function routeByView(homeData) {
  const view = getView();
  if (view === 'events') return renderEvents();
  if (view === 'docs') return renderDocs();
  return renderHome(homeData);
}

// view パラメータを取得する。LIFF は元のクエリを liff.state に退避することがあるため両方を見る。
function getView() { return getParam('view') || 'mypage'; }
function getParam(name) {
  try {
    const qs = new URLSearchParams(location.search);
    const direct = qs.get(name);
    if (direct) return direct;
    const liffState = qs.get('liff.state');
    if (liffState) return new URLSearchParams(liffState.replace(/^[^?]*\?/, '')).get(name) || '';
  } catch (e) { /* noop */ }
  return '';
}

// ===== ゲスト（児相など・共有パスコード）ログイン =====
async function initGuest() {
  document.body.classList.add('lean');
  let saved = null;
  try { saved = sessionStorage.getItem('kl_guest'); } catch (e) { /* noop */ }
  if (saved) {
    state.idToken = 'guest:' + saved;
    const r = await callApi('adminCheck', {});
    if (r.ok && r.isAdmin) { state.isGuest = true; return renderAdminHome(); }
  }
  renderGuestLogin('');
}

function renderGuestLogin(msg) {
  $app.innerHTML = `
    <section class="screen">
      <h1>${icon('lock')} ゲスト用ログイン</h1>
      <p class="muted">さいたま市里親会 管理ページ（児童相談所むけ）。合言葉を入力してください。</p>
      ${msg ? `<div class="card warn"><p>${escapeHtml(msg)}</p></div>` : ''}
      <label>合言葉（パスコード）</label>
      <input id="g-code" type="password" autocomplete="off">
      <div class="actions"><button class="btn primary" id="g-login">入る</button></div>
    </section>`;
  const submit = async () => {
    const code = document.getElementById('g-code').value.trim();
    if (!code) { alert('合言葉を入力してください。'); return; }
    state.idToken = 'guest:' + code;
    const r = await callApi('adminCheck', {});
    if (r.ok && r.isAdmin) {
      try { sessionStorage.setItem('kl_guest', code); } catch (e) { /* noop */ }
      state.isGuest = true; renderAdminHome();
    } else {
      try { sessionStorage.removeItem('kl_guest'); } catch (e) { /* noop */ }
      renderGuestLogin('合言葉が違うようです。もう一度お試しください。');
    }
  };
  document.getElementById('g-login').onclick = submit;
  document.getElementById('g-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
}

// マイページ（ホーム）へ戻る。最新の登録状態を取り直して表示する。
async function goHome() {
  rememberAdmin(null); // 管理画面から離れるので記憶クリア
  if (window.GUEST_MODE) return renderAdminHome(); // ゲストは会員マイページを持たない
  const result = await callApi('checkUser', {});
  if (result.ok && result.registered) {
    if (result.pending) return renderPending(result);
    renderHome(result);
  } else {
    renderAgreement();
  }
}

// 承認待ち画面（登録済みだが管理者承認前）
function renderPending(data) {
  const m = data.member || {};
  const h = data.household || {};
  $app.innerHTML = `
    <section class="screen">
      <h1>承認をお待ちください</h1>
      <div class="card">
        <p>ご登録ありがとうございます。</p>
        <p>現在、運営（理事）の<strong>承認待ち</strong>です。承認されると、イベントや資料をご利用いただけます。</p>
      </div>
      <div class="card">
        <p><strong>${escapeHtml(m.name || '')}</strong> さん</p>
        <p class="muted">${escapeHtml(h.ku || '')} ${escapeHtml(h.representativeName || '')} の世帯</p>
      </div>
      <p class="muted">しばらくしてから、もう一度開いてご確認ください。</p>
      <button class="btn" id="reload-btn">最新の状態に更新</button>
    </section>
  `;
  document.getElementById('reload-btn').onclick = goHome;
}

// 再ログイン中フラグ（無限リダイレクト防止）。sessionStorage が無い環境でも壊れないようにする。
const REAUTH_KEY = 'kl_reauth';
function reauthFlagGet() { try { return sessionStorage.getItem(REAUTH_KEY) === '1'; } catch (e) { return false; } }
function reauthFlagSet(on) { try { on ? sessionStorage.setItem(REAUTH_KEY, '1') : sessionStorage.removeItem(REAUTH_KEY); } catch (e) { /* noop */ } }

// IDトークン(JWT)の有効期限(ミリ秒)。読めなければ 0。
function decodeJwtExpMs(token) {
  try {
    let b = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b.length % 4; if (pad) b += '===='.slice(pad);
    const obj = JSON.parse(decodeURIComponent(escape(atob(b))));
    return obj && obj.exp ? obj.exp * 1000 : 0;
  } catch (e) { return 0; }
}
// 期限切れ/欠落か。exp が読めない場合はサーバ判定に委ねる（false）。
function tokenLooksExpired(token) {
  if (!token) return true;
  const exp = decodeJwtExpMs(token);
  if (!exp) return false;
  return Date.now() >= exp - 60000; // 期限60秒前で切れ扱い
}
// 再ログインしてIDトークンを取り直す（同じURLへ戻る）。リダイレクトするので以降は実行されない。
// liff.login() はログイン済みだと何もしないことがあるため、一度ログアウトしてから強制的に再ログインする。
function reauthRedirect() {
  reauthFlagSet(true);
  try { if (liff.isLoggedIn && liff.isLoggedIn()) liff.logout(); } catch (e) { /* noop */ }
  liff.login({ redirectUri: location.href });
}

// 診断用：ログイン状態とトークンの様子を1行で返す（原因切り分け用）。
function tokenDiag() {
  let loggedIn = '?';
  try { loggedIn = String(liff.isLoggedIn()); } catch (e) { /* noop */ }
  const t = state.idToken;
  const len = t ? ('len=' + t.length) : 'null';
  let expStr = '-';
  if (t) { const ms = decodeJwtExpMs(t); expStr = ms ? new Date(ms).toLocaleString() : 'exp無'; }
  return `login=${loggedIn} / token=${len} / exp=${expStr} / now=${new Date().toLocaleString()}`;
}

async function callApi(action, payload) {
  try {
    // Content-Type ヘッダーを指定しないことで preflight (OPTIONS) を回避する。
    // GAS Web App は OPTIONS をサポートしないため、CORS preflight が発生するとエラーになる。
    // body を文字列として渡すと、ブラウザは Content-Type を text/plain で送信する。
    const res = await fetch(window.APP_CONFIG.GAS_URL, {
      method: 'POST',
      body: JSON.stringify({ action, idToken: state.idToken, payload }),
    });
    const data = await res.json();
    if (data && data.error === 'invalid_token') {
      if (window.GUEST_MODE) return data; // ゲストは合言葉違い→呼び出し側で処理（LINE再ログインしない）
      // トークンが弾かれた。未試行なら再ログインで取り直す（PC等の期限切れ対策）。
      if (!reauthFlagGet()) { draftFlush(); reauthRedirect(); return await new Promise(() => {}); }
      // 再ログイン後も弾かれる＝設定不一致等。ループせずそのまま返す。
      return data;
    }
    reauthFlagSet(false); // トークンが受理されたので再ログインフラグ解除
    return data;
  } catch (e) {
    console.error('callApi failed', e);
    return { ok: false, error: 'network_error' };
  }
}

// ===== 書きかけの自動保存 =====
// スマホでは、別のアプリを見に行く・電波が切れる・ログインが切れるだけで画面が閉じて入力が消える。
// 管理画面の長い入力（お知らせの文面・資料・行事）を端末の中に1日だけ残し、開き直したときに戻せるようにする。
const DRAFT_PREFIX = 'kl_draft:';
const DRAFT_TTL = 24 * 3600 * 1000;
let draftWatch = null; // { key, el, read }
let draftTimer = null;
function draftSave(key, value) { try { localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify({ at: Date.now(), value })); } catch (e) { /* 保存できない端末では何もしない */ } }
function draftLoad(key) {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_PREFIX + key) || 'null');
    if (!d) return null;
    if (Date.now() - d.at > DRAFT_TTL) { draftClear(key); return null; }
    return d;
  } catch (e) { return null; }
}
function draftClear(key) {
  if (draftWatch && draftWatch.key === key) { draftWatch = null; clearTimeout(draftTimer); }
  try { localStorage.removeItem(DRAFT_PREFIX + key); } catch (e) { /* noop */ }
}
function draftFlush() {
  clearTimeout(draftTimer);
  const w = draftWatch;
  if (w && document.body.contains(w.el)) draftSave(w.key, w.read());
}
// いま表示している画面の入力を見張る。書きかけが残っていれば、上に「続きから書く」を出す。
function watchDraft(key, read, restore) {
  const el = $app.querySelector('.screen');
  if (!el) return;
  const d = draftLoad(key);
  if (d && JSON.stringify(d.value) !== JSON.stringify(read())) {
    const box = document.createElement('div');
    box.className = 'card draft-card';
    const t = new Date(d.at);
    box.innerHTML = `<p><strong>✍️ 書きかけが残っています</strong>（${t.getMonth() + 1}月${t.getDate()}日 ${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}）</p>
      <div class="actions"><button class="btn" type="button" id="draft-drop">消す</button><button class="btn primary" type="button" id="draft-use">続きから書く</button></div>`;
    const h1 = el.querySelector('h1');
    if (h1) h1.after(box); else el.prepend(box);
    document.getElementById('draft-use').onclick = () => { box.remove(); restore(d.value); };
    document.getElementById('draft-drop').onclick = () => { draftClear(key); box.remove(); draftWatch = { key, el, read }; };
  }
  draftWatch = { key, el, read };
}
if ($app && $app.addEventListener) {
  const onEdit = () => { clearTimeout(draftTimer); draftTimer = setTimeout(draftFlush, 400); };
  $app.addEventListener('input', onEdit, true);
  $app.addEventListener('change', onEdit, true);
}
function setFieldValues(vals) {
  Object.keys(vals || {}).forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!vals[id]; else el.value = vals[id];
    el.dispatchEvent(new Event('input'));
  });
}
function readFieldValues(ids) {
  const o = {};
  ids.forEach(id => { const el = document.getElementById(id); if (el) o[id] = el.type === 'checkbox' ? el.checked : el.value; });
  return o;
}

// ===== スマホの写真を、資料に使える形に整える =====
// 縦横の向き（写真に付いた向きの情報）をそろえ、大きすぎる写真は小さくし、iPhone の HEIC も JPEG にする。PDFはそのまま。
const PHOTO_MAX_PX = 2400;
function isImageFile(f) { return /^image\//.test(f.type || '') || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name || ''); }
async function normalizePhoto(f) {
  const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  if (isPdf) return f;
  if (!isImageFile(f)) throw new Error(`「${f.name}」は使えない形式です。PDFか写真を選んでください（WordやExcelは、元のアプリで「PDFとして保存」してから選びます）`);
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(`写真「${f.name}」を開けませんでした。写真をスクリーンショットで撮り直して、そちらを選んでください`));
      i.src = url;
    });
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    const k = Math.min(1, PHOTO_MAX_PX / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const bytes = await canvasToBytes(c, 'image/jpeg', 0.88);
    return new File([bytes], String(f.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } finally { URL.revokeObjectURL(url); }
}
// 選んだファイルを1つにする（写真は整え、2つ以上ならPDFにまとめる）
async function prepareFile(files) {
  const list = [];
  for (const f of files) list.push(await normalizePhoto(f));
  return list.length > 1 ? mergeFilesToPdf(list) : list[0];
}

// ファイルを送る（資料の追加・差し替え・読み取りで共用）。ログイン切れなら、書きかけを残してログインし直す。
async function postFile(path, params, body, type) {
  try {
    const res = await fetch(window.APP_CONFIG.GAS_URL.replace(/\/$/, '') + path + '?' + new URLSearchParams(params).toString(), {
      method: 'POST', headers: { 'Content-Type': type || 'application/octet-stream', 'X-Id-Token': state.idToken }, body,
    });
    const data = await res.json();
    if (data && data.error === 'invalid_token' && !window.GUEST_MODE && !reauthFlagGet()) {
      draftFlush();
      alert('ログインの期限が切れました。OKを押すと、ログインし直します。\n入れた文字は残してあります。ファイルだけ、もう一度選んでください。');
      reauthRedirect();
      return await new Promise(() => {});
    }
    return data;
  } catch (e) {
    return { ok: false, error: 'network_error' };
  }
}
function errText(code) { return AI_ERRORS[code] || code || 'unknown'; }

// ===== 画面: ホーム =====
function renderHome(data) {
  const m = data.member || {};
  const h = data.household || {};
  $app.innerHTML = `
    <section class="screen">
      <h1>さいたま市里親会 マイページ</h1>
      <p>${escapeHtml(m.name || '')} さん、こんにちは。</p>
      <div class="card">
        <p><strong>世帯ID:</strong> ${escapeHtml(h.householdId || '')}</p>
        <p><strong>世帯代表者:</strong> ${escapeHtml(h.representativeName || '')}</p>
        <p><strong>区:</strong> ${escapeHtml(h.ku || '')}</p>
        <p><strong>あなたのお立場:</strong> ${escapeHtml(m.role || '')}</p>
      </div>

      <button class="card-btn cat-event" id="nav-events">
        <span class="cat-ic">${icon('calendar', 'ic-lg')}</span>
        <span class="cat-tx"><strong>行事・申込</strong><span>行事の案内・出欠の回答・参加履歴</span></span>
      </button>
      <button class="card-btn cat-docs" id="nav-docs">
        <span class="cat-ic">${icon('book', 'ic-lg')}</span>
        <span class="cat-tx"><strong>お役立ち資料</strong><span>しおり・会報・総会資料・Q&amp;A</span></span>
      </button>

      ${data.isAdmin ? `
      <button class="card-btn cat-admin" id="nav-admin">
        <span class="cat-ic">${icon('admin', 'ic-lg')}</span>
        <span class="cat-tx"><strong>管理メニュー</strong><span>運営・理事用（会員名簿・行事・会費・資料）</span></span>
      </button>` : ''}

      <p class="muted">ご家族も、それぞれのLINEから「家族として参加」でご登録いただけます。</p>
    </section>
  `;
  document.body.classList.remove('lean'); // 会員向けは温かい背景のまま
  document.getElementById('nav-events').onclick = renderEvents;
  document.getElementById('nav-docs').onclick = renderDocs;
  if (data.isAdmin) {
    document.getElementById('nav-admin').onclick = renderAdmin;
  }
}

// ===== 画面: イベント一覧 =====
// 多段階料金（区分ごとの料金表）を持つ行事か
function isMultiTier(ev) { return !!(ev && ev.feeSchedule && Array.isArray(ev.feeSchedule.tiers)); }

function feeText(e) {
  if (isMultiTier(e)) return '参加費：区分・人数によって異なります';
  if (e.adultFee === 0 && e.childFee === 0) return '参加費：無料';
  return `参加費：大人 ${e.adultFee.toLocaleString()}円 / 子ども ${e.childFee.toLocaleString()}円`;
}

// ===== ハイブリッド開催（会場＋オンライン） =====
const MODE_LABELS = { venue: '会場', online: 'オンライン' };
function modeLabel(m) { return MODE_LABELS[m] || ''; }
// 申込フォームの「参加方法」欄（ハイブリッド行事のみ）。未回答は会場を既定にする。
function modeFormBody(ev, cur) {
  if (!ev || !ev.hybrid) return '';
  const m = (cur && cur.mode) === 'online' ? 'online' : 'venue';
  return `
      <label>参加方法 <span class="req">*</span></label>
      <div class="radios">
        <label class="radio"><input type="radio" name="att-mode" value="venue" ${m === 'venue' ? 'checked' : ''}> 会場で参加</label>
        <label class="radio"><input type="radio" name="att-mode" value="online" ${m === 'online' ? 'checked' : ''}> オンライン（Zoom）で視聴</label>
      </div>
      <p class="hint">オンラインを選ぶと、このアプリの「行事・申込」に視聴用のボタンが出ます（リンクは開催が近づいたら用意します）。</p>`;
}
function readMode(ev) {
  if (!ev || !ev.hybrid) return undefined;
  const el = document.querySelector('input[name="att-mode"]:checked');
  return el && el.value === 'online' ? 'online' : 'venue';
}
// 会員の行事カードに出す「オンラインで視聴する」導線（オンラインで申し込んだ世帯だけ）
function onlineJoinBlock(e) {
  if (!e || !e.hybrid || !e.myResponse || e.myResponse.mode !== 'online') return '';
  return e.hasOnlineLink
    ? `<button class="btn primary online-join" data-id="${escapeAttr(e.eventId)}">${icon('send')} オンライン（Zoom）で視聴する</button>`
    : '<p class="muted">オンライン視聴のリンクは準備中です。開催が近づいたら、ここに視聴ボタンが出ます。</p>';
}
async function openOnlineLink(eventId) {
  const res = await callApi('eventOnlineLink', { eventId });
  if (!res.ok || !res.url) {
    const msg = { online_link_not_ready: '視聴リンクはまだ準備中です。', not_online_registered: 'オンラインでのお申し込みが見つかりません。', event_finished: 'この行事は終了しました。' }[res.error];
    alert(msg || ('視聴リンクを開けませんでした：' + (res.error || 'unknown')));
    return;
  }
  if (res.info) alert('視聴のご案内\n\n' + res.info + '\n\n「OK」を押すとZoomが開きます。');
  openUrl(res.url, true);
}

// 多段階料金1区分の単価（FHB×集合場所の2軸。無い組み合わせは基本料金にフォールバック）
function tierPrice(t, isFHB, isLocal) {
  if (isLocal && isFHB && t.feeBL != null) return t.feeBL;
  if (isLocal && t.feeL != null) return t.feeL;
  if (isFHB && t.feeB != null) return t.feeB;
  return t.fee;
}

// 出欠フォームの人数入力欄（多段階 or 2区分）の本文HTMLを返す
function feeFormBody(ev, cur) {
  cur = cur || {};
  if (isMultiTier(ev)) {
    const fs = ev.feeSchedule;
    const counts = (cur.breakdown && cur.breakdown.counts) || {};
    const isFHB = cur.breakdown ? !!cur.breakdown.isFHB : false;
    const isLocal = cur.breakdown ? !!cur.breakdown.isLocal : false;
    const fhbBlock = fs.fhb ? `
      <label class="check"><input type="checkbox" id="fhb" ${isFHB ? 'checked' : ''}> ${escapeHtml(fs.fhbLabel || 'ファミリーホーム')}（料金が変わります）</label>` : '';
    const localBlock = fs.local ? `
      <label class="check"><input type="checkbox" id="local" ${isLocal ? 'checked' : ''}> ${escapeHtml(fs.localLabel || '現地集合')}（料金が変わります）</label>` : '';
    const tierInputs = fs.tiers.map(t => `
      <label>${escapeHtml(t.label)} <span class="muted tier-price" data-key="${escapeAttr(t.key)}"></span> の人数</label>
      <input class="tier-input" data-key="${escapeAttr(t.key)}" type="number" inputmode="numeric" min="0" value="${counts[t.key] != null ? counts[t.key] : 0}">`).join('');
    return `
      ${fhbBlock}
      ${localBlock}
      ${tierInputs}
      <p class="hint">参加されない区分は 0 のままにしてください。</p>
      <div class="card"><p><strong>参加費合計：<span id="fee-total">0</span>円</strong></p></div>`;
  }
  return `
    <label>参加する大人の人数 <span class="req">*</span></label>
    <input id="adult" type="number" inputmode="numeric" min="0" value="${cur.adultCount != null ? cur.adultCount : 1}">
    <label>参加する子どもの人数 <span class="req">*</span></label>
    <input id="child" type="number" inputmode="numeric" min="0" value="${cur.childCount != null ? cur.childCount : 0}">`;
}

// 多段階の現在値（合計・区分人数・FHB・集合場所）を画面から読む
function computeMultiTier(ev) {
  const fs = ev.feeSchedule;
  const isFHB = document.getElementById('fhb') ? document.getElementById('fhb').checked : false;
  const isLocal = document.getElementById('local') ? document.getElementById('local').checked : false;
  let total = 0; const counts = {};
  document.querySelectorAll('.tier-input').forEach(inp => {
    const key = inp.dataset.key;
    const n = parseInt(inp.value, 10) || 0;
    counts[key] = n;
    const t = fs.tiers.find(x => x.key === key);
    const price = t ? tierPrice(t, isFHB && !!fs.fhb, isLocal && !!fs.local) : 0;
    total += n * (Number(price) || 0);
  });
  return { total, counts, isFHB, isLocal };
}

// 合計の即時表示を配線する
function wireFeeInputs(ev) {
  if (!isMultiTier(ev)) return;
  const update = () => {
    const r = computeMultiTier(ev);
    const el = document.getElementById('fee-total');
    if (el) el.textContent = r.total.toLocaleString();
    const fs = ev.feeSchedule;
    document.querySelectorAll('.tier-price').forEach(sp => {
      const t = fs.tiers.find(x => x.key === sp.dataset.key);
      if (!t) return;
      const price = Number(tierPrice(t, r.isFHB && !!fs.fhb, r.isLocal && !!fs.local)) || 0;
      sp.textContent = price > 0 ? `（1人 ${price.toLocaleString()}円）` : '（無料）';
    });
  };
  document.querySelectorAll('.tier-input').forEach(i => { i.oninput = update; });
  const fhb = document.getElementById('fhb');
  if (fhb) fhb.onchange = update;
  const local = document.getElementById('local');
  if (local) local.onchange = update;
  update();
}

// 出欠フォームの入力を送信用 payload に変換（不正なら null＋alert）
function readAttendancePayload(ev) {
  const notes = (document.getElementById('notes').value || '').trim();
  if (isMultiTier(ev)) {
    const { counts, isFHB, isLocal } = computeMultiTier(ev);
    const sum = Object.keys(counts).reduce((a, k) => a + (counts[k] || 0), 0);
    if (sum <= 0) { alert('参加する人数を入力してください（欠席の場合はこの行事は申込不要です）。'); return null; }
    return { eventId: ev.eventId, breakdown: { isFHB, isLocal, counts }, notes, mode: readMode(ev) };
  }
  const adultCount = parseInt(document.getElementById('adult').value, 10);
  const childCount = parseInt(document.getElementById('child').value, 10);
  if (isNaN(adultCount) || isNaN(childCount) || adultCount < 0 || childCount < 0) {
    alert('参加人数を正しく入力してください。'); return null;
  }
  return { eventId: ev.eventId, adultCount, childCount, notes, mode: readMode(ev) };
}

async function renderEvents() {
  $app.innerHTML = `<section class="screen"><h1>イベント</h1><p>読み込み中...</p></section>`;
  const res = await callApi('listEvents', {});
  if (!res.ok) return renderActionError('イベント', res.error);
  state.events = res.events || [];

  const open = state.events.filter(e => e.status === '募集中');
  const waiting = state.events.filter(e => e.status === '開催待');   // 締切済み・開催はこれから
  const past = state.events.filter(e => e.status !== '募集中' && e.status !== '開催待');

  // ひもづいた資料（案内・しおり等）をタップで開ける導線に
  const eventDocs = (e) => (e.materials && e.materials.length)
    ? `<div class="docrow">${e.materials.map(d => `<button class="chip evt-doc" data-mid="${escapeAttr(d.id)}">${icon('book')} ${escapeHtml(d.title)}</button>`).join('')}</div>`
    : '';

  const openCard = (e) => `
    <div class="card">
      <p><strong>${escapeHtml(e.name)}</strong>${e.signup === 'external' ? ' ' + statusBadge('hold', '外部申込み') : ''}${e.hybrid ? ' ' + statusBadge('ok', '会場・オンライン') : ''}</p>
      <p class="muted">${escapeHtml(e.date)}${e.place ? ' ／ ' + escapeHtml(e.place) : ''}</p>
      <p class="muted">${feeText(e)}${e.deadline ? ' ／ 申込締切 ' + escapeHtml(e.deadline) : ''}</p>
      ${eventDocs(e)}
      ${e.signup === 'external'
        ? externalSignupNote(e)
        : `${e.myResponse ? `<p>${statusBadge('ok', '回答済み')} ${e.hybrid && e.myResponse.mode ? modeLabel(e.myResponse.mode) + '・' : ''}大人 ${e.myResponse.adultCount}名・子ども ${e.myResponse.childCount}名${e.myResponse.total > 0 ? '（参加費 ' + e.myResponse.total.toLocaleString() + '円）' : ''}</p>` : ''}
      ${onlineJoinBlock(e)}
      <button class="btn primary act" data-id="${escapeAttr(e.eventId)}">${e.myResponse ? '回答を変更する' : '出欠を回答する'}</button>`}
    </div>`;

  // 締切後～開催まで。申込ボタンは出さず、自分の回答と資料だけ見られるようにする。
  const waitingCard = (e) => `
    <div class="card">
      <p><strong>${escapeHtml(e.name)}</strong> ${statusBadge('hold', '申込締切')}</p>
      <p class="muted">${escapeHtml(e.date)}${e.place ? ' ／ ' + escapeHtml(e.place) : ''}</p>
      ${eventDocs(e)}
      ${e.myResponse
        ? `<p>${statusBadge('ok', '回答済み')} ${e.hybrid && e.myResponse.mode ? modeLabel(e.myResponse.mode) + '・' : ''}大人 ${e.myResponse.adultCount}名・子ども ${e.myResponse.childCount}名${e.myResponse.total > 0 ? '（参加費 ' + e.myResponse.total.toLocaleString() + '円）' : ''}</p>${onlineJoinBlock(e)}`
        : '<p class="muted">お申し込みの受付は終了しました。</p>'}
    </div>`;

  const pastCard = (e) => `
    <div class="card">
      <p><strong>${escapeHtml(e.name)}</strong> ${statusBadge(eventStatusKind(e.status), e.status)}</p>
      <p class="muted">${escapeHtml(e.date)}${e.place ? ' ／ ' + escapeHtml(e.place) : ''}</p>
      ${eventDocs(e)}
      ${e.myResponse ? `<p>参加：大人 ${e.myResponse.adultCount}名・子ども ${e.myResponse.childCount}名</p>` : ''}
    </div>`;

  document.body.classList.remove('lean');
  $app.innerHTML = `
    <section class="screen">
      ${topBar('行事・申込', 'マイページ')}
      <h1>行事・申込</h1>
      <h2 class="sub">受付中の行事</h2>
      ${open.length ? open.map(openCard).join('') : '<p class="muted">現在、受付中の行事はありません。</p>'}
      ${waiting.length ? `<h2 class="sub">開催予定（申込は締切）</h2>${waiting.map(waitingCard).join('')}` : ''}
      ${past.length ? `<h2 class="sub">過去の行事</h2>${past.map(pastCard).join('')}` : ''}
      <button class="btn back" id="home-btn" style="margin-top:24px;">‹ マイページ</button>
    </section>
  `;
  document.getElementById('topback').onclick = goHome;
  document.getElementById('home-btn').onclick = goHome;
  document.querySelectorAll('button.act').forEach(b => {
    b.onclick = () => {
      const ev = (state.events || []).find(e => e.eventId === b.dataset.id);
      if (ev) renderAttendanceForm(ev);
    };
  });
  document.querySelectorAll('button.evt-doc').forEach(b => {
    b.onclick = async () => {
      const res = await callApi('materialUrl', { id: b.dataset.mid });
      if (res.ok && res.url) { openUrl(res.url, true); }
      else { alert('資料を開けませんでした：' + (res.error || 'unknown')); }
    };
  });
  document.querySelectorAll('button.online-join').forEach(b => { b.onclick = () => openOnlineLink(b.dataset.id); });
}

// ===== 画面: 出欠回答フォーム =====
function renderAttendanceForm(ev) {
  const r = ev.myResponse || {};
  $app.innerHTML = `
    <section class="screen">
      <h1>出欠の回答</h1>
      <div class="card">
        <p><strong>${escapeHtml(ev.name)}</strong></p>
        <p class="muted">${escapeHtml(ev.date)}${ev.place ? ' ／ ' + escapeHtml(ev.place) : ''}</p>
        <p class="muted">${feeText(ev)}</p>
      </div>

      ${modeFormBody(ev, r)}
      ${feeFormBody(ev, r)}

      <label>特記事項（アレルギー等・任意）</label>
      <input id="notes" type="text" value="${escapeAttr(r.notes)}">

      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">この内容で回答</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderEvents;
  wireFeeInputs(ev);
  document.getElementById('submit-btn').onclick = async () => {
    const payload = readAttendancePayload(ev);
    if (!payload) return;
    const res = await callApi('submitAttendance', payload);
    if (res.ok) {
      renderAttendanceDone(ev, res);
    } else {
      alert('回答の送信に失敗しました：' + (res.error || 'unknown'));
    }
  };
}

function renderAttendanceDone(ev, res) {
  $app.innerHTML = `
    <section class="screen">
      <h1>回答を受け付けました</h1>
      <div class="card">
        <p><strong>${escapeHtml(ev.name)}</strong></p>
        <p>${res.updated ? '回答を更新しました。' : '回答を登録しました。'}</p>
        ${res.total != null ? `<p>参加費合計：${Number(res.total).toLocaleString()}円</p>` : ''}
        ${ev.hybrid && res.mode === 'online' ? '<p>オンラインでの参加として受け付けました。視聴用のボタンは「行事・申込」に出ます（リンクは開催が近づいたら用意します）。</p>' : ''}
      </div>
      <button class="btn primary" id="back-btn">イベント一覧へ</button>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderEvents;
}

// ===== 画面: お役立ち資料 =====
async function renderDocs() {
  $app.innerHTML = `<section class="screen"><h1>お役立ち資料</h1><p>読み込み中...</p></section>`;
  const res = await callApi('listMaterials', {});
  if (!res.ok) return renderActionError('お役立ち資料', res.error);
  const mats = res.materials || [];

  let body;
  if (!mats.length) {
    body = '<p class="muted">現在、公開されている資料はありません。</p>';
  } else {
    // 新しい資料が上：カテゴリで分けず、公開日の新しい順に1列で並べる（同じ日は後から登録した資料が上）。
    // カテゴリはカードの色・アイコンと、日付の横の小さな表記で示す。
    const sorted = mats.slice().sort((x, y) =>
      String(y.publishedAt || '').localeCompare(String(x.publishedAt || '')) || String(y.id || '').localeCompare(String(x.id || '')));
    body = sorted.map(m => {
      const cat = m.category || 'その他';
      const c = CATEGORY_COLORS[cat] || CATEGORY_COLORS['その他'];
      return `
        <button class="card-btn cat-docs doc-link" data-id="${escapeAttr(m.id)}" style="background:${c[0]};border-left-color:${c[1]}">
          <span class="cat-ic" style="color:${c[1]}">${icon(categoryIcon(cat), 'ic-lg')}</span>
          <span class="cat-tx"><strong style="color:${c[1]}">${escapeHtml(m.title)}</strong><span>${escapeHtml(m.publishedAt || '')}<span class="doc-cat">${escapeHtml(cat)}</span>${isNewMaterial(m) ? newBadge() : ''}</span></span>
        </button>`;
    }).join('');
  }

  document.body.classList.remove('lean');
  $app.innerHTML = `
    <section class="screen">
      ${topBar('お役立ち資料', 'マイページ')}
      <h1>お役立ち資料</h1>
      ${mats.length ? `<div class="toolbar"><input class="search-input" id="doc-q" type="search" style="flex:1" placeholder="資料を検索（タイトル・中身）…"></div><div id="doc-hint"></div>` : ''}
      <div id="doc-list">${body}</div>
      <button class="btn back" id="home-btn" style="margin-top:24px;">‹ マイページ</button>
    </section>
  `;
  document.getElementById('topback').onclick = goHome;
  document.getElementById('home-btn').onclick = goHome;
  wireDocSearch(mats);
  document.querySelectorAll('button.doc-link').forEach(b => {
    b.onclick = async () => {
      // 変更を反映した資料は、まず変更後の内容（文字の版）を見せる
      const mm = mats.find(x => x.id === b.dataset.id);
      if (mm && mm.revised) { renderDocText(mm, renderDocs); return; }
      // 承認会員にだけ、開けるURL（R2は署名付き）を発行してから開く
      const res = await callApi('materialUrl', { id: b.dataset.id });
      if (res.ok && res.url) { openUrl(res.url, true); }
      else { alert('資料を開けませんでした：' + (res.error || 'unknown')); }
    };
  });
}

// 会員の資料検索：タイトル・カテゴリはその場で、中身（AIの文字起こし）はサーバーで探す
function wireDocSearch(mats) {
  const q = document.getElementById('doc-q');
  if (!q) return;
  const hint = document.getElementById('doc-hint');
  let timer = null, seq = 0;
  const apply = (hits) => {
    const s = q.value.trim().toLowerCase();
    const snip = {};
    (hits || []).forEach(h => { snip[h.id] = h.snippet || ''; });
    let shown = 0;
    document.querySelectorAll('#doc-list button.doc-link').forEach(b => {
      const m = mats.find(x => x.id === b.dataset.id) || {};
      const inTitle = !s || (String(m.title || '') + ' ' + String(m.category || '')).toLowerCase().includes(s);
      const inBody = Object.prototype.hasOwnProperty.call(snip, m.id);
      const show = inTitle || inBody;
      b.style.display = show ? '' : 'none';
      if (show) shown++;
      let sn = b.querySelector('.doc-snip');
      if (inBody && s && snip[m.id]) {
        if (!sn) { sn = document.createElement('span'); sn.className = 'doc-snip muted'; sn.style.cssText = 'display:block;font-size:0.85rem;margin-top:2px;'; b.querySelector('.cat-tx').appendChild(sn); }
        sn.textContent = '本文：' + snip[m.id];
      } else if (sn) sn.remove();
    });
    hint.innerHTML = !s ? '' : (shown ? (Object.keys(snip).length ? '<p class="hint">「本文：」は、資料をAIで文字に起こした中から見つけた箇所です。正確な内容は資料を開いてご確認ください。</p>' : '') : '<p class="muted">見つかりませんでした。言葉を変えてお試しください。</p>');
  };
  q.oninput = () => {
    apply(null);
    clearTimeout(timer);
    const s = q.value.trim();
    if (s.length < 2) return;
    const my = ++seq;
    timer = setTimeout(async () => {
      const r = await callApi('searchMaterials', { q: s });
      if (my === seq && r && r.ok) apply(r.hits);
    }, 400);
  };
}

// ===== 画面: 管理者の使い方（手引き）。ページは manual.html。自分のLINEに送って、印刷・PDF保存もできる =====
function renderAdminManual() {
  document.body.classList.add('lean');
  $app.innerHTML = `
    <section class="screen">
      ${topBar('管理者の使い方', '管理メニュー')}
      <h1>管理者の使い方</h1>
      <p>スマホだけで使う方は、絵つきの「スマホ版」から読んでください。くわしい手順は「全部入り」にあります。</p>
      <button class="btn primary" id="man-sumaho">📱 スマホ版（絵つき・短い）をひらく</button>
      <button class="btn" id="man-open" style="margin-top:8px;">📘 全部入りをひらく</button>
      ${state.isGuest ? '' : `
      <div class="card" style="margin-top:16px;">
        <p><strong>自分のLINEに送る</strong></p>
        <p class="muted">手引きのリンクを、あなたのLINE（公式LINEとのトーク）に送ります。パソコンのLINEで開けば、印刷やPDFでの保存ができます（手引きの上の「🖨 印刷する／PDFで保存する」を押します）。</p>
        <button class="btn" id="man-send">📩 自分のLINEに送る</button>
        <div id="man-msg"></div>
      </div>`}
      <button class="btn back" id="back-btn" style="margin-top:24px;">‹ 管理メニュー</button>
    </section>`;
  document.getElementById('topback').onclick = renderAdminHome;
  document.getElementById('back-btn').onclick = renderAdminHome;
  document.getElementById('man-open').onclick = () => openUrl(new URL(window.GUEST_MODE ? '../manual.html' : 'manual.html', location.href).href, false);
  document.getElementById('man-sumaho').onclick = () => openUrl(new URL(window.GUEST_MODE ? '../sumaho.html' : 'sumaho.html', location.href).href, false);
  const sb = document.getElementById('man-send');
  if (sb) sb.onclick = async () => {
    sb.disabled = true;
    const r = await callApi('adminSendManualToMe', {});
    sb.disabled = false;
    document.getElementById('man-msg').innerHTML = r.ok
      ? '<p>✅ 送りました。公式LINEのトークをご確認ください。</p>'
      : `<p class="warn">送れませんでした（${escapeHtml(r.error || 'unknown')}）。少し待ってから、もう一度お試しください。</p>`;
  };
}

// ===== 画面: 一覧系の読み込みエラー =====
function renderActionError(title, err) {
  $app.innerHTML = `
    <section class="screen">
      <h1>${escapeHtml(title)}</h1>
      <div class="card warn">
        <p>読み込みに失敗しました。</p>
        <p class="muted">${escapeHtml(err || '')}</p>
      </div>
      <button class="btn back" id="home-btn">‹ マイページ</button>
    </section>
  `;
  document.getElementById('home-btn').onclick = goHome;
}

// ===== 画面: 利用規約 =====
function renderAgreement() {
  $app.innerHTML = `
    <section class="screen">
      <h1>ようこそ</h1>
      <p>さいたま市里親会 公式LINE をご利用いただきありがとうございます。</p>
      <p>ご登録にあたり、利用規約およびプライバシーポリシーをご確認・同意ください。</p>
      <ul class="links">
        <li><a href="#" id="open-terms">利用規約を見る</a></li>
        <li><a href="#" id="open-privacy">プライバシーポリシーを見る</a></li>
      </ul>
      <label class="check"><input type="checkbox" id="agree-terms"> 利用規約に同意します</label>
      <label class="check"><input type="checkbox" id="agree-privacy"> プライバシーポリシーに同意します</label>
      <button class="btn primary" id="next-btn" disabled>次へ</button>
    </section>
  `;
  const t = document.getElementById('agree-terms');
  const p = document.getElementById('agree-privacy');
  const btn = document.getElementById('next-btn');
  const sync = () => {
    state.agreedTerms = t.checked;
    state.agreedPrivacy = p.checked;
    btn.disabled = !(t.checked && p.checked);
  };
  t.onchange = sync;
  p.onchange = sync;
  btn.onclick = renderChoose;
  document.getElementById('open-terms').onclick = (e) => { e.preventDefault(); openDoc('terms.html'); };
  document.getElementById('open-privacy').onclick = (e) => { e.preventDefault(); openDoc('privacy.html'); };
}

// URLを開く。LIFF内ブラウザ(external:false)か、外部ブラウザ(external:true)。
function openUrl(url, external) {
  if (window.liff && typeof liff.openWindow === 'function' && liff.isInClient()) {
    liff.openWindow({ url: url, external: !!external });
  } else {
    window.open(url, '_blank');
  }
}

// 規約・プライバシーポリシーを開く（同一サイト内の相対パス。登録途中の状態を失わない）
function openDoc(path) {
  openUrl(new URL(path, location.href).href, false);
}

// ===== 画面: 登録方法選択 =====
function renderChoose() {
  $app.innerHTML = `
    <section class="screen">
      <h1>ご登録の方法</h1>
      <button class="card-btn" id="choose-new">
        <strong>新しい世帯として登録</strong>
        <span>ご家族で初めて登録される方</span>
      </button>
      <button class="card-btn" id="choose-join">
        <strong>家族として参加</strong>
        <span>ご家族が既に登録済みの方</span>
      </button>
    </section>
  `;
  document.getElementById('choose-new').onclick = renderNewHouseholdForm;
  document.getElementById('choose-join').onclick = renderSearchHouseholdForm;
}

// ===== 画面: 新規世帯登録フォーム =====
function renderNewHouseholdForm() {
  const cur = state.newHousehold || {};
  $app.innerHTML = `
    <section class="screen">
      <h1>世帯情報の登録</h1>
      <label>世帯代表者のお名前 <span class="req">*</span></label>
      <div class="row">
        <input id="lastName" placeholder="姓" value="${escapeAttr(cur.lastName)}">
        <input id="firstName" placeholder="名" value="${escapeAttr(cur.firstName)}">
      </div>
      <p class="hint">姓と名を分けて入力してください。</p>

      <label>お住まいの区 <span class="req">*</span></label>
      <select id="ku">
        <option value="">選択してください</option>
        ${KU_OPTIONS.map(k => `<option value="${k}" ${cur.ku === k ? 'selected' : ''}>${k}</option>`).join('')}
      </select>

      <label>ご連絡先電話番号 <span class="req">*</span></label>
      <input id="phone" type="tel" placeholder="048-xxx-xxxx" value="${escapeAttr(cur.phone)}">

      <label>里親種別 <span class="req">*</span></label>
      <div class="radios">
        ${FOSTER_TYPES.map(f => `
          <label class="radio"><input type="radio" name="fosterType" value="${f}" ${cur.fosterType === f ? 'checked' : ''}> ${f}</label>
        `).join('')}
      </div>

      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="next-btn">次へ</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderChoose;
  document.getElementById('next-btn').onclick = () => {
    const lastName = document.getElementById('lastName').value.trim();
    const firstName = document.getElementById('firstName').value.trim();
    const ku = document.getElementById('ku').value;
    const phone = document.getElementById('phone').value.trim();
    const fosterTypeEl = document.querySelector('input[name="fosterType"]:checked');
    const fosterType = fosterTypeEl ? fosterTypeEl.value : '';
    if (!lastName || !firstName || !ku || !phone || !fosterType) {
      alert('すべての必須項目を入力してください。');
      return;
    }
    state.newHousehold = { lastName, firstName, ku, phone, fosterType };
    renderNewMemberForm();
  };
}

// ===== 画面: 新規世帯の本人情報(立場は世帯代表者で固定) =====
function renderNewMemberForm() {
  const h = state.newHousehold;
  $app.innerHTML = `
    <section class="screen">
      <h1>ご本人の情報</h1>
      <p>世帯情報を登録する方は <strong>世帯代表者</strong> として登録されます。</p>
      <div class="card">
        <p><strong>お名前:</strong> ${escapeHtml(h.lastName)} ${escapeHtml(h.firstName)}</p>
        <p><strong>区:</strong> ${escapeHtml(h.ku)}</p>
        <p><strong>里親種別:</strong> ${escapeHtml(h.fosterType)}</p>
      </div>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">この内容で登録</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderNewHouseholdForm;
  document.getElementById('submit-btn').onclick = submitNewHousehold;
}

async function submitNewHousehold() {
  const h = state.newHousehold;
  const fullName = `${h.lastName} ${h.firstName}`;
  const result = await callApi('registerHousehold', {
    household: {
      representativeName: fullName,
      ku: h.ku,
      phone: h.phone,
      fosterType: h.fosterType,
    },
    member: {
      name: fullName,
      displayName: state.profile.displayName,
      consent: { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION },
    },
  });
  if (result.ok) {
    renderDone({
      householdId: result.householdId, name: fullName, role: '世帯代表者',
      repName: fullName, ku: h.ku, phone: h.phone, fosterType: h.fosterType,
      notified: !!result.notified,
    });
  } else if (result.error === 'duplicate_household') {
    renderDuplicateConfirm(result.existing);
  } else {
    alert('登録に失敗しました: ' + (result.error || 'unknown'));
  }
}

// ===== 画面: 重複検出時の確認 =====
function renderDuplicateConfirm(existing) {
  $app.innerHTML = `
    <section class="screen">
      <h1>同じ世帯が既に登録されています</h1>
      <div class="card warn">
        <p><strong>${escapeHtml(existing.ku)} ${escapeHtml(existing.representativeName)}</strong> さん</p>
        <p>世帯ID: ${escapeHtml(existing.householdId)}</p>
        <p>登録日: ${escapeHtml(existing.registeredDate)}</p>
      </div>
      <p>ご家族と同じ世帯ですか?</p>
      <div class="actions">
        <button class="btn" id="back-btn">いいえ(やり直す)</button>
        <button class="btn primary" id="join-btn">はい、家族として参加</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderNewHouseholdForm;
  document.getElementById('join-btn').onclick = () => {
    state.joinHousehold = existing;
    renderJoinMemberForm();
  };
}

// ===== 画面: 家族参加(世帯検索) =====
function renderSearchHouseholdForm() {
  $app.innerHTML = `
    <section class="screen">
      <h1>ご家族の世帯を検索</h1>
      <label>お住まいの区 <span class="req">*</span></label>
      <select id="ku">
        <option value="">選択してください</option>
        ${KU_OPTIONS.map(k => `<option value="${k}">${k}</option>`).join('')}
      </select>

      <label>世帯代表者のお名前 <span class="req">*</span></label>
      <p class="hint">既にご登録済みのご家族のお名前を入力してください。</p>
      <div class="row">
        <input id="lastName" placeholder="姓">
        <input id="firstName" placeholder="名">
      </div>

      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="search-btn">検索</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderChoose;
  document.getElementById('search-btn').onclick = async () => {
    const ku = document.getElementById('ku').value;
    const lastName = document.getElementById('lastName').value.trim();
    const firstName = document.getElementById('firstName').value.trim();
    if (!ku || !lastName || !firstName) {
      alert('すべての項目を入力してください。');
      return;
    }
    const fullName = `${lastName} ${firstName}`;
    const result = await callApi('searchHousehold', { ku, representativeName: fullName });
    if (result.ok && result.found) {
      state.joinHousehold = result.household;
      renderJoinConfirm();
    } else {
      renderNotFound();
    }
  };
}

function renderNotFound() {
  $app.innerHTML = `
    <section class="screen">
      <h1>該当する世帯が見つかりませんでした</h1>
      <p>入力内容に間違いがないかご確認ください。</p>
      <p>もしくは、ご家族でまだどなたも登録されていない場合は「新規世帯として登録」からお進みください。</p>
      <div class="actions">
        <button class="btn" id="retry-btn">入力し直す</button>
        <button class="btn primary" id="new-btn">新規世帯登録へ</button>
      </div>
    </section>
  `;
  document.getElementById('retry-btn').onclick = renderSearchHouseholdForm;
  document.getElementById('new-btn').onclick = renderNewHouseholdForm;
}

function renderJoinConfirm() {
  const h = state.joinHousehold;
  $app.innerHTML = `
    <section class="screen">
      <h1>該当する世帯が見つかりました</h1>
      <div class="card">
        <p><strong>${escapeHtml(h.ku)} ${escapeHtml(h.representativeName)}</strong> さんの世帯</p>
        <p>登録日: ${escapeHtml(h.registeredDate)}</p>
      </div>
      <p>この世帯のご家族として登録します。</p>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="next-btn">次へ</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderSearchHouseholdForm;
  document.getElementById('next-btn').onclick = renderJoinMemberForm;
}

// ===== 画面: 家族参加 本人情報 =====
function renderJoinMemberForm() {
  const h = state.joinHousehold;
  $app.innerHTML = `
    <section class="screen">
      <h1>ご本人の情報</h1>
      <div class="card">
        <p>${escapeHtml(h.ku)} ${escapeHtml(h.representativeName)} さんの世帯に参加します。</p>
      </div>

      <label>世帯内でのお立場 <span class="req">*</span></label>
      <div class="radios">
        ${JOIN_ROLES.map(r => `
          <label class="radio"><input type="radio" name="role" value="${r}"> ${r}</label>
        `).join('')}
      </div>

      <label>お名前 <span class="req">*</span></label>
      <div class="row">
        <input id="lastName" placeholder="姓">
        <input id="firstName" placeholder="名">
      </div>

      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">登録</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderJoinConfirm;
  document.getElementById('submit-btn').onclick = submitJoinMember;
}

async function submitJoinMember() {
  const roleEl = document.querySelector('input[name="role"]:checked');
  const role = roleEl ? roleEl.value : '';
  const lastName = document.getElementById('lastName').value.trim();
  const firstName = document.getElementById('firstName').value.trim();
  if (!role || !lastName || !firstName) {
    alert('すべての必須項目を入力してください。');
    return;
  }
  const fullName = `${lastName} ${firstName}`;
  const result = await callApi('registerMember', {
    householdId: state.joinHousehold.householdId,
    role,
    name: fullName,
    displayName: state.profile.displayName,
    consent: { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION },
  });
  if (result.ok) {
    const jh = state.joinHousehold || {};
    renderDone({
      householdId: jh.householdId, name: fullName, role,
      repName: jh.representativeName || '', ku: jh.ku || '',
      notified: !!result.notified,
    });
  } else {
    alert('登録に失敗しました: ' + (result.error || 'unknown'));
  }
}

// ===== 画面: 完了 =====
// d = { householdId, name, role, repName, ku, phone, fosterType, notified }
// 登録内容をそのまま並べて誤字に気づけるようにする。同じ控えを本人のLINEトークにも送っている。
function renderDone(d) {
  const row = (label, value) => value ? `<p><span class="muted">${label}</span>　${escapeHtml(value)}</p>` : '';
  $app.innerHTML = `
    <section class="screen">
      <h1>登録を受け付けました</h1>
      <p>さいたま市里親会へようこそ。次の内容で承りました。</p>
      <div class="card">
        <p><strong>${icon('user')} ご本人</strong></p>
        ${row('お名前', d.name)}
        ${row('立場', d.role)}
      </div>
      <div class="card">
        <p><strong>${icon('admin')} 世帯</strong></p>
        ${row('世帯ID', d.householdId)}
        ${row('世帯代表者', d.repName)}
        ${row('お住まいの区', d.ku)}
        ${row('連絡先', d.phone)}
        ${row('里親種別', d.fosterType)}
      </div>
      <div class="card">
        <p>${d.notified
          ? `${statusBadge('ok', '控えを送信')} 同じ内容を、この公式アカウントのトークにお送りしました。`
          : `${statusBadge('hold', '控えは未送信')} トークへの控えをお送りできませんでした。この公式アカウントを<strong>友だち追加</strong>していただくと、次回からお受け取りいただけます。内容はこの画面でご確認ください。`}</p>
      </div>
      <div class="card warn">
        <p>ご利用には<strong>運営（理事）の承認</strong>が必要です。承認されると、イベントや資料をご利用いただけるようになります。</p>
      </div>
      <p class="muted">内容に誤りがあるときは、公式アカウントのトークにご返信ください。</p>
      <p class="muted">ご家族の方も、同じ手順で「家族として参加」からご登録いただけます。</p>
      <div class="actions">
        <button class="btn" id="home-btn">状態を確認</button>
        <button class="btn primary" id="close-btn">閉じる</button>
      </div>
    </section>
  `;
  document.getElementById('home-btn').onclick = goHome;
  document.getElementById('close-btn').onclick = () => {
    if (window.liff && typeof liff.isInClient === 'function' && liff.isInClient()) liff.closeWindow();
  };
}

// ===== エラー画面 =====
function renderError(title, detail) {
  $app.innerHTML = `
    <section class="screen">
      <h1>エラー</h1>
      <p>${escapeHtml(title)}</p>
      <p class="muted" style="white-space:pre-line; word-break:break-all;">${escapeHtml(detail || '')}</p>
    </section>
  `;
}

// 画面上部の固定戻りバー。呼び出し側で document.getElementById('topback').onclick を設定する。
function topBar(title, backLabel) {
  return `<div class="topbar">
      <button class="back-link" id="topback">‹ ${escapeHtml(backLabel || '戻る')}</button>
      <span class="topbar-title">${escapeHtml(title)}</span>
    </div>`;
}

// ===== 並べ替え・検索つきテーブルの共通部品 =====
// 並べ替え可能な見出しセル。view={q,sortKey,sortDir}
function sortTh(label, key, view) {
  const active = view.sortKey === key;
  const arrow = active ? (view.sortDir === 'desc' ? ' ▼' : ' ▲') : '';
  return `<th class="sortable" data-sort="${escapeAttr(key)}">${escapeHtml(label)}${arrow}</th>`;
}
// 検索で絞り込み＋指定キーで並べ替えた行を返す。cols[key](row)=ソート値、searchText(row)=検索対象文字列。
function applyTableView(rows, view, cols, searchText) {
  let r = rows;
  const q = (view.q || '').trim().toLowerCase();
  if (q) r = r.filter(row => String(searchText(row) || '').toLowerCase().includes(q));
  if (view.sortKey && cols[view.sortKey]) {
    const dir = view.sortDir === 'desc' ? -1 : 1;
    r = r.slice().sort((a, b) => {
      const av = cols[view.sortKey](a), bv = cols[view.sortKey](b);
      const c = (typeof av === 'number' && typeof bv === 'number')
        ? av - bv
        : String(av == null ? '' : av).localeCompare(String(bv == null ? '' : bv), 'ja');
      return c * dir;
    });
  }
  return r;
}
// 見出しクリック（並べ替え）と検索入力を配線し、draw を再実行する。
function wireTableControls(view, draw) {
  document.querySelectorAll('th.sortable').forEach(th => {
    th.onclick = () => {
      const k = th.dataset.sort;
      if (view.sortKey === k) view.sortDir = (view.sortDir === 'asc' ? 'desc' : 'asc');
      else { view.sortKey = k; view.sortDir = 'asc'; }
      draw();
    };
  });
  const s = document.getElementById('tbl-search');
  if (s) {
    // 日本語の変換中に描き直すと、入力が途切れたり文字が重なったりするので、確定するまで待つ
    s.oninput = (e) => { view.q = s.value; if (!(e && e.isComposing)) draw(); };
    if (s.addEventListener) s.addEventListener('compositionend', () => { view.q = s.value; draw(); });
    if (view.q) { s.focus(); const v = s.value; s.value = ''; s.value = v; } // 再描画後もフォーカス維持＋末尾
  }
}

// ===== 管理画面（運営・理事向け / ?view=admin） =====
// 直近に開いていた管理ページを記憶し、リロード時に復元する（?view=admin はURL不変のため）。
function rememberAdmin(name, param) {
  try {
    if (name) sessionStorage.setItem('kl_admin_sec', JSON.stringify({ name, param: param || null }));
    else sessionStorage.removeItem('kl_admin_sec');
  } catch (e) { /* noop */ }
}
function lastAdmin() {
  try { return JSON.parse(sessionStorage.getItem('kl_admin_sec') || 'null'); } catch (e) { return null; }
}

async function renderAdmin() {
  document.body.classList.add('lean'); // 管理画面はすっきり（背景を淡く）
  $app.innerHTML = `<section class="screen"><h1>管理</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminCheck', {});
  if (!res.ok) return renderActionError('管理', res.error);
  state.isGuest = !!res.isGuest;
  if (!res.isAdmin) {
    $app.innerHTML = `
      <section class="screen">
        <h1>管理</h1>
        <div class="card warn">
          <p>この画面は運営（理事）専用です。閲覧権限がありません。</p>
          <p class="muted">権限が必要な場合は、次のIDを管理者にお伝えください。</p>
          <p class="mono">${escapeHtml(res.userId || '')}</p>
        </div>
        <button class="btn back" id="home-btn">‹ マイページ</button>
      </section>`;
    document.getElementById('home-btn').onclick = goHome;
    return;
  }
  // LINEのトークから送った資料のリンク（?view=admin&mat=M012）・資料の追加（&go=newmat）は、最初の1回だけその画面を開く
  const matId = getParam('mat'), go = getParam('go');
  if ((matId || go) && !state.deepLinkDone) {
    state.deepLinkDone = true;
    if (matId) return openMaterialById(matId);
    if (go === 'newmat') return openNewMaterial();
  }
  // リロード時：直近に見ていた管理ページを復元
  const sec = lastAdmin();
  if (sec) {
    if (sec.name === 'members') return renderAdminHouseholds();
    if (sec.name === 'fees') return renderAdminFees();
    if (sec.name === 'materials') return renderAdminMaterials();
    if (sec.name === 'events') return renderAdminEvents();
    if (sec.name === 'roster' && sec.param) return renderAdminRoster(sec.param);
    if (sec.name === 'botlog') return renderAdminBotLog();
  }
  return renderAdminHome();
}

// 資料の追加・編集の画面を直接開く（「関連する行事」の選択肢も読んでおく）
async function loadMaterialsAndEvents() {
  $app.innerHTML = '<section class="screen"><h1>資料</h1><p>読み込み中...</p></section>';
  const [r, ev] = await Promise.all([callApi('adminListAllMaterials', {}), callApi('adminListEvents', {})]);
  if (r.ok) state.adminMaterials = r.materials || [];
  if (ev.ok) state.adminEvents = ev.events || [];
  return r;
}
async function openMaterialById(id) {
  const r = await loadMaterialsAndEvents();
  if (!r.ok) return renderActionError('資料の管理', errText(r.error));
  const m = (state.adminMaterials || []).find(x => x.id === id);
  rememberAdmin('materials');
  if (!m) { alert('この資料は見つかりませんでした（消されたのかもしれません）。'); return renderAdminMaterials(); }
  renderMaterialForm(m);
}
async function openNewMaterial() { await loadMaterialsAndEvents(); rememberAdmin('materials'); renderMaterialForm(null); }

async function renderAdminHome() {
  document.body.classList.add('lean'); // 管理画面はすっきり（背景を淡く）
  rememberAdmin(null); // 管理トップ：記憶クリア
  // 承認待ち件数（バッジ用）。取得失敗時は0扱い。
  let pending = 0;
  try { const r = await callApi('adminPendingCount', {}); if (r.ok) pending = r.count || 0; } catch (e) { /* noop */ }
  const badge = pending ? ` <span class="badge">承認待ち ${pending}</span>` : '';
  $app.innerHTML = `
    <section class="screen">
      <h1>さいたま市里親会 管理メニュー</h1>
      ${state.isGuest ? `<div class="card"><p>${icon('lock')} <strong>ゲスト（共有）で閲覧中</strong></p><p class="muted">さいたま市児童相談所との共同利用の範囲でご利用いただけます。会費・承認・配信は当会が行います。</p></div>` : ''}
      ${(pending && !state.isGuest) ? `<button class="card-btn alert-btn" id="a-pending"><strong>${icon('alert')} 承認待ちが ${pending}件あります</strong><span>タップして会員名簿で承認/却下</span></button>` : ''}
      ${state.isGuest ? '' : `
      <h2 class="sub">よく使うこと</h2>
      <div class="quick">
        <button class="quick-btn" id="q-event"><span class="qi">📄</span><strong>案内が届いた</strong><span>行事をつくる</span></button>
        <button class="quick-btn" id="q-doc"><span class="qi">📎</span><strong>資料を載せる</strong><span>会報・お知らせなど</span></button>
        <button class="quick-btn" id="q-send"><span class="qi">📢</span><strong>みんなに知らせる</strong><span>LINEで一斉に送る</span></button>
        <button class="quick-btn" id="q-change"><span class="qi">✏️</span><strong>変更があった</strong><span>日にち・締切など</span></button>
      </div>
      <h2 class="sub">すべてのメニュー</h2>`}
      <button class="card-btn" id="a-events"><strong>${icon('calendar')} 行事の参加者管理</strong><span>${state.isGuest ? '行事の作成・編集・参加者名簿の閲覧' : '申込状況・参加費の回収・代理入力・CSV出力'}</span></button>
      <button class="card-btn" id="a-members"><strong>${icon('user')} 会員名簿${state.isGuest ? '' : badge}</strong><span>${state.isGuest ? '世帯・個人の一覧（閲覧）' : '世帯・個人の一覧・承認・LINEなし世帯の代理登録・CSV'}</span></button>
      ${state.isGuest ? '' : `<button class="card-btn muted-btn" id="a-fees"><strong>${icon('money')} 会費の管理（準備中）</strong><span>年会費の納付状況・未納一覧</span></button>`}
      <button class="card-btn" id="a-materials"><strong>${icon('book')} 資料の管理</strong><span>会報・しおり等の追加・公開/非公開</span></button>
      ${state.isGuest ? '' : `<button class="card-btn" id="a-broadcast"><strong>${icon('send')} お知らせを配信</strong><span>行事・資料に紐づかない一般のお知らせをLINEで配信</span></button>`}
      ${state.isGuest ? '' : `<button class="card-btn" id="a-botlog"><strong>${icon('bell')} Q&Aボットのログ</strong><span>会員がボットに聞いた質問・回答の履歴</span></button>`}
      <button class="card-btn" id="a-manual"><strong>${icon('book')} 管理者の使い方</strong><span>行事・資料の登録からLINEのお知らせまでの手順（印刷もできます）</span></button>
      ${state.isGuest
        ? `<button class="btn back" id="logout-btn" style="margin-top:24px;">${icon('lock')} ログアウト</button>`
        : `<button class="btn back" id="home-btn" style="margin-top:24px;">‹ マイページ</button>`}
    </section>
  `;
  const pb = document.getElementById('a-pending');
  if (pb) pb.onclick = renderAdminHouseholds;
  document.getElementById('a-events').onclick = renderAdminEvents;
  if (!state.isGuest) {
    document.getElementById('q-event').onclick = () => { rememberAdmin('events'); renderEventForm(null); };
    document.getElementById('q-doc').onclick = openNewMaterial;
    document.getElementById('q-send').onclick = () => renderBroadcastCompose({ text: '', back: renderAdminHome, backLabel: '管理メニュー', remember: null });
    document.getElementById('q-change').onclick = () => renderAdminEvents({ tip: '変わった行事の「編集」を押して、変わったところを直して保存してください。続けて、資料の直しとお知らせに進めます。' });
  }
  document.getElementById('a-members').onclick = renderAdminHouseholds;
  const fb = document.getElementById('a-fees');
  if (fb) fb.onclick = renderAdminFees;
  document.getElementById('a-materials').onclick = renderAdminMaterials;
  const bb = document.getElementById('a-broadcast');
  if (bb) bb.onclick = () => renderBroadcastCompose({ text: '', back: renderAdminHome, backLabel: '管理メニュー', remember: null });
  const blb = document.getElementById('a-botlog');
  if (blb) blb.onclick = renderAdminBotLog;
  document.getElementById('a-manual').onclick = renderAdminManual;
  const hb = document.getElementById('home-btn');
  if (hb) hb.onclick = goHome;
  const lb = document.getElementById('logout-btn');
  if (lb) lb.onclick = () => {
    try { sessionStorage.removeItem('kl_guest'); } catch (e) { /* noop */ }
    state.isGuest = false; state.idToken = null; renderGuestLogin('ログアウトしました。');
  };
}

async function renderAdminEvents(opts) {
  document.body.classList.add('lean');
  rememberAdmin('events');
  $app.innerHTML = `<section class="screen"><h1>行事の参加者管理</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminListEvents', {});
  if (!res.ok) return renderActionError('行事の参加者管理', res.error);
  state.adminEvents = res.events || [];
  const v = state.evtView;
  const controls = listControlsHtml({
    view: v,
    placeholder: '行事名・場所で検索…',
    filters: [
      { key: 'all', label: 'すべて' },
      { key: '募集中', label: '募集中' },
      { key: '開催待', label: '開催待' },
      { key: '開催済', label: '開催済' },
      { key: '中止', label: '中止' },
    ],
    sorts: [
      { key: 'date', label: '開催日が新しい順' },
      { key: 'date-asc', label: '開催日が近い順' },
      { key: 'name', label: '行事名順' },
    ],
  });
  $app.innerHTML = `
    <section class="screen">
      ${topBar('行事の参加者管理', '管理メニュー')}
      <h1>${icon('calendar')} 行事の参加者管理</h1>
      ${opts && opts.tip ? `<div class="card draft-card"><p>${escapeHtml(opts.tip)}</p></div>` : ''}
      <button class="btn" id="new-ev-btn">${icon('plus')} 行事を新規作成</button>
      ${controls}
      <div id="evt-list"></div>
      <button class="btn back" id="back-btn" style="margin-top:24px;">‹ 管理メニュー</button>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminHome;
  document.getElementById('back-btn').onclick = renderAdminHome;
  document.getElementById('new-ev-btn').onclick = () => renderEventForm(null);
  wireListControls({ view: v, onChange: paintAdminEvents });
  paintAdminEvents();
}

function eventAdminCard(e) {
  return `
    <div class="card">
      <p><strong>${escapeHtml(e.name)}</strong> ${statusBadge(eventStatusKind(e.status), e.status)} ${e.signup === 'external' ? statusBadge('hold', '外部申込み') : statusBadge('ok', 'LINEにて申込み可')}${e.hasFeeSchedule ? ' <span class="muted">区分別料金</span>' : ''}${e.hybrid ? ' ' + statusBadge('ok', '会場・オンライン') : ''}</p>
      <p class="muted">${escapeHtml(e.date)}${e.place ? ' ／ ' + escapeHtml(e.place) : ''}</p>
      ${e.signup === 'external' ? '' : `<p class="muted">${e.counts.households}世帯・大人${e.counts.adults}・子ども${e.counts.children}${e.hybrid ? `（うちオンライン ${e.counts.online || 0}世帯）` : ''}</p>`}
      ${e.hybrid ? `<p class="muted">視聴リンク：${e.onlineUrl ? '設定済み' : '<strong>未設定</strong>（編集から入力）'}</p>` : ''}
      ${(e.materials && e.materials.length) ? `<div class="docrow">${e.materials.map(d => `<button class="chip evt-doc" data-mid="${escapeAttr(d.id)}">${icon('book')} ${escapeHtml(d.title)}</button>`).join('')}</div>` : ''}
      <div class="actions" style="margin-top:6px;">
        <button class="chip roster-btn" data-id="${escapeAttr(e.eventId)}">${icon('list')}参加者一覧</button>
        <button class="chip ev-edit" data-id="${escapeAttr(e.eventId)}">${icon('edit')}編集</button>
        ${state.isGuest ? '' : `<button class="chip ev-notify" data-id="${escapeAttr(e.eventId)}">${icon('send')}LINEにて通知</button>`}
      </div>
    </div>`;
}

function paintAdminEvents() {
  const v = state.evtView;
  let list = (state.adminEvents || []).filter(e => {
    if (v.filter !== 'all' && e.status !== v.filter) return false;
    return matchQuery(v.q, (e.name || '') + ' ' + (e.place || ''));
  });
  list.sort((a, b) => {
    if (v.sort === 'name') return (a.name || '').localeCompare(b.name || '', 'ja');
    if (v.sort === 'date-asc') return (a.date || '').localeCompare(b.date || '');
    return (b.date || '').localeCompare(a.date || ''); // 新しい順
  });
  const el = document.getElementById('evt-list');
  if (!el) return;
  el.innerHTML = list.length ? list.map(eventAdminCard).join('') : '<p class="muted">該当する行事がありません。</p>';
  const byId = (id) => (state.adminEvents || []).find(e => e.eventId === id);
  el.querySelectorAll('button.roster-btn').forEach(b => { b.onclick = () => renderAdminRoster(b.dataset.id); });
  el.querySelectorAll('button.ev-edit').forEach(b => { b.onclick = () => renderEventForm(byId(b.dataset.id)); });
  el.querySelectorAll('button.ev-notify').forEach(b => {
    b.onclick = () => { const ev = byId(b.dataset.id); renderBroadcastCompose({ text: defaultEventNoticeText(ev), back: renderAdminEvents, backLabel: '行事の参加者管理', remember: 'events', label: ev ? ev.name : '', eventId: ev ? ev.eventId : '' }); };
  });
  el.querySelectorAll('button.evt-doc').forEach(b => {
    b.onclick = async () => {
      const res = await callApi('materialUrl', { id: b.dataset.mid });
      if (res.ok && res.url) { openUrl(res.url, true); }
      else { alert('資料を開けませんでした：' + (res.error || 'unknown')); }
    };
  });
}

// 開催待＝申込は締め切ったが開催はこれから。会員の申込は止まり、代理入力だけできる。
const EVENT_STATUSES = ['募集中', '開催待', '開催済', '中止'];
const OFFICER_TITLES = ['', '会長', '副会長', '理事', '監事', '事務局'];
const EVENT_TARGETS = ['全員', '会員のみ'];

function renderEventForm(ev, opts) {
  opts = opts || {};
  // opts.prefill＝PDFから読み取った値（画面の入力に上書きして表示）。opts.extracted＝{ file, warnings }
  const c = Object.assign({}, ev || {}, opts.prefill || {});
  const multi = !!(c.feeSchedule && Array.isArray(c.feeSchedule.tiers));
  const wasMulti = !!(ev && ev.feeSchedule && Array.isArray(ev.feeSchedule.tiers)); // 保存済みの料金表があるか
  const ex = opts.extracted || null;
  const answered = (c.counts && c.counts.households) || 0;
  // 区分別料金表の編集中の状態（画面の入力を読み戻しながら使う）
  const fsState = multi ? JSON.parse(JSON.stringify(c.feeSchedule)) : {
    fhb: false, fhbLabel: '', local: false, localLabel: '',
    tiers: [
      { key: 'adult', label: '大人', adult: true, fee: c.adultFee || 0 },
      { key: 'child', label: '子ども', adult: false, fee: c.childFee || 0 },
    ],
  };
  fsState.tiers.forEach(t => { if (t.adult === undefined) t.adult = (t.key === 'adult'); });
  const targetOpts = EVENT_TARGETS.slice();
  if (c.target && !targetOpts.includes(c.target)) targetOpts.unshift(c.target);
  $app.innerHTML = `
    <section class="screen">
      ${topBar(ev ? '行事の編集' : '行事の新規作成', '行事一覧')}
      <h1>${ev ? '行事の編集' : '行事の新規作成'}</h1>
      ${state.isGuest ? '' : eventExtractCardHtml(ev, ex)}
      <label>行事名 <span class="req">*</span></label>
      <input id="ev-name" value="${escapeAttr(c.name)}">
      <label>開催日 <span class="req">*</span></label>
      <input id="ev-date" type="date" value="${escapeAttr(c.date)}">
      <label>開催場所</label>
      <input id="ev-place" value="${escapeAttr(c.place)}">
      <label>参加費の決め方</label>
      <select id="ev-feemode">
        <option value="simple" ${multi ? '' : 'selected'}>大人・子どもの2区分</option>
        <option value="tiers" ${multi ? 'selected' : ''}>区分ごとに設定（年齢・立場などで分ける）</option>
      </select>
      <div id="fee-simple" style="${multi ? 'display:none;' : ''}">
        <label>参加費（大人）円</label>
        <input id="ev-af" type="number" inputmode="numeric" min="0" value="${c.adultFee != null ? c.adultFee : 0}">
        <label>参加費（子ども）円</label>
        <input id="ev-cf" type="number" inputmode="numeric" min="0" value="${c.childFee != null ? c.childFee : 0}">
      </div>
      <div id="fee-tiers" style="${multi ? '' : 'display:none;'}">
        ${answered ? `<div class="card warn"><p>すでに <strong>${answered}世帯</strong> の申込があります。料金を変えても、申込済みの世帯の合計額は自動では変わりません（その世帯が回答し直すか、代理入力で保存し直すと計算し直されます）。区分を消すと、その区分の人数は数えられなくなります。</p></div>` : ''}
        <label class="check"><input type="checkbox" id="fs-fhb" ${fsState.fhb ? 'checked' : ''}> 会員の種類で料金が変わる（例：ファミリーホームB会員）</label>
        <input id="fs-fhb-label" placeholder="ファミリーホームB会員" value="${escapeAttr(fsState.fhbLabel || '')}" style="${fsState.fhb ? '' : 'display:none;'}">
        <label class="check"><input type="checkbox" id="fs-local" ${fsState.local ? 'checked' : ''}> 参加のしかたで料金が変わる（例：バスを使わず現地集合）</label>
        <input id="fs-local-label" placeholder="現地集合" value="${escapeAttr(fsState.localLabel || '')}" style="${fsState.local ? '' : 'display:none;'}">
        <div id="fs-rows"></div>
        <button class="btn" id="fs-add" type="button">＋ 区分を追加</button>
        <p class="hint">別料金の欄を空にすると、近い料金（「会員の種類・参加のしかた」の両方なら参加のしかたの料金、次に会員の種類の料金、最後に通常の料金）を使います。申込のとき、区分ごとに人数を入れてもらい、合計額を自動で計算します。チェックを入れた別料金は、申込の画面で本人がチェックしたときに使われます。「大人として数える」は、参加者一覧の「大人」「子ども」の人数に使います。</p>
      </div>
      <label>定員（世帯数・0=制限なし）</label>
      <input id="ev-cap" type="number" inputmode="numeric" min="0" value="${c.capacity != null ? c.capacity : 0}">
      <label>申込締切日</label>
      <input id="ev-deadline" type="date" value="${escapeAttr(c.deadline)}">
      <label>対象</label>
      <select id="ev-target">${targetOpts.map(t => `<option ${c.target === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select>
      <label>申込方式</label>
      <select id="ev-signup">
        <option value="liff" ${c.signup !== 'external' ? 'selected' : ''}>アプリで出欠を受け付ける（LIFF出欠）</option>
        <option value="external" ${c.signup === 'external' ? 'selected' : ''}>案内のみ（申込は児相直通など外部）</option>
      </select>
      <p class="hint">「案内のみ」にすると出欠ボタンを出さず、ひもづけた案内（資料）だけを表示します。</p>
      <label class="check"><input type="checkbox" id="ev-hybrid" ${c.hybrid ? 'checked' : ''}> ハイブリッド開催（会場＋オンライン）</label>
      <div id="ev-online" style="${c.hybrid ? '' : 'display:none;'}">
        <p class="hint">申込のときに「会場／オンライン」を選んでもらいます。視聴リンクは、オンラインで申し込んだ世帯にだけアプリで表示します（一斉配信の文面には載せません）。</p>
        <label>オンライン視聴リンク（Zoomの招待URL）</label>
        <input id="ev-online-url" type="url" inputmode="url" placeholder="https://us02web.zoom.us/j/..." value="${escapeAttr(c.onlineUrl)}">
        <label>視聴の案内（任意：ミーティングID・パスコード・注意事項など）</label>
        <textarea id="ev-online-info" rows="4" placeholder="例）ミーティングID：123 4567 8901／パスコード：abc123&#10;入室時は「世帯代表者のお名前」を表示名にしてください。">${escapeHtml(c.onlineInfo || '')}</textarea>
        <p class="hint">LINEのない会員には、この案内を事務局からメールでお送りください。</p>
      </div>
      <label>ステータス</label>
      <select id="ev-status">${EVENT_STATUSES.map(s => `<option ${c.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <p class="hint">「開催待」＝申込は締め切ったが開催はこれから。会員の申込ボタンは消えますが、参加者一覧・資料は見られ、管理者の代理入力はできます。</p>
      <label>備考</label>
      <input id="ev-note" value="${escapeAttr(c.note)}">
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">保存</button>
      </div>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminEvents;
  document.getElementById('back-btn').onclick = renderAdminEvents;
  document.getElementById('ev-hybrid').onchange = (e) => { document.getElementById('ev-online').style.display = e.target.checked ? '' : 'none'; };
  if (!state.isGuest) wireEventExtract(ev);
  wireFeeScheduleEditor(fsState);
  document.getElementById('ev-feemode').onchange = (e) => {
    const tiers = e.target.value === 'tiers';
    document.getElementById('fee-simple').style.display = tiers ? 'none' : '';
    document.getElementById('fee-tiers').style.display = tiers ? '' : 'none';
  };
  const draftKey = 'event:' + (ev ? ev.eventId : 'new');
  const readDraft = () => {
    const v = readEventFormValues();
    if (document.getElementById('ev-feemode').value === 'tiers') { readFeeScheduleEditor(fsState); v.feeSchedule = JSON.parse(JSON.stringify(fsState)); } else v.feeSchedule = null;
    return v;
  };
  watchDraft(draftKey, readDraft, (v) => renderEventForm(ev, Object.assign({}, opts, { prefill: v })));
  document.getElementById('submit-btn').onclick = async () => {
    const name = document.getElementById('ev-name').value.trim();
    const date = document.getElementById('ev-date').value;
    if (!name || !date) { alert('行事名と開催日は必須です。'); return; }
    const payload = {
      name, date,
      place: document.getElementById('ev-place').value.trim(),
      capacity: parseInt(document.getElementById('ev-cap').value, 10) || 0,
      deadline: document.getElementById('ev-deadline').value,
      target: document.getElementById('ev-target').value,
      signup: document.getElementById('ev-signup').value,
      status: document.getElementById('ev-status').value,
      note: document.getElementById('ev-note').value.trim(),
      hybrid: document.getElementById('ev-hybrid').checked,
      onlineUrl: document.getElementById('ev-online-url').value.trim(),
      onlineInfo: document.getElementById('ev-online-info').value.trim(),
    };
    if (payload.onlineUrl && !/^https:\/\/\S+$/.test(payload.onlineUrl)) { alert('視聴リンクは https:// から始まるURLを入れてください。'); return; }
    if (document.getElementById('ev-feemode').value === 'tiers') {
      readFeeScheduleEditor(fsState);
      if (!fsState.tiers.length) { alert('料金の区分を1つ以上入れてください。'); return; }
      if (fsState.tiers.some(t => !t.label)) { alert('区分名が空の行があります。'); return; }
      if (fsState.tiers.some(t => [t.fee, t.feeB, t.feeL, t.feeBL].some(v => v != null && (!Number.isInteger(v) || v < 0)))) { alert('料金は0以上の整数（円）で入れてください。'); return; }
      payload.feeSchedule = fsState;
    } else {
      if (wasMulti && answered && !confirm('区分別の料金をやめて「大人・子ども」の2区分に戻します。申込済みの世帯の区分ごとの人数は使われなくなります。よろしいですか？')) return;
      payload.adultFee = parseInt(document.getElementById('ev-af').value, 10) || 0;
      payload.childFee = parseInt(document.getElementById('ev-cf').value, 10) || 0;
      if (wasMulti) payload.feeSchedule = null;
    }
    if (ev) payload.id = ev.eventId;
    const saveDoc = !!(ex && ex.file && document.getElementById('ev-ex-save') && document.getElementById('ev-ex-save').checked);
    const sbtn = document.getElementById('submit-btn'); sbtn.disabled = true;
    const res = await callApi('adminUpsertEvent', payload);
    if (res.ok) draftClear(draftKey);
    if (res.ok && saveDoc) { sbtn.textContent = '案内を資料として保存中...'; return saveExtractedAsMaterial(ex.file, payload.name, res.id || (ev && ev.eventId)); }
    sbtn.disabled = false;
    if (res.ok && ev && res.changes && res.changes.length) { renderEventChanged(ev, res.changes, payload.name); }
    else if (res.ok) { renderAdminEvents(); }
    else { alert('保存に失敗しました：' + (res.error || 'unknown')); }
  };
}

// ===== 行事を直して保存したあと：変わったところを見せて、変更のお知らせ（AI）へ進む =====
// ev＝保存前の行事（adminListEvents の形）、changes＝サーバーが比べた変更点 [{key,label,before,after}]
function renderEventChanged(ev, changes, newName, opts) {
  rememberAdmin('events');
  opts = opts || {};
  const revised = opts.revised || {}; // 直した資料 { id: { stamped, applied } }
  const name = newName || ev.name || '';
  const files = (ev.materials || []).filter(m => m.isFile);
  const noteable = changes.filter(c => c.key !== 'note');
  const guest = !!state.isGuest;
  const anyRevised = files.some(f => revised[f.id]);
  $app.innerHTML = `
    <section class="screen">
      ${topBar('行事を保存しました', '行事の管理')}
      <div class="card" id="ec-done"><p><strong>✅ 行事を保存しました</strong>（${escapeHtml(name)}）</p></div>
      <h2 class="sub">変わったところ</h2>
      <ul id="ec-list">${changes.map(c => `<li><strong>${escapeHtml(c.label)}</strong>：${escapeHtml(c.before || '（なし）')} → <strong>${escapeHtml(c.after || '（なし）')}</strong></li>`).join('')}</ul>
      ${!guest && files.length && noteable.length ? `
      <div class="card" id="ec-docs">
        <p><strong>📄 案内の資料も直しますか？</strong></p>
        <p class="muted">資料（PDF）は変更前の記載のままです。「直す」を押すと、資料の1ページ目に変更の印を付け、AIで文字にした資料（文字の版）の日付なども直せます。先に資料を直してから、お知らせを作るのがおすすめです。</p>
        ${files.map(f => `
          <div style="display:flex;align-items:center;gap:8px;padding:6px 0;">
            <span style="flex:1;word-break:break-all;">「${escapeHtml(f.title)}」${revised[f.id] ? ' <strong>✅ 直しました</strong>' : ''}</span>
            ${revised[f.id] ? '' : `<button class="btn ec-fix" type="button" data-id="${escapeAttr(f.id)}">直す</button>`}
          </div>`).join('')}
      </div>` : ''}
      ${guest ? `<p class="muted">ゲストでは、変更のお知らせ（LINE配信）は作れません。必要なときは管理者にご連絡ください。</p>` : `
      <div class="card" id="ec-card">
        <p><strong>📣 会員さんに変更をお知らせしますか？</strong></p>
        <p class="muted">「お知らせを作る」を押すと、変わったところをもとに、AI（Claude）が「変更のお知らせ」の文面を作ります（20〜40秒ほど）。文面は配信の画面で直してから送れます。まだ送りません。</p>
        <label>伝えたいこと（任意）</label>
        <input id="ec-hint" maxlength="500" placeholder="例：申込書は前のものをそのまま使えます／中止の理由は台風のためです">
        <div class="actions" style="flex-wrap:wrap;">
          <button class="btn primary" id="ec-ai" type="button">📣 変更のお知らせを作る（AI）</button>
          <button class="btn" id="ec-plain" type="button">AIを使わずに文面を作る</button>
        </div>
        <div id="ec-msg"></div>
      </div>`}
      <div class="actions">
        <button class="btn back" id="ec-skip">${guest ? '‹ 行事の管理' : 'お知らせしないで、行事の管理へ'}</button>
      </div>
    </section>`;
  const back = () => renderAdminEvents();
  document.getElementById('topback').onclick = back;
  const msg = document.getElementById('ec-msg');
  document.getElementById('ec-skip').onclick = back;
  if (guest) return;
  const again = () => renderEventChanged(ev, changes, newName, { revised });
  document.querySelectorAll('.ec-fix').forEach(b => {
    b.onclick = () => {
      const f = files.find(x => x.id === b.dataset.id);
      renderMaterialRevise({
        mat: { id: f.id, title: f.title, isFile: true, note: f.note || '' }, changes, back: again, backLabel: '行事の保存のあと',
        onDone: (r) => { revised[f.id] = r; again(); },
      });
    };
  });
  const label = '変更：' + name;
  const toCompose = (text, cautions) => renderBroadcastCompose({
    text, back, backLabel: '行事の管理', remember: 'events', label, cautions,
    intro: anyRevised ? '案内の資料も直しました（1ページ目に変更の印・文字の版）。' : '',
  });
  document.getElementById('ec-plain').onclick = async () => {
    const lines = [`【さいたま市里親会】変更のお知らせ`, '', `「${name}」の内容が、次のとおり変わりました。`, ''];
    noteable.forEach(c => lines.push(`・${c.label}：${c.before || '（なし）'} → ${c.after || '（なし）'}`));
    if (files.length) lines.push('', anyRevised ? 'ご案内の資料にも、変更の印を付けました。' : 'ご案内の資料は、変更前の記載のままです。');
    lines.push('', 'よろしくお願いいたします。');
    toCompose(lines.join('\n'), []);
  };
  const aiBtn = document.getElementById('ec-ai');
  (async () => {
    if (!state.aiStatus) { const st = await callApi('adminAiStatus', {}); if (st && st.ok) state.aiStatus = st; }
    if (state.aiStatus && state.aiStatus.configured === false) {
      aiBtn.disabled = true;
      msg.innerHTML = '<p class="muted">AIは未設定です。「AIを使わずに文面を作る」をお使いください。</p>';
    }
  })();
  aiBtn.onclick = async () => {
    aiBtn.disabled = true; const t = aiBtn.textContent; aiBtn.textContent = '📣 作成中…（20〜40秒）';
    msg.innerHTML = '';
    const hint = document.getElementById('ec-hint').value.trim();
    const res = await callApi('adminAiDraftChangeNotice', { eventId: ev.eventId, changes, hint, docRevised: anyRevised });
    aiBtn.disabled = false; aiBtn.textContent = t;
    if (!res.ok) { msg.innerHTML = `<p class="warn" style="white-space:pre-wrap;">${escapeHtml(aiErrorText(res))}</p>`; return; }
    toCompose(res.notice, res.cautions || []);
  };
}

// ===== 資料を直す：文字の版の直し（AIが箇所を探す）＋ PDFの1ページ目に変更の印 =====
// 印は端末の中で付ける（日本語の文字は端末のフォントで絵にしてから、PDFの上に足した余白へ貼る。元の中身は隠さない）
function bannerDefaultLines(changes) {
  const lines = (changes || []).filter(c => c.key !== 'note').map(c => `${c.label}：${c.before || '（なし）'} → ${c.after || '（なし）'}`);
  return lines.slice(0, 3);
}
function makeBannerCanvas(lines) {
  const W = 1600, pad = 48, titleSize = 60, lineSize = 50, gap = 18;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = (sz, bold) => `${bold ? 'bold ' : ''}${sz}px "Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","Yu Gothic","Meiryo",sans-serif`;
  // 1行が長いときは、文字ごとに折り返す
  ctx.font = font(lineSize, true);
  const wrapped = [];
  (lines || []).forEach(l => {
    let cur = '';
    for (const ch of String(l)) {
      if (ctx.measureText(cur + ch).width > W - pad * 2 && cur) { wrapped.push(cur); cur = ch; } else cur += ch;
    }
    if (cur) wrapped.push(cur);
  });
  const today = new Date();
  const foot = `（${today.getMonth() + 1}月${today.getDate()}日 変更。この下の案内は、変更前の記載のままです）`;
  const H = pad + titleSize + gap + wrapped.length * (lineSize + gap) + 38 + pad;
  c.width = W; c.height = H;
  ctx.fillStyle = '#fff1f1'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#c62828'; ctx.lineWidth = 10; ctx.strokeRect(5, 5, W - 10, H - 10);
  ctx.fillStyle = '#b71c1c'; ctx.textBaseline = 'top';
  let y = pad;
  ctx.font = font(titleSize, true); ctx.fillText('【変更のお知らせ】', pad, y); y += titleSize + gap;
  ctx.font = font(lineSize, true);
  wrapped.forEach(l => { ctx.fillText(l, pad, y); y += lineSize + gap; });
  ctx.font = font(34, false); ctx.fillStyle = '#7f1d1d';
  ctx.fillText(foot, pad, y + 4, W - pad * 2);
  return c;
}
function canvasToBytes(canvas, type, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(b => b ? b.arrayBuffer().then(a => resolve(new Uint8Array(a)), reject) : reject(new Error('絵を作れませんでした')), type, quality));
}
function materialKind(filename, contentType) {
  const n = String(filename || '').toLowerCase(), t = String(contentType || '').toLowerCase();
  if (t.includes('pdf') || n.endsWith('.pdf')) return 'pdf';
  if (t.includes('jpeg') || /\.jpe?g$/.test(n)) return 'jpg';
  if (t.includes('png') || n.endsWith('.png')) return 'png';
  return '';
}
// bytes の資料に印を付けて、{ bytes, type } を返す
async function stampMaterialBytes(bytes, kind, lines) {
  const banner = makeBannerCanvas(lines);
  if (kind === 'pdf') {
    const { PDFDocument } = await loadPdfLib();
    let doc;
    try { doc = await PDFDocument.load(bytes); }
    catch (e) { throw new Error('このPDFは開けないため、印を付けられません（鍵のかかったPDFなど）'); }
    const png = await doc.embedPng(await canvasToBytes(banner, 'image/png'));
    const page = doc.getPage(0);
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    if (rot === 0) {
      // 1ページ目の上に余白を足し、そこへ印を貼る（元の中身は1ミリも隠さない）
      const cb = page.getCropBox();
      const mb = page.getMediaBox();
      const bh = cb.width * banner.height / banner.width;
      const top = cb.y + cb.height;
      page.setMediaBox(mb.x, mb.y, mb.width, Math.max(mb.y + mb.height, top + bh) - mb.y);
      page.setCropBox(cb.x, cb.y, cb.width, cb.height + bh);
      page.drawImage(png, { x: cb.x, y: top, width: cb.width, height: bh });
    } else {
      // 回転したページは、印だけの紙を先頭に1枚足す
      const { width, height } = page.getSize();
      const w = (rot === 90 || rot === 270) ? height : width;
      const h = (rot === 90 || rot === 270) ? width : height;
      const cover = doc.insertPage(0, [w, h]);
      const bh = w * banner.height / banner.width;
      cover.drawImage(png, { x: 0, y: h - bh, width: w, height: bh });
    }
    return { bytes: await doc.save(), type: 'application/pdf' };
  }
  if (kind === 'jpg' || kind === 'png') {
    const type = kind === 'jpg' ? 'image/jpeg' : 'image/png';
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    try {
      const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('画像を開けませんでした')); i.src = url; });
      const bh = Math.round(img.naturalWidth * banner.height / banner.width);
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight + bh;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(banner, 0, 0, c.width, bh);
      ctx.drawImage(img, 0, bh);
      return { bytes: await canvasToBytes(c, type, 0.92), type };
    } finally { URL.revokeObjectURL(url); }
  }
  throw new Error('この形式の資料には印を付けられません（PDF・JPEG・PNGのみ）');
}
async function uploadMaterialRevision(id, bytes, type) {
  return postFile('/upload-revision', { id }, bytes, type);
}

// o = { mat:{id,title,isFile,note}, changes?:[{key,label,before,after}], back:fn, backLabel, onDone?:fn(result) }
function renderMaterialRevise(o) {
  const mat = o.mat;
  const changes = (o.changes || []).filter(c => c.key !== 'note');
  const fromEvent = changes.length > 0;
  const kind0 = materialKind(mat.note || mat.title, '');
  const canStamp = !!mat.isFile;
  $app.innerHTML = `
    <section class="screen">
      ${topBar('資料を直す', o.backLabel || '戻る')}
      <h1>資料を直す</h1>
      <p><strong>「${escapeHtml(mat.title)}」</strong></p>
      ${fromEvent ? `
      <h2 class="sub">変わったところ</h2>
      <ul>${changes.map(c => `<li><strong>${escapeHtml(c.label)}</strong>：${escapeHtml(c.before || '（なし）')} → <strong>${escapeHtml(c.after || '（なし）')}</strong></li>`).join('')}</ul>` : `
      <label>何が変わりましたか</label>
      <textarea id="rv-desc" rows="3" maxlength="1000" style="width:100%;box-sizing:border-box;padding:8px;" placeholder="例：申込締切が1月8日（金）から1月15日（金）に変わった"></textarea>`}
      <div class="card" id="rv-text">
        <p><strong>① 文字の版を直す</strong></p>
        <p class="muted">AIで文字に起こした資料の中から、変更に合わせて直す箇所をAI（Claude）が探します（20〜40秒ほど）。直した文字の版は、会員の資料検索・Q&amp;Aボットで使われ、会員も「変更後の内容」として読めるようになります。</p>
        <button class="btn" id="rv-find" type="button">✨ 直す箇所を探す（AI）</button>
        <div id="rv-edits"></div>
      </div>
      <div class="card" id="rv-stamp">
        <p><strong>② 資料に変更の印を付ける</strong></p>
        ${canStamp ? `
        <label class="check"><input type="checkbox" id="rv-do-stamp" checked> 資料の1ページ目の上に、変更の印を付ける</label>
        <p class="muted">ページの上に余白を足して、そこに印を付けます。元の資料の文字や表は隠れません。元の資料は残しておくので、あとで「資料の管理」から印を外して元に戻せます。</p>
        <label>印の文（1行に1つ・3行まで）</label>
        <textarea id="rv-banner" rows="3" maxlength="200" style="width:100%;box-sizing:border-box;padding:8px;">${escapeHtml(bannerDefaultLines(changes).join('\n'))}</textarea>
        <p class="hint">見本（実際の資料の上に、この幅で付きます）：</p>
        <img id="rv-preview" alt="印の見本" style="width:100%;border:1px solid #ddd;border-radius:6px;">
        ${kind0 === '' ? '<p class="muted">※ PDF・JPEG・PNG 以外の資料には、印を付けられません。</p>' : ''}` : '<p class="muted">リンクの資料には印を付けられません。</p>'}
      </div>
      <div id="rv-msg"></div>
      <div class="actions">
        <button class="btn back" id="rv-back">‹ ${escapeHtml(o.backLabel || '戻る')}</button>
        <button class="btn primary" id="rv-save" type="button">この内容で資料を直す</button>
      </div>
    </section>`;
  document.getElementById('topback').onclick = o.back;
  document.getElementById('rv-back').onclick = o.back;
  const msg = document.getElementById('rv-msg');
  const editsBox = document.getElementById('rv-edits');
  const findBtn = document.getElementById('rv-find');
  const bannerTa = document.getElementById('rv-banner');
  const preview = document.getElementById('rv-preview');
  const bannerLines = () => (bannerTa ? bannerTa.value.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 3) : []);
  const drawPreview = () => { if (preview) preview.src = makeBannerCanvas(bannerLines().length ? bannerLines() : ['（ここに印の文が入ります）']).toDataURL('image/png'); };
  if (bannerTa) { bannerTa.oninput = drawPreview; drawPreview(); }
  let found = null; // { noText, edits, cautions }
  const drawEdits = () => {
    if (!found) { editsBox.innerHTML = ''; return; }
    if (found.noText) { editsBox.innerHTML = '<p class="muted">この資料は、まだ文字に起こしていません（文字の版がありません）。②の印だけ付けます。文字の版も直したいときは、先に「資料の管理」でこの資料を開き、「✨ AIで文字に起こす」を押してください。</p>'; return; }
    editsBox.innerHTML = `
      ${found.edits.length ? `<p>次の箇所を直します。違うものはチェックを外してください。</p>
      ${found.edits.map((e, i) => `
        <label class="check" style="align-items:flex-start;"><input type="checkbox" class="rv-e" data-i="${i}" checked>
          <span><span class="muted">…${escapeHtml(e.pre)}</span><s>${escapeHtml(e.find)}</s><span class="muted">${escapeHtml(e.post)}…</span><br>→ <strong>${escapeHtml(e.replace)}</strong>${e.count > 1 ? `（${e.count}か所）` : ''}</span></label>`).join('')}` : '<p>文字の版の中に、直す箇所は見つかりませんでした。</p>'}
      ${found.cautions.length ? `<div class="card warn"><p>確かめてほしい点：</p><ul>${found.cautions.map(c => `<li>${escapeHtml(c)}</li>`).join('')}</ul></div>` : ''}`;
  };
  (async () => {
    if (!state.aiStatus) { const st = await callApi('adminAiStatus', {}); if (st && st.ok) state.aiStatus = st; }
    if (state.aiStatus && state.aiStatus.configured === false) { findBtn.disabled = true; editsBox.innerHTML = '<p class="muted">AIは未設定です。②の印だけ付けられます。</p>'; }
  })();
  const description = () => { const d = document.getElementById('rv-desc'); return d ? d.value.trim() : ''; };
  findBtn.onclick = async () => {
    if (!fromEvent && !description()) { alert('何が変わったかを書いてください。'); return; }
    findBtn.disabled = true; const t = findBtn.textContent; findBtn.textContent = '✨ 探しています…（20〜40秒）';
    const res = await callApi('adminAiReviseMaterial', { id: mat.id, changes, description: description() });
    findBtn.disabled = false; findBtn.textContent = t;
    if (!document.body.contains(findBtn)) return;
    if (!res.ok) { editsBox.innerHTML = `<p class="warn" style="white-space:pre-wrap;">${escapeHtml(aiErrorText(res))}</p>`; return; }
    found = { noText: !!res.noText, edits: res.edits || [], cautions: res.cautions || [] };
    if (bannerTa && !bannerTa.value.trim() && (res.banner || []).length) { bannerTa.value = res.banner.join('\n'); drawPreview(); }
    drawEdits();
  };
  if (fromEvent && !state.isGuest) setTimeout(() => { if (!findBtn.disabled) findBtn.onclick(); }, 0);

  document.getElementById('rv-save').onclick = async () => {
    const stampCb = document.getElementById('rv-do-stamp');
    const doStamp = !!(stampCb && stampCb.checked);
    const picked = found && !found.noText ? Array.from(document.querySelectorAll('.rv-e')).filter(cb => cb.checked).map(cb => found.edits[Number(cb.dataset.i)]) : [];
    const lines = bannerLines();
    if (doStamp && !lines.length) { alert('印の文を入れてください。'); return; }
    if (!doStamp && !picked.length) { alert(found ? '直すものがありません（文字の版の直しを選ぶか、印を付けるにチェックを入れてください）。' : '先に「✨ 直す箇所を探す（AI）」を押すか、印を付けるにチェックを入れてください。'); return; }
    if (!confirm(`次のとおり資料を直します。よろしいですか？\n${doStamp ? '・資料の1ページ目に変更の印を付ける\n' : ''}${picked.length ? `・文字の版を${picked.length}つ直す\n` : ''}（会員には、直したあとの資料が見えます）`)) return;
    const btn = document.getElementById('rv-save');
    btn.disabled = true;
    const step = (s) => { msg.innerHTML = `<p class="muted">${escapeHtml(s)}</p>`; };
    try {
      if (doStamp) {
        step('資料を読み込んでいます…');
        const u = await callApi('materialUrl', { id: mat.id });
        if (!u.ok || !u.url) throw new Error('資料を開けませんでした（' + (u.error || 'unknown') + '）');
        const resp = await fetch(u.url);
        if (!resp.ok) throw new Error('資料を読み込めませんでした（' + resp.status + '）');
        const kind = materialKind(u.filename || mat.note || '', resp.headers.get('Content-Type'));
        const bytes = new Uint8Array(await resp.arrayBuffer());
        step('変更の印を付けています…');
        const out = await stampMaterialBytes(bytes, kind, lines);
        step('直した資料を保存しています…');
        const up = await uploadMaterialRevision(mat.id, out.bytes, out.type);
        if (!up.ok) throw new Error('保存できませんでした（' + (AI_ERRORS[up.error] || up.error || 'unknown') + '）');
      }
      step('文字の版を直しています…');
      const summary = (fromEvent ? changes.map(c => `${c.label} ${c.before || '（なし）'} → ${c.after || '（なし）'}`) : (lines.length ? lines : [description()])).join('／');
      const sv = await callApi('adminSaveMaterialRevision', { id: mat.id, edits: picked.map(e => ({ find: e.find, replace: e.replace })), summary, stamped: doStamp });
      if (!sv.ok) throw new Error('文字の版を保存できませんでした（' + (sv.error || 'unknown') + '）');
      const result = { stamped: doStamp, applied: sv.applied || 0, title: sv.title };
      if (o.onDone) { o.onDone(result); return; }
      msg.innerHTML = `<div class="card"><p><strong>✅ 資料を直しました</strong></p><p>${doStamp ? '・1ページ目に変更の印を付けました<br>' : ''}${result.applied ? `・文字の版を${result.applied}つ直しました<br>` : ''}・題名に「※変更あり」を付けました</p></div>`;
      btn.style.display = 'none';
    } catch (e) {
      msg.innerHTML = `<p class="warn" style="white-space:pre-wrap;">${escapeHtml(String(e && e.message || e))}</p>`;
      btn.disabled = false;
    }
  };
}

// 会員：変更を反映した資料の文字の版を読む（その下に元の資料＝印つきPDF）
async function renderDocText(m, back) {
  $app.innerHTML = `<section class="screen"><h1>${escapeHtml(m.title)}</h1><p>読み込み中...</p></section>`;
  const r = await callApi('materialText', { id: m.id });
  if (!r.ok) { const u = await callApi('materialUrl', { id: m.id }); if (u.ok && u.url) openUrl(u.url, true); back(); return; }
  $app.innerHTML = `
    <section class="screen">
      ${topBar(m.title, 'お役立ち資料')}
      <h1>${escapeHtml(r.title || m.title)}</h1>
      <div class="card warn"><p><strong>この資料は、あとから内容が変わりました。</strong></p>
      <p>変更後の内容を、文字で読めるようにしています（資料をAIで文字にしたものです）。表・地図・申込書などは、下の「資料をひらく」でご覧ください。資料の1ページ目にも変更の印を付けています。</p></div>
      <button class="btn primary" id="dt-open">📄 資料をひらく</button>
      <div class="card" style="white-space:pre-wrap;line-height:1.7;margin-top:12px;" id="dt-text">${escapeHtml(r.text)}</div>
      <button class="btn back" id="dt-back" style="margin-top:24px;">‹ お役立ち資料</button>
    </section>`;
  document.getElementById('topback').onclick = back;
  document.getElementById('dt-back').onclick = back;
  document.getElementById('dt-open').onclick = async () => {
    const u = await callApi('materialUrl', { id: m.id });
    if (u.ok && u.url) openUrl(u.url, true); else alert('資料を開けませんでした：' + (u.error || 'unknown'));
  };
}

// ===== 案内のPDFから行事の情報を読み取る（AI） =====
function eventExtractCardHtml(ev, ex) {
  const warns = ex ? (ex.warnings || []).filter(Boolean) : [];
  return `
      <div class="card" id="ev-ex">
        <p><strong>📄 案内のPDFから読み取る（AI）</strong></p>
        <p class="muted">届いた案内（PDF・写真）を選んで「読み取る」を押すと、行事名・日時・場所・参加費・締切などをAI（Claude）が読み取って、下の欄に入れます。30秒〜1分ほどかかります。</p>
        <input id="ev-ex-file" type="file" accept="application/pdf,image/*" multiple>
        <p class="hint">2つ以上選ぶと、上から順に1つのPDFにまとめて読ませます（例：通知と日程表）。</p>
        <button class="btn" id="ev-ex-btn" type="button">📄 読み取る</button>
        <div id="ev-ex-msg"></div>
        ${ex ? `
        <div class="card warn" style="margin-top:8px;">
          <p><strong>読み取った内容を、下の欄に入れました。</strong>日時・場所・参加費・締切・申込方式を、案内と見比べてから保存してください（まだ保存していません）。</p>
          ${warns.length ? `<p>確かめてほしい点：</p><ul>${warns.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : ''}
          <label class="check"><input type="checkbox" id="ev-ex-save" ${ev ? '' : 'checked'}> 読み取った案内（${escapeHtml(ex.file.name)}）を、この行事の資料としても保存する（保存のあと、LINE通知文のAI下書きに進みます）</label>
        </div>` : ''}
      </div>`;
}

// 画面に今入っている値（読み取り前の入力を消さないため）
function readEventFormValues() {
  const v = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
  const hy = document.getElementById('ev-hybrid');
  return {
    name: v('ev-name').trim(), date: v('ev-date'), place: v('ev-place').trim(),
    capacity: parseInt(v('ev-cap'), 10) || 0, deadline: v('ev-deadline'), target: v('ev-target'),
    signup: v('ev-signup'), status: v('ev-status'), note: v('ev-note').trim(),
    hybrid: !!(hy && hy.checked), onlineUrl: v('ev-online-url').trim(), onlineInfo: v('ev-online-info').trim(),
    adultFee: parseInt(v('ev-af'), 10) || 0, childFee: parseInt(v('ev-cf'), 10) || 0,
  };
}

async function extractEventFromFile(file) {
  return postFile('/ai/extract-event', { filename: file.name }, file, file.type);
}

function wireEventExtract(ev) {
  const btn = document.getElementById('ev-ex-btn');
  if (!btn) return;
  const msg = document.getElementById('ev-ex-msg');
  (async () => {
    if (!state.aiStatus) { const st = await callApi('adminAiStatus', {}); if (st && st.ok) state.aiStatus = st; }
    if (state.aiStatus && state.aiStatus.configured === false) {
      btn.disabled = true;
      msg.innerHTML = '<p class="muted">AIは未設定です（APIキーの登録が済むと使えるようになります）。</p>';
    }
  })();
  btn.onclick = async () => {
    const files = Array.from(document.getElementById('ev-ex-file').files || []);
    if (!files.length) { alert('読み取る案内のファイル（PDF・写真）を選んでください。'); return; }
    const before = readEventFormValues();
    if ((ev || before.name || before.date) && !confirm('読み取った内容で、いま入っている項目を置き換えます（案内に書かれていない項目は今のままです）。よろしいですか？')) return;
    btn.disabled = true; const label = btn.textContent;
    msg.innerHTML = '';
    let file = files[0];
    try {
      btn.textContent = 'ファイルを整えています...'; file = await prepareFile(files);
    } catch (e) {
      btn.disabled = false; btn.textContent = label;
      msg.innerHTML = `<p class="warn">${escapeHtml('ファイルを開けませんでした：' + (e && e.message ? e.message : e))}</p>`; return;
    }
    if (file.size > 20 * 1024 * 1024) { btn.disabled = false; btn.textContent = label; msg.innerHTML = `<p class="warn">${escapeHtml(AI_ERRORS.too_large)}</p>`; return; }
    btn.textContent = '📄 読み取り中…（30秒〜1分）';
    const res = await extractEventFromFile(file);
    btn.disabled = false; btn.textContent = label;
    if (!res.ok) { msg.innerHTML = `<p class="warn" style="white-space:pre-wrap;">${escapeHtml(aiErrorText(res))}</p>`; return; }
    const e = res.event || {}, f = res.fee || {};
    const pre = Object.assign({}, before);
    ['name', 'date', 'place', 'deadline', 'note'].forEach(k => { if (e[k]) pre[k] = e[k]; });
    if (e.target) pre.target = e.target;
    if (e.signup) pre.signup = e.signup;
    if (e.hybrid) pre.hybrid = true;
    if (e.capacity > 0) pre.capacity = e.capacity;
    if (f.mode === 'simple') { pre.adultFee = f.adultFee || 0; pre.childFee = f.childFee || 0; pre.feeSchedule = null; }
    else if (f.mode === 'tiers' && Array.isArray(f.tiers) && f.tiers.length) {
      pre.feeSchedule = { fhb: !!f.fhb, fhbLabel: f.fhbLabel || '', local: !!f.local, localLabel: f.localLabel || '', tiers: f.tiers.map(t => Object.assign({}, t)) };
    } else if (ev && ev.feeSchedule) { pre.feeSchedule = ev.feeSchedule; }
    const warnings = (res.warnings || []).slice();
    if (f.mode === 'tiers' && ev && ev.counts && ev.counts.households) warnings.push('申込済みの世帯があります。料金の区分を変えると、区分ごとの人数が合わなくなることがあります。');
    renderEventForm(ev, { prefill: pre, extracted: { file, warnings } });
    const card = document.getElementById('ev-ex'); if (card && card.scrollIntoView) card.scrollIntoView({ block: 'start' });
  };
}

// 行事を保存したあと、読み取った案内を資料として保存し、そのままAI下書きの画面へ
async function saveExtractedAsMaterial(file, eventName, eventId) {
  const up = await uploadMaterialFile(file, { title: eventName + 'のご案内', category: 'イベント', status: '公開', eventId: eventId || '' });
  if (!up.ok) { alert('行事は保存しましたが、案内を資料として保存できませんでした（' + (up.error || 'unknown') + '）。「資料の管理」から追加してください。'); return renderAdminEvents(); }
  try { const evs = await callApi('adminListEvents', {}); if (evs.ok) state.adminEvents = evs.events || []; } catch (e) { /* noop */ }
  const r3 = await callApi('adminListAllMaterials', {});
  const saved = r3.ok ? (r3.materials || []).find(x => x.id === up.id) : null;
  if (saved) { state.adminMaterials = r3.materials; return renderMaterialForm(saved, { justSaved: true, autoTranscribe: true, savedText: '行事と、案内の資料を保存しました' }); }
  renderAdminEvents();
}

// 区分別料金表の編集欄（行事の編集画面）
function feeScheduleRowsHtml(fs) {
  const n = fs.tiers.length;
  const fhbL = fs.fhbLabel || 'ファミリーホームB会員';
  const locL = fs.localLabel || '現地集合';
  const feeBox = (cls, label, v) => `
        <div><label style="margin-top:4px;">${escapeHtml(label)}</label>
        <input class="${cls}" type="number" inputmode="numeric" min="0" value="${v != null ? v : ''}"></div>`;
  return fs.tiers.map((t, i) => `
      <div class="card fs-row" data-i="${i}">
        <label style="margin-top:0;">区分 ${i + 1} の名前</label>
        <input class="fs-label" value="${escapeAttr(t.label || '')}" placeholder="例）里親・大人／中学生以下／委託中の子ども">
        <label class="check"><input type="checkbox" class="fs-adult" ${t.adult ? 'checked' : ''}> 大人として数える</label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:0 10px;align-items:end;">
          ${feeBox('fs-fee', (fs.fhb || fs.local) ? '通常の料金（円）' : '料金（円）', t.fee)}
          ${fs.fhb ? feeBox('fs-feeB', fhbL + '（円）', t.feeB) : ''}
          ${fs.local ? feeBox('fs-feeL', locL + '（円）', t.feeL) : ''}
          ${fs.fhb && fs.local ? feeBox('fs-feeBL', fhbL + '・' + locL + '（円）', t.feeBL) : ''}
        </div>
        <div class="actions" style="justify-content:flex-end;margin-top:6px;">
          <button class="chip fs-up" type="button" ${i === 0 ? 'disabled' : ''}>↑ 上へ</button>
          <button class="chip fs-del" type="button" ${n <= 1 ? 'disabled' : ''}>削除</button>
        </div>
      </div>`).join('');
}

// 画面の入力を fs に読み戻す（空欄の別料金は「通常と同じ」として扱う）
function readFeeScheduleEditor(fs) {
  const num = (el) => { if (!el) return undefined; const v = el.value.trim(); return v === '' ? undefined : Number(v); };
  fs.fhb = document.getElementById('fs-fhb').checked;
  fs.local = document.getElementById('fs-local').checked;
  fs.fhbLabel = document.getElementById('fs-fhb-label').value.trim();
  fs.localLabel = document.getElementById('fs-local-label').value.trim();
  document.querySelectorAll('#fs-rows .fs-row').forEach(row => {
    const t = fs.tiers[Number(row.dataset.i)];
    if (!t) return;
    t.label = row.querySelector('.fs-label').value.trim();
    t.adult = row.querySelector('.fs-adult').checked;
    const fee = num(row.querySelector('.fs-fee'));
    t.fee = fee === undefined ? 0 : fee;
    ['feeB', 'feeL', 'feeBL'].forEach(k => {
      const el = row.querySelector('.fs-' + k);
      if (el) { const v = num(el); if (v === undefined) delete t[k]; else t[k] = v; }
    });
  });
}

function wireFeeScheduleEditor(fs) {
  const draw = () => {
    document.getElementById('fs-rows').innerHTML = feeScheduleRowsHtml(fs);
    document.querySelectorAll('#fs-rows .fs-row').forEach(row => {
      const i = Number(row.dataset.i);
      row.querySelector('.fs-up').onclick = () => { readFeeScheduleEditor(fs); if (i > 0) { const t = fs.tiers.splice(i, 1)[0]; fs.tiers.splice(i - 1, 0, t); } draw(); };
      row.querySelector('.fs-del').onclick = () => {
        readFeeScheduleEditor(fs);
        if (fs.tiers.length <= 1) return;
        if (!confirm(`「${fs.tiers[i].label || '区分 ' + (i + 1)}」を消しますか？`)) return;
        fs.tiers.splice(i, 1); draw();
      };
    });
  };
  const toggle = (id, labelId) => {
    document.getElementById(id).onchange = (e) => {
      readFeeScheduleEditor(fs);
      document.getElementById(labelId).style.display = e.target.checked ? '' : 'none';
      draw();
    };
  };
  toggle('fs-fhb', 'fs-fhb-label');
  toggle('fs-local', 'fs-local-label');
  // 別料金の名前を変えたら、料金欄の見出しも変える
  ['fs-fhb-label', 'fs-local-label'].forEach(id => { document.getElementById(id).onchange = () => { readFeeScheduleEditor(fs); draw(); }; });
  document.getElementById('fs-add').onclick = () => {
    readFeeScheduleEditor(fs);
    if (fs.tiers.length >= 20) { alert('区分は20個までです。'); return; }
    fs.tiers.push({ label: '', adult: false, fee: 0 });
    draw();
    const rows = document.querySelectorAll('#fs-rows .fs-label');
    if (rows.length) rows[rows.length - 1].focus();
  };
  draw();
}

async function renderAdminRoster(eventId) {
  rememberAdmin('roster', eventId);
  $app.innerHTML = `<section class="screen"><h1>参加者一覧</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminEventRoster', { eventId });
  if (!res.ok) return renderActionError('参加者一覧', res.error);
  const prevView = (state.adminRoster && state.adminRoster.eventId === eventId) ? state.adminRoster.view : null;
  state.adminRoster = { eventId, event: res.event, rows: res.rows || [], view: prevView || { q: '', sortKey: 'ku', sortDir: 'asc' } };
  drawAdminRoster();
}

// state.adminRoster をもとに名簿を描画する（支払トグルの即時反映に使う）
function drawAdminRoster() {
  const { eventId, event, rows, view } = state.adminRoster;
  const isExternal = event.signup === 'external';
  const hasFee = rows.some(r => r.total > 0);

  // 回収集計（全件ベース。参加費が発生する行事のみ意味がある）
  let collected = 0, outstanding = 0, paidN = 0, unpaidN = 0;
  rows.forEach(r => {
    if (r.total <= 0) return;
    if (r.payStatus === '済') { collected += r.total; paidN++; }
    else { outstanding += r.total; unpaidN++; }
  });
  const summary = hasFee ? `
    <div class="card">
      <p><strong>参加費の回収</strong></p>
      <p>済：${paidN}世帯 ／ ${collected.toLocaleString()}円</p>
      <p>未：${unpaidN}世帯 ／ ${outstanding.toLocaleString()}円</p>
    </div>` : '';

  const isHybrid = !!event.hybrid;
  const cols = { ku: r => r.ku, rep: r => r.representativeName, mode: r => r.mode, adult: r => r.adultCount, child: r => r.childCount, total: r => r.total, pay: r => r.payStatus };
  const searchText = r => `${r.ku} ${r.representativeName} ${r.notes}`;
  const shown = applyTableView(rows, view, cols, searchText);

  const trs = shown.map((r) => `
    <tr>
      <td>${escapeHtml(r.ku)}</td><td>${escapeHtml(r.representativeName)}</td>
      ${isHybrid ? `<td>${escapeHtml(modeLabel(r.mode) || '—')}</td>` : ''}
      <td class="num">${r.adultCount}</td><td class="num">${r.childCount}</td>
      <td class="num">${r.total > 0 ? r.total.toLocaleString() : '—'}</td>
      <td>${r.total > 0
        ? (state.isGuest
            ? `<span class="st ${r.payStatus === '済' ? 'st-ok' : 'st-todo'}">${icon(r.payStatus === '済' ? 'check' : 'alert')}${r.payStatus === '済' ? '済' : '未'}</span>`
            : `<button class="chip ${r.payStatus === '済' ? 'on' : 'off'} pay-toggle" data-id="${escapeAttr(r.householdId)}">${r.payStatus === '済' ? '済' : '未'}</button>`)
        : '<span class="muted">—</span>'}</td>
      <td>${state.isGuest ? '' : (isExternal
        ? `<button class="chip" disabled title="外部申込みの行事のため編集できません">編集</button>`
        : `<button class="chip edit-att" data-id="${escapeAttr(r.householdId)}">編集</button>`)}</td>
    </tr>`).join('');

  $app.innerHTML = `
    <section class="screen wide">
      ${topBar('参加者一覧', '行事一覧')}
      <h1>${escapeHtml(event.name)}</h1>
      <p class="muted">${escapeHtml(event.date || '')} ／ ${rows.length}世帯${isHybrid ? `（会場 ${rows.filter(r => r.mode !== 'online').length}・オンライン ${rows.filter(r => r.mode === 'online').length}）` : ''}${view.q ? `（表示 ${shown.length}）` : ''}</p>
      ${summary}
      <div class="toolbar">
        <input class="search-input" id="tbl-search" type="search" placeholder="区・世帯代表者・特記で検索…" value="${escapeAttr(view.q)}">
      </div>
      ${shown.length ? `
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr>${sortTh('区', 'ku', view)}${sortTh('世帯代表者', 'rep', view)}${isHybrid ? sortTh('参加方法', 'mode', view) : ''}${sortTh('大人', 'adult', view)}${sortTh('子', 'child', view)}${sortTh('参加費', 'total', view)}${sortTh('支払', 'pay', view)}<th></th></tr></thead>
          <tbody>${trs}</tbody>
        </table></div>
        <p class="hint">見出しクリックで並べ替え。${state.isGuest ? '' : '「支払」の済/未はタップで切替。'}${hasFee ? '' : 'この行事は参加費が無料です。'}</p>
        <button class="btn primary" id="csv-btn" style="margin-top:8px;">CSVをダウンロード（全件）</button>
        <p class="hint">ダウンロードはPCのブラウザ推奨です。</p>
      ` : '<p class="muted">該当する回答がありません。</p>'}
      ${state.isGuest ? '' : (isExternal
        ? '<button class="btn" disabled style="margin-top:8px;">LINEなし世帯を代理で入力</button><p class="hint">外部申込みの行事のため、会は参加者を把握できません（案内のみ）。</p>'
        : '<button class="btn" id="proxy-btn" style="margin-top:8px;">LINEなし世帯を代理で入力</button>')}
      <button class="btn back" id="back-btn" style="margin-top:8px;">‹ 行事一覧</button>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminEvents;
  document.getElementById('back-btn').onclick = renderAdminEvents;
  const proxyBtn = document.getElementById('proxy-btn');
  if (proxyBtn) proxyBtn.onclick = () => renderProxyHouseholdPicker(eventId, event);
  wireTableControls(view, drawAdminRoster);

  document.querySelectorAll('button.pay-toggle').forEach(b => {
    b.onclick = async () => {
      const r = rows.find(x => x.householdId === b.dataset.id);
      const next = r.payStatus === '済' ? '未' : '済';
      b.disabled = true;
      const resp = await callApi('adminSetPayStatus', { eventId, householdId: r.householdId, payStatus: next });
      if (resp.ok) { r.payStatus = next; drawAdminRoster(); }
      else { alert('支払状況の更新に失敗しました：' + (resp.error || 'unknown')); b.disabled = false; }
    };
  });
  document.querySelectorAll('button.edit-att').forEach(b => {
    b.onclick = () => {
      const r = rows.find(x => x.householdId === b.dataset.id);
      renderProxyAttendanceForm(eventId, event, { householdId: r.householdId, label: `${r.ku} ${r.representativeName}` },
        { adultCount: r.adultCount, childCount: r.childCount, notes: r.notes, breakdown: r.breakdown, mode: r.mode });
    };
  });

  const csvBtn = document.getElementById('csv-btn');
  if (csvBtn) {
    csvBtn.onclick = () => {
      const fs = event.feeSchedule;
      const header = ['区', '世帯代表者', '世帯ID', '参加方法', '大人', '子ども', '参加費合計', '支払状況', '内訳', '特記事項', '回答日時'];
      const data = rows.map(r => [r.ku, r.representativeName, r.householdId, modeLabel(r.mode), r.adultCount, r.childCount, r.total, r.payStatus, breakdownText(r.breakdown, fs), r.notes, r.answeredAt]);
      downloadCsv(`roster_${eventId}.csv`, [header].concat(data));
    };
  }
}

// 内訳JSON を人が読める文字列にする（例: "FH / 大人・高校生2,小学生1"）
function breakdownText(breakdown, feeSchedule) {
  if (!breakdown || !breakdown.counts) return '';
  const labels = {};
  if (feeSchedule && Array.isArray(feeSchedule.tiers)) {
    feeSchedule.tiers.forEach(t => { labels[t.key] = t.label; });
  }
  const parts = Object.keys(breakdown.counts)
    .filter(k => breakdown.counts[k] > 0)
    .map(k => `${labels[k] || k}${breakdown.counts[k]}`);
  const tags = [breakdown.isFHB ? 'FH' : '', breakdown.isLocal ? '現地' : ''].filter(Boolean).join('/');
  return (tags ? tags + ' / ' : '') + parts.join('，');
}

// ===== 画面: Q&Aボットのログ =====
const BOT_STATUS_LABELS = { answered: '回答済み', not_member: '未登録', soft_launch_blocked: '準備中(非公開)', error: 'エラー', undelivered: '未達(要フォロー)', handoff: '事務局対応' };
function botStatusBadge(status) {
  const kindMap = { answered: 'ok', not_member: 'hold', soft_launch_blocked: 'off', error: 'danger', undelivered: 'danger', handoff: 'hold' };
  return statusBadge(kindMap[status] || 'off', BOT_STATUS_LABELS[status] || status || '');
}

async function renderAdminBotLog() {
  rememberAdmin('botlog');
  $app.innerHTML = `<section class="screen"><h1>Q&Aボットのログ</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminBotLog', { limit: 200 });
  if (!res.ok) return renderActionError('Q&Aボットのログ', res.error);
  state.adminBotLog = res.rows || [];
  const v = state.botLogView;
  const controls = listControlsHtml({
    view: v,
    placeholder: '質問・回答・質問者で検索…',
    filters: [
      { key: 'all', label: 'すべて' },
      { key: 'handoff', label: '事務局対応' },
      { key: 'undelivered', label: '未達' },
      { key: 'answered', label: '回答済み' },
      { key: 'soft_launch_blocked', label: '準備中扱い' },
      { key: 'not_member', label: '未登録' },
      { key: 'error', label: 'エラー' },
    ],
    sorts: [
      { key: 'date', label: '新しい順' },
      { key: 'date-asc', label: '古い順' },
    ],
  });
  $app.innerHTML = `
    <section class="screen">
      ${topBar('Q&Aボットのログ', '管理メニュー')}
      <h1>${icon('bell')} Q&Aボットのログ</h1>
      <p class="muted">質問・回答は省略せず全文表示しています。誤った回答が無いか確認する際にお使いください。</p>
      ${controls}
      <div id="botlog-list"></div>
      <button class="btn primary" id="csv-btn" style="margin-top:8px;">CSVをダウンロード（全件）</button>
      <button class="btn back" id="back-btn" style="margin-top:8px;">‹ 管理メニュー</button>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminHome;
  document.getElementById('back-btn').onclick = renderAdminHome;
  wireListControls({ view: v, onChange: paintAdminBotLog });
  document.getElementById('csv-btn').onclick = () => {
    const header = ['日時', '質問者', 'LINEユーザーID', '質問', '回答', '状態'];
    const data = (state.adminBotLog || []).map(r => [r.created_at, botLogWho(r), r.line_user_id, r.question, r.answer, BOT_STATUS_LABELS[r.status] || r.status]);
    downloadCsv('bot_log.csv', [header].concat(data));
  };
  paintAdminBotLog();
}

// 質問者の表示名（会員なら「区 氏名（立場）」、未登録なら明示）
function botLogWho(r) {
  if (!r.member_name) return '未登録の方';
  const role = (r.member_role && r.member_role !== '世帯代表者') ? `（${r.member_role}）` : '';
  return `${r.ku ? r.ku + ' ' : ''}${r.member_name}${role}`;
}

function paintAdminBotLog() {
  const v = state.botLogView;
  let list = (state.adminBotLog || []).filter(r => {
    if (v.filter !== 'all' && r.status !== v.filter) return false;
    return matchQuery(v.q, `${r.question} ${r.answer} ${botLogWho(r)}`);
  });
  list = list.slice().sort((a, b) => {
    const c = (a.created_at || '').localeCompare(b.created_at || '');
    return v.sort === 'date-asc' ? c : -c;
  });
  const el = document.getElementById('botlog-list');
  if (!el) return;
  el.innerHTML = list.length ? list.map(botLogCard).join('') : '<p class="muted">該当する記録がありません。</p>';
  document.querySelectorAll('button.bot-reply-btn').forEach(b => {
    b.onclick = () => {
      const row = (state.adminBotLog || []).find(x => String(x.id) === b.dataset.id);
      if (row) renderBotLogReply(row);
    };
  });
}

function botLogCard(r) {
  const replied = r.replied_at ? `
    <div class="card ok" style="margin-top:6px;">
      <p class="muted">事務局からの回答済み（${escapeHtml(r.replied_at)}）</p>
      <p style="white-space:pre-wrap;">${escapeHtml(r.reply_text || '')}</p>
    </div>` : '';
  return `
    <div class="card">
      <p>${botStatusBadge(r.status)} <span class="muted">${escapeHtml(r.created_at || '')}</span></p>
      <p class="muted">質問者: ${escapeHtml(botLogWho(r))}</p>
      <p><strong>Q. ${escapeHtml(r.question || '')}</strong></p>
      <p style="white-space:pre-wrap;">${r.answer ? escapeHtml(r.answer) : '<span class="muted">（回答なし）</span>'}</p>
      ${replied}
      <button class="btn primary bot-reply-btn" data-id="${escapeAttr(r.id)}" style="margin-top:8px;">${r.replied_at ? '追記して回答し直す' : '事務局から回答する'}</button>
    </div>`;
}

// クリップボードへコピー（Clipboard API不可の環境向けにexecCommandへフォールバック）
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* フォールバックへ */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

// 理事に確認してもらう用に「質問＋Botの回答＋事務局の回答案」をひとまとめにした文面
function botLogConfirmText(r, draft) {
  const lines = [
    'こんな質問がBotに来ました。この回答でよいか確認をお願いします。',
    '',
    `質問者：${botLogWho(r)}`,
    `Q. ${r.question || ''}`,
    `Botの回答：${r.answer || '（回答なし）'}`,
    '',
    '事務局からの回答案：',
    draft ? draft : '（まだ作成していません）',
  ];
  return lines.join('\n');
}

// Botの回答が不十分だった質問に、事務局から個別に補足回答を送る画面
async function renderBotLogReply(r) {
  rememberAdmin('botlog');
  $app.innerHTML = `
    <section class="screen">
      ${topBar('回答を送る', 'Q&Aボットのログ')}
      <h1>${icon('bell')} 回答を送る</h1>
      <div class="card">
        <p class="muted">質問者: ${escapeHtml(botLogWho(r))}</p>
        <p><strong>Q. ${escapeHtml(r.question || '')}</strong></p>
        <p class="muted" style="white-space:pre-wrap;">Botの回答：${r.answer ? escapeHtml(r.answer) : '（回答なし）'}</p>
      </div>
      ${r.replied_at ? `
      <div class="card ok">
        <p class="muted">前回送った回答（${escapeHtml(r.replied_at)}）</p>
        <p style="white-space:pre-wrap;">${escapeHtml(r.reply_text || '')}</p>
      </div>` : ''}
      <label>この方のLINEに個別に送る回答文 <span class="req">*</span></label>
      <textarea id="reply-text" rows="8" style="width:100%;box-sizing:border-box;"></textarea>
      <p class="hint">送信すると、この方のトークに事務局からのメッセージとして届きます（無料配信枠を1通消費。友だち解除・非友だちの場合は届きません）。</p>
      <div class="actions">
        <button class="btn" id="copy-btn" type="button">質問＋回答案をコピー（理事に確認用）</button>
      </div>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ Q&Aボットのログ</button>
        <button class="btn primary" id="send-btn">この内容で送る</button>
      </div>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminBotLog;
  document.getElementById('back-btn').onclick = renderAdminBotLog;
  document.getElementById('copy-btn').onclick = async () => {
    const draft = document.getElementById('reply-text').value.trim();
    const btn = document.getElementById('copy-btn');
    const done = await copyToClipboard(botLogConfirmText(r, draft));
    btn.textContent = done ? 'コピーしました！理事のトーク等に貼り付けてください' : 'コピーできませんでした';
    setTimeout(() => { btn.textContent = '質問＋回答案をコピー（理事に確認用）'; }, 3000);
  };
  document.getElementById('send-btn').onclick = async () => {
    const text = document.getElementById('reply-text').value.trim();
    if (!text) { alert('回答文を入力してください。'); return; }
    if (!confirm(`${botLogWho(r)} さんのLINEに個別にメッセージを送ります。よろしいですか？`)) return;
    const btn = document.getElementById('send-btn');
    btn.disabled = true; btn.textContent = '送信中...';
    const res = await callApi('adminBotLogReply', { id: r.id, text });
    if (res.ok && res.sent) {
      alert('送信しました。');
      renderAdminBotLog();
    } else {
      const msg = !res.ok ? (res.error || 'unknown') : '送信できませんでした（友だち解除、または非友だちの可能性があります）。';
      alert('送信に失敗しました：' + msg);
      btn.disabled = false; btn.textContent = 'この内容で送る';
    }
  };
}

// 代理入力：世帯を選ぶ → 出欠フォーム
async function renderProxyHouseholdPicker(eventId, event) {
  $app.innerHTML = `<section class="screen"><h1>代理入力</h1><p>世帯を読み込み中...</p></section>`;
  const res = await callApi('adminListHouseholds', {});
  if (!res.ok) return renderActionError('代理入力', res.error);
  const hs = (res.households || []).filter(h => h.status === '有効');
  const cards = hs.map(h => `
    <button class="card-btn pick-h" data-id="${escapeAttr(h.householdId)}" data-label="${escapeAttr(h.ku + ' ' + h.representativeName)}">
      <strong>${escapeHtml(h.ku)} ${escapeHtml(h.representativeName)}</strong>
      <span>${escapeHtml(h.householdId)}${h.fosterType ? '・' + escapeHtml(h.fosterType) : ''}</span>
    </button>`).join('');
  $app.innerHTML = `
    <section class="screen">
      ${topBar('代理入力する世帯', '参加者一覧')}
      <h1>代理入力する世帯</h1>
      <p class="muted">${escapeHtml(event.name)}</p>
      <p class="hint">LINEで回答できない世帯の出欠を、運営が代わりに入力します。締切後でも入力できます。</p>
      ${hs.length ? cards : '<p class="muted">世帯がありません。</p>'}
      <button class="btn back" id="back-btn" style="margin-top:16px;">‹ 参加者一覧</button>
    </section>
  `;
  document.getElementById('topback').onclick = () => renderAdminRoster(eventId);
  document.getElementById('back-btn').onclick = () => renderAdminRoster(eventId);
  document.querySelectorAll('button.pick-h').forEach(b => {
    b.onclick = () => renderProxyAttendanceForm(eventId, event,
      { householdId: b.dataset.id, label: b.dataset.label }, {});
  });
}

function renderProxyAttendanceForm(eventId, event, hh, cur) {
  cur = cur || {};
  // 料金計算用の ev（多段階/2区分の両対応）
  const ev = {
    eventId: eventId, name: event.name,
    feeSchedule: event.feeSchedule || null,
    adultFee: event.adultFee || 0, childFee: event.childFee || 0,
    hybrid: !!event.hybrid,
  };
  $app.innerHTML = `
    <section class="screen">
      <h1>代理で出欠を入力</h1>
      <div class="card">
        <p><strong>${escapeHtml(event.name)}</strong></p>
        <p class="muted">${escapeHtml(hh.label)}</p>
      </div>
      ${modeFormBody(ev, cur)}
      ${feeFormBody(ev, cur)}
      <label>特記事項（任意）</label>
      <input id="notes" type="text" value="${escapeAttr(cur.notes)}">
      <p class="hint">支払状況は名簿側で管理します。</p>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">この内容で登録</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = () => renderAdminRoster(eventId);
  wireFeeInputs(ev);
  document.getElementById('submit-btn').onclick = async () => {
    const payload = readAttendancePayload(ev);
    if (!payload) return;
    payload.householdId = hh.householdId;
    const res = await callApi('adminSubmitAttendance', payload);
    if (res.ok) { renderAdminRoster(eventId); }
    else { alert('登録に失敗しました：' + (res.error || 'unknown')); }
  };
}

async function renderAdminHouseholds() {
  rememberAdmin('members');
  $app.innerHTML = `<section class="screen"><h1>会員名簿</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminListHouseholds', {});
  if (!res.ok) return renderActionError('会員名簿', res.error);
  const hs = res.households || [];
  // 1会員=1行に展開。世帯情報を各行に持たせる（検索・並べ替え用）。
  const rows = [];
  hs.forEach((h) => {
    const ms = (h.members && h.members.length) ? h.members : [null];
    ms.forEach((m, mi) => rows.push({
      householdId: h.householdId, ku: h.ku || '', rep: h.representativeName || '',
      foster: h.fosterType || '', fee: h.feeStatus || '',
      name: m ? m.name : '', role: m ? m.role : '', status: m ? m.status : '',
      m: m, isRep: mi === 0,
    }));
  });
  const prevView = state.adminMembers && state.adminMembers.view;
  state.adminMembers = { rows, hs, pendingCount: res.pendingCount || 0, view: prevView || { q: '', sortKey: 'ku', sortDir: 'asc' } };
  drawAdminMembers();
}

function drawAdminMembers() {
  const { rows, hs, view, pendingCount } = state.adminMembers;
  const cols = { ku: r => r.ku, rep: r => r.rep, name: r => r.name, role: r => r.role, foster: r => r.foster, fee: r => r.fee, status: r => r.status };
  const searchText = r => `${r.ku} ${r.rep} ${r.name} ${r.role} ${r.foster} ${r.householdId}`;
  const shown = applyTableView(rows, view, cols, searchText);
  const memberCount = rows.filter(r => r.m).length;

  const officerSelect = (m) => `<select class="officer-select" data-uid="${escapeAttr(m.lineUserId)}" style="margin-top:4px;width:auto;padding:2px 6px;font-size:0.8rem;">${OFFICER_TITLES.map(t => `<option value="${escapeAttr(t)}" ${(m.officerTitle || '') === t ? 'selected' : ''}>${t ? escapeHtml(t) : '（役職なし）'}</option>`).join('')}</select>`;
  const adminCell = (m) => {
    const isLine = m.lineUserId && String(m.lineUserId).indexOf('U') === 0;
    const titleSel = (m.isAdmin && !state.isGuest) ? `<br>${officerSelect(m)}` : '';
    if (m.isFixedAdmin) return `<span class="chip on" style="pointer-events:none;">固定</span>${titleSel}`;
    if (state.isGuest) return m.isAdmin ? `<span class="muted">管理者${m.officerTitle ? '・' + escapeHtml(m.officerTitle) : ''}</span>` : '<span class="muted">—</span>';
    if (isLine) return `<button class="chip ${m.isAdmin ? 'on' : ''} admin-toggle" data-uid="${escapeAttr(m.lineUserId)}" data-on="${m.isAdmin ? '1' : '0'}" data-name="${escapeAttr(m.name)}">${m.isAdmin ? '管理者' : '管理者にする'}</button>${titleSel}`;
    return '<span class="muted">—</span>';
  };
  const statusCell = (r) => {
    if (!r.m) return '';
    if (r.status === '承認待ち') {
      if (state.isGuest) return statusBadge('hold', '承認待ち');
      return `<span style="white-space:nowrap;">承認待ち<br><button class="chip on approve-btn" data-uid="${escapeAttr(r.m.lineUserId)}" data-name="${escapeAttr(r.name)}">承認</button> <button class="chip off reject-btn" data-uid="${escapeAttr(r.m.lineUserId)}" data-name="${escapeAttr(r.name)}">却下</button></span>`;
    }
    return r.status !== '有効' ? '<span class="muted">' + escapeHtml(r.status) + '</span>' : '有効';
  };
  // スマホでは表の右端の承認ボタンに気づきにくいので、承認待ちだけ上にカードで出す
  const pendingCards = state.isGuest ? '' : rows.filter(r => r.m && r.status === '承認待ち').map(r => `
      <div class="card alert-card">
        <p><strong>${escapeHtml(r.name)}</strong> さん（${escapeHtml(r.role)}）</p>
        <p class="muted">${escapeHtml(r.ku)}・${escapeHtml(r.rep)} さんの世帯${r.foster ? '・' + escapeHtml(r.foster) : ''}</p>
        <div class="actions"><button class="btn reject-btn" data-uid="${escapeAttr(r.m.lineUserId)}" data-name="${escapeAttr(r.name)}">却下</button><button class="btn primary approve-btn" data-uid="${escapeAttr(r.m.lineUserId)}" data-name="${escapeAttr(r.name)}">承認する</button></div>
      </div>`).join('');
  const trOf = (r) => `<tr>
      <td>${escapeHtml(r.ku)}</td>
      <td>${escapeHtml(r.rep)}</td>
      <td>${r.m ? escapeHtml(r.name) : '<span class="muted">（会員なし）</span>'}</td>
      <td>${escapeHtml(r.role)}</td>
      <td>${escapeHtml(r.foster)}</td>
      <td>${r.m ? '<span class="muted">準備中</span>' : ''}</td>
      <td>${statusCell(r)}</td>
      <td>${r.m ? adminCell(r.m) : ''}</td>
      <td>${(r.isRep && !state.isGuest) ? `<button class="chip add-member" data-hid="${escapeAttr(r.householdId)}" data-label="${escapeAttr(r.ku + ' ' + r.rep)}">＋家族</button>` : ''}</td>
    </tr>`;

  $app.innerHTML = `
    <section class="screen wide">
      ${topBar('会員名簿', '管理メニュー')}
      <h1>会員名簿</h1>
      <p class="muted">${hs.length}世帯・${memberCount}名${pendingCount ? ` ／ <strong style="color:var(--hold-ink);">承認待ち ${pendingCount}件</strong>` : ''}${view.q ? `（表示 ${shown.length}行）` : ''}</p>
      ${pendingCards ? `<h2 class="sub">承認待ち</h2>${pendingCards}<h2 class="sub">名簿</h2>` : ''}
      <div class="toolbar">
        <input class="search-input" id="tbl-search" type="search" placeholder="区・氏名・里親種別などで検索…" value="${escapeAttr(view.q)}">
        ${state.isGuest ? '' : '<button class="btn" id="new-h-btn" style="flex:0 0 auto;">＋ LINEなし世帯を登録</button>'}
      </div>
      ${shown.length ? `
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr>
            ${sortTh('区', 'ku', view)}${sortTh('世帯代表者', 'rep', view)}${sortTh('氏名', 'name', view)}${sortTh('立場', 'role', view)}${sortTh('里親種別', 'foster', view)}${sortTh('会費', 'fee', view)}${sortTh('状態', 'status', view)}<th>管理者／役員</th><th>操作</th>
          </tr></thead>
          <tbody>${shown.map(trOf).join('')}</tbody>
        </table></div>
        <button class="btn primary" id="csv-btn" style="margin-top:8px;">CSVをダウンロード（個人単位・全件）</button>
        <p class="hint">見出しをクリックで並べ替え。検索ボックスで絞り込み。PC推奨・表は横スクロール可。</p>
      ` : '<p class="muted">該当する会員がいません。</p>'}
      <button class="btn back" id="back-btn" style="margin-top:8px;">‹ 管理メニュー</button>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminHome;
  document.getElementById('back-btn').onclick = renderAdminHome;
  const newHBtn = document.getElementById('new-h-btn');
  if (newHBtn) newHBtn.onclick = renderProxyNewHousehold;
  wireTableControls(view, drawAdminMembers);
  document.querySelectorAll('button.add-member').forEach(b => {
    b.onclick = () => renderProxyAddMember({ householdId: b.dataset.hid, label: b.dataset.label });
  });
  document.querySelectorAll('button.admin-toggle').forEach(b => {
    b.onclick = async () => {
      const make = b.dataset.on !== '1';
      const msg = make
        ? `${b.dataset.name} さんに管理者権限を付与します。\n会員名簿・電話番号・CSVなど、すべての会員情報を閲覧できるようになります。よろしいですか？`
        : `${b.dataset.name} さんの管理者権限を解除します。よろしいですか？`;
      if (!confirm(msg)) return;
      b.disabled = true;
      const resp = await callApi('adminSetAdmin', { targetUserId: b.dataset.uid, makeAdmin: make });
      if (resp.ok) { renderAdminHouseholds(); }
      else { alert('変更に失敗しました：' + (resp.error || 'unknown')); b.disabled = false; }
    };
  });
  document.querySelectorAll('select.officer-select').forEach(sel => {
    sel.onchange = async () => {
      sel.disabled = true;
      const resp = await callApi('adminSetOfficerTitle', { targetUserId: sel.dataset.uid, officerTitle: sel.value });
      if (!resp.ok) { alert('役職の更新に失敗しました：' + (resp.error || 'unknown')); }
      renderAdminHouseholds();
    };
  });
  document.querySelectorAll('button.approve-btn').forEach(b => {
    b.onclick = async () => {
      if (!confirm(`${b.dataset.name} さんを承認します（利用開始）。ご本人のLINEに承認のお知らせが届きます。よろしいですか？`)) return;
      b.disabled = true;
      const resp = await callApi('adminApproveMember', { targetUserId: b.dataset.uid, approve: true });
      if (resp.ok) {
        // 通知が届かない相手（公式アカウントを友だち追加していない等）は運営が気づけるように伝える
        if (!resp.notified) alert(`${b.dataset.name} さんを承認しました。\n\nただし、LINEでのお知らせは届きませんでした（公式アカウントを友だち追加されていない可能性があります）。必要でしたら個別にご連絡ください。`);
        renderAdminHouseholds();
      }
      else { alert('承認に失敗しました：' + (resp.error || 'unknown')); b.disabled = false; }
    };
  });
  document.querySelectorAll('button.reject-btn').forEach(b => {
    b.onclick = async () => {
      if (!confirm(`${b.dataset.name} さんの登録を却下します。よろしいですか？`)) return;
      b.disabled = true;
      const resp = await callApi('adminApproveMember', { targetUserId: b.dataset.uid, approve: false });
      if (resp.ok) { renderAdminHouseholds(); }
      else { alert('却下に失敗しました：' + (resp.error || 'unknown')); b.disabled = false; }
    };
  });
  const csvBtn = document.getElementById('csv-btn');
  if (csvBtn) {
    csvBtn.onclick = () => {
      const header = ['世帯ID', '区', '世帯代表者', '電話', '里親種別', '会費納付', '氏名', '立場', '状態'];
      const data = [];
      hs.forEach(h => (h.members || []).forEach(m => data.push([h.householdId, h.ku, h.representativeName, h.phone, h.fosterType, h.feeStatus, m.name, m.role, m.status])));
      downloadCsv('members.csv', [header].concat(data));
    };
  }
}

// 代理：LINEなし世帯の新規登録（世帯＋世帯代表者）
function renderProxyNewHousehold() {
  $app.innerHTML = `
    <section class="screen">
      <h1>LINEなし世帯の登録</h1>
      <p class="hint">紙で受け付けた、LINEを使わない世帯を運営が登録します。</p>
      <label>世帯代表者のお名前 <span class="req">*</span></label>
      <div class="row">
        <input id="lastName" placeholder="姓">
        <input id="firstName" placeholder="名">
      </div>
      <label>お住まいの区 <span class="req">*</span></label>
      <select id="ku">
        <option value="">選択してください</option>
        ${KU_OPTIONS.map(k => `<option value="${k}">${k}</option>`).join('')}
      </select>
      <label>ご連絡先電話番号</label>
      <input id="phone" type="tel" placeholder="048-xxx-xxxx">
      <label>里親種別 <span class="req">*</span></label>
      <div class="radios">
        ${FOSTER_TYPES.map(f => `<label class="radio"><input type="radio" name="fosterType" value="${f}"> ${f}</label>`).join('')}
      </div>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">登録</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderAdminHouseholds;
  document.getElementById('submit-btn').onclick = async () => {
    const lastName = document.getElementById('lastName').value.trim();
    const firstName = document.getElementById('firstName').value.trim();
    const ku = document.getElementById('ku').value;
    const phone = document.getElementById('phone').value.trim();
    const ftEl = document.querySelector('input[name="fosterType"]:checked');
    const fosterType = ftEl ? ftEl.value : '';
    if (!lastName || !firstName || !ku || !fosterType) {
      alert('代表者氏名・区・里親種別は必須です。');
      return;
    }
    const fullName = `${lastName} ${firstName}`;
    const res = await callApi('adminRegisterHousehold', {
      household: { representativeName: fullName, ku, phone, fosterType },
      member: { name: fullName },
    });
    if (res.ok) { renderAdminHouseholds(); }
    else if (res.error === 'duplicate_household') {
      alert('同じ区・代表者名の世帯が既に登録されています（' + (res.existing ? res.existing.householdId : '') + '）。');
    } else { alert('登録に失敗しました：' + (res.error || 'unknown')); }
  };
}

// 代理：既存世帯にLINEなし家族を追加
function renderProxyAddMember(hh) {
  $app.innerHTML = `
    <section class="screen">
      <h1>家族を追加（LINEなし）</h1>
      <div class="card"><p>${escapeHtml(hh.label)} さんの世帯</p></div>
      <label>世帯内でのお立場 <span class="req">*</span></label>
      <div class="radios">
        ${JOIN_ROLES.map(r => `<label class="radio"><input type="radio" name="role" value="${r}"> ${r}</label>`).join('')}
      </div>
      <label>お名前 <span class="req">*</span></label>
      <div class="row">
        <input id="lastName" placeholder="姓">
        <input id="firstName" placeholder="名">
      </div>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">追加</button>
      </div>
    </section>
  `;
  document.getElementById('back-btn').onclick = renderAdminHouseholds;
  document.getElementById('submit-btn').onclick = async () => {
    const roleEl = document.querySelector('input[name="role"]:checked');
    const role = roleEl ? roleEl.value : '';
    const lastName = document.getElementById('lastName').value.trim();
    const firstName = document.getElementById('firstName').value.trim();
    if (!role || !lastName || !firstName) {
      alert('立場と氏名は必須です。');
      return;
    }
    const res = await callApi('adminAddMember', { householdId: hh.householdId, role, name: `${lastName} ${firstName}` });
    if (res.ok) { renderAdminHouseholds(); }
    else { alert('追加に失敗しました：' + (res.error || 'unknown')); }
  };
}

// ===== 管理: 会費の管理 =====
async function renderAdminFees() {
  document.body.classList.add('lean');
  // 会費は当会に留保（児相との共同利用の範囲外）。ゲストは開けない。
  if (state.isGuest) return renderActionError('会費の管理', 'この画面は当会（里親会）専用です。');
  rememberAdmin('fees');
  $app.innerHTML = `<section class="screen"><h1>会費の管理</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminListHouseholds', {});
  if (!res.ok) return renderActionError('会費の管理', res.error);
  const prevView = state.adminFees && state.adminFees.view;
  state.adminFees = {
    fiscalYear: res.fiscalYear,
    households: (res.households || []).filter(h => h.status === '有効'),
    unpaidOnly: state.adminFees ? state.adminFees.unpaidOnly : false,
    view: prevView || { q: '', sortKey: 'ku', sortDir: 'asc' },
  };
  drawAdminFees();
}

function drawAdminFees() {
  const { fiscalYear, households, unpaidOnly, view } = state.adminFees;
  const paidN = households.filter(h => h.feePaid).length;
  const unpaidN = households.length - paidN;
  const base = unpaidOnly ? households.filter(h => !h.feePaid) : households;
  const cols = { ku: h => h.ku, rep: h => h.representativeName, id: h => h.householdId, fee: h => (h.feePaid ? 1 : 0) };
  const searchText = h => `${h.ku} ${h.representativeName} ${h.householdId}`;
  const list = applyTableView(base, view, cols, searchText);

  const tr = (h) => `
    <tr>
      <td>${escapeHtml(h.ku)}</td>
      <td>${escapeHtml(h.representativeName)}</td>
      <td>${escapeHtml(h.householdId)}</td>
      <td><button class="chip ${h.feePaid ? 'on' : 'off'} fee-toggle" data-id="${escapeAttr(h.householdId)}">${h.feePaid ? '納付済' : '未納'}</button></td>
    </tr>`;

  $app.innerHTML = `
    <section class="screen wide">
      ${topBar('会費の管理', '管理メニュー')}
      <h1>会費の管理</h1>
      <div class="card">
        <p><strong>${fiscalYear}年度</strong></p>
        <p>納付済：${paidN}世帯 ／ 未納：${unpaidN}世帯（計 ${households.length}世帯）</p>
      </div>
      <div class="toolbar">
        <input class="search-input" id="tbl-search" type="search" placeholder="区・世帯代表者で検索…" value="${escapeAttr(view.q)}">
        <label class="check" style="margin-top:0;"><input type="checkbox" id="unpaid-only" ${unpaidOnly ? 'checked' : ''}> 未納のみ</label>
      </div>
      ${list.length ? `
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr>${sortTh('区', 'ku', view)}${sortTh('世帯代表者', 'rep', view)}${sortTh('世帯ID', 'id', view)}${sortTh(fiscalYear + '年度会費', 'fee', view)}</tr></thead>
          <tbody>${list.map(tr).join('')}</tbody>
        </table></div>` : '<p class="muted">該当する世帯はありません。</p>'}
      <button class="btn primary" id="csv-btn" style="margin-top:8px;">未納一覧をCSVで出力</button>
      <p class="hint">見出しクリックで並べ替え。「納付済 / 未納」はタップで切替（${fiscalYear}年度分）。PC推奨・横スクロール可。</p>
      <button class="btn back" id="back-btn" style="margin-top:8px;">‹ 管理メニュー</button>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminHome;
  document.getElementById('back-btn').onclick = renderAdminHome;
  wireTableControls(view, drawAdminFees);
  document.getElementById('unpaid-only').onchange = (e) => {
    state.adminFees.unpaidOnly = e.target.checked;
    drawAdminFees();
  };
  document.getElementById('csv-btn').onclick = () => {
    const header = ['世帯ID', '区', '世帯代表者', `${fiscalYear}年度会費`];
    const data = households.filter(h => !h.feePaid).map(h => [h.householdId, h.ku, h.representativeName, '未納']);
    downloadCsv(`fees_unpaid_${fiscalYear}.csv`, [header].concat(data));
  };
  document.querySelectorAll('button.fee-toggle').forEach(b => {
    b.onclick = async () => {
      const h = households.find(x => x.householdId === b.dataset.id);
      const next = !h.feePaid;
      b.disabled = true;
      const resp = await callApi('adminSetFeeStatus', { householdId: h.householdId, paid: next });
      if (resp.ok) { h.feePaid = next; h.feeStatus = resp.feeStatus; drawAdminFees(); }
      else { alert('会費の更新に失敗しました：' + (resp.error || 'unknown')); b.disabled = false; }
    };
  });
}

// ===== 管理: 資料の管理 =====
async function renderAdminMaterials() {
  document.body.classList.add('lean');
  rememberAdmin('materials');
  $app.innerHTML = `<section class="screen"><h1>資料の管理</h1><p>読み込み中...</p></section>`;
  const res = await callApi('adminListAllMaterials', {});
  if (!res.ok) return renderActionError('資料の管理', res.error);
  state.adminMaterials = res.materials || [];
  // 「関連する行事」選択肢のために行事一覧も読む（失敗しても資料管理は動く）
  try { const ev = await callApi('adminListEvents', {}); if (ev.ok) state.adminEvents = ev.events || []; } catch (e) { /* noop */ }
  drawAdminMaterials();
}

function materialCard(m) {
  const isPub = m.status === '公開';
  return `
    <div class="card${isPub ? '' : ' warn'}">
      <p><strong>${escapeHtml(m.title)}</strong>${isNewMaterial(m) ? newBadge() : ''}</p>
      <p>${categoryChip(m.category)} <span class="muted">${m.isFile ? '📎アップロード' : 'リンク'}・${escapeHtml(m.publishedAt || '')}</span>${m.eventName ? ` <span class="muted">／🔗 ${escapeHtml(m.eventName)}</span>` : ''}</p>
      <p class="muted" style="word-break:break-all;">${m.isFile ? '（Cloudflareに保管・認証配信）' : escapeHtml(m.url)}${m.isFile ? (m.hasBodyText ? '　🔎本文あり' : '　<span title="文字起こしがまだです">🔎本文なし</span>') : ''}</p>
      <div class="actions" style="margin-top:6px;">
        <button class="chip ${isPub ? 'on' : 'off'} mat-toggle" data-id="${escapeAttr(m.id)}">${icon(isPub ? 'check' : 'ban')}${isPub ? '公開中' : '非公開'}</button>
        <button class="chip mat-edit" data-id="${escapeAttr(m.id)}">${icon('edit')}編集</button>
        ${state.isGuest ? '' : `<button class="chip mat-notify" data-id="${escapeAttr(m.id)}">${icon('send')}LINEにて通知</button>`}
      </div>
    </div>`;
}

function drawAdminMaterials() {
  const v = state.matView;
  const controls = listControlsHtml({
    view: v,
    placeholder: 'タイトル・カテゴリで検索…',
    filters: [
      { key: 'all', label: 'すべて' },
      { key: 'pub', label: '公開のみ' },
      { key: 'hidden', label: '非公開のみ' },
      { key: 'file', label: 'ファイル' },
      { key: 'link', label: 'リンク' },
    ],
    sorts: [
      { key: 'date', label: '公開日が新しい順' },
      { key: 'title', label: 'タイトル順' },
      { key: 'cat', label: 'カテゴリ順' },
    ],
  });
  $app.innerHTML = `
    <section class="screen">
      ${topBar('資料の管理', '管理メニュー')}
      <h1>${icon('book')} 資料の管理</h1>
      <p class="hint">「資料を追加」で<strong>ファイルをアップロード</strong>（承認会員のみ閲覧）するか、共有<strong>URL</strong>を登録できます。</p>
      <button class="btn" id="new-btn">${icon('plus')} 資料を追加</button>
      ${controls}
      <div id="mat-list"></div>
      <button class="btn back" id="back-btn" style="margin-top:8px;">‹ 管理メニュー</button>
    </section>
  `;
  document.getElementById('topback').onclick = renderAdminHome;
  document.getElementById('back-btn').onclick = renderAdminHome;
  document.getElementById('new-btn').onclick = () => renderMaterialForm(null);
  wireListControls({ view: v, onChange: paintAdminMaterials });
  paintAdminMaterials();
}

function paintAdminMaterials() {
  const v = state.matView;
  let list = (state.adminMaterials || []).filter(m => {
    if (v.filter === 'pub' && m.status !== '公開') return false;
    if (v.filter === 'hidden' && m.status !== '非公開') return false;
    if (v.filter === 'file' && !m.isFile) return false;
    if (v.filter === 'link' && m.isFile) return false;
    return matchQuery(v.q, (m.title || '') + ' ' + (m.category || ''));
  });
  list.sort((a, b) => {
    if (v.sort === 'title') return (a.title || '').localeCompare(b.title || '', 'ja');
    if (v.sort === 'cat') return (a.category || '').localeCompare(b.category || '', 'ja') || (a.title || '').localeCompare(b.title || '', 'ja');
    return (b.publishedAt || '').localeCompare(a.publishedAt || ''); // 公開日の新しい順
  });
  const el = document.getElementById('mat-list');
  if (!el) return;
  el.innerHTML = list.length ? list.map(materialCard).join('') : '<p class="muted">該当する資料がありません。</p>';
  const byId = (id) => (state.adminMaterials || []).find(m => m.id === id);
  el.querySelectorAll('button.mat-edit').forEach(b => { b.onclick = () => renderMaterialForm(byId(b.dataset.id)); });
  el.querySelectorAll('button.mat-notify').forEach(b => {
    b.onclick = () => {
      const m = byId(b.dataset.id);
      // 資料ごとに登録した文面があればそれを既定文に、なければ雛形を使う（どちらも送信前に自由に編集できる）
      const text = (m && m.noticeText && m.noticeText.trim()) ? m.noticeText : defaultMaterialNoticeText(m);
      renderBroadcastCompose({ text, back: renderAdminMaterials, backLabel: '資料の管理', remember: 'materials', label: m ? m.title : '', materialId: m ? m.id : '' });
    };
  });
  el.querySelectorAll('button.mat-toggle').forEach(b => {
    b.onclick = async () => {
      const m = byId(b.dataset.id);
      const next = m.status === '公開' ? '非公開' : '公開';
      b.disabled = true;
      const resp = await callApi('adminSetMaterialStatus', { id: m.id, status: next });
      if (resp.ok) { m.status = next; paintAdminMaterials(); }
      else { alert('公開状態の更新に失敗しました：' + (resp.error || 'unknown')); b.disabled = false; }
    };
  });
}

// ===== 管理: LINE一斉配信（資料/行事の「LINEにて通知」から開く） =====
// 既定文は自由に編集できる。資料・行事それぞれで雛形が違う。
function liffViewUrl(view) { return `https://liff.line.me/${window.APP_CONFIG.LIFF_ID}?view=${view}`; }

function defaultMaterialNoticeText(m) {
  return `【さいたま市里親会】お知らせ\n\n`
    + `新しい資料「${m ? m.title : ''}」を公開しました。\n`
    + `アプリの「お役立ち資料」からご覧ください。\n\n`
    + `▼ひらく\n${liffViewUrl('docs')}`;
}

function defaultEventNoticeText(e) {
  const lines = ['【さいたま市里親会】行事のご案内', '', `「${e ? e.name : ''}」`];
  if (e && e.date) lines.push(`日時：${e.date}`);
  if (e && e.place) lines.push(`場所：${e.place}`);
  if (e && e.deadline) lines.push(`申込締切：${e.deadline}`);
  lines.push('', 'アプリから出欠をご回答ください。', '', '▼出欠を回答', liffViewUrl('events'));
  return lines.join('\n');
}

// ===== AI（Claude）でLINE通知文の下書きを作る =====
const AI_ERRORS = {
  ai_not_configured: 'AIの設定（APIキーの登録）がまだ済んでいません。',
  ai_daily_limit: '今日のAIの利用回数の上限に達しました。明日またお試しください。',
  ai_key_invalid: 'AIのキーが使えません。キーの登録や、Anthropicのアカウントの状態をご確認ください。',
  ai_busy: 'AIが混み合っています。少し待ってから、もう一度お試しください。',
  ai_unreachable: 'AIにつながりませんでした。通信を確認して、もう一度お試しください。',
  ai_bad_request: 'AIへの依頼が受け付けられませんでした（残高不足などが考えられます）。',
  ai_refused: 'AIがこの内容の作成を断りました。文面は手で作成してください。',
  ai_too_long: 'AIの答えが長くなりすぎました。「短く」と希望を入れて、もう一度お試しください。',
  ai_bad_output: 'AIの答えを読み取れませんでした。もう一度お試しください。',
  guest_forbidden: 'ゲストではAIを使えません。',
  unsupported_file: 'PDF・JPEG・PNG のファイルを選んでください。',
  too_large: 'ファイルが大きすぎます（20MBまで）。',
  empty_file: 'ファイルが空です。',
  forbidden: '管理者だけが使えます。',
  not_a_file: 'リンクの資料は文字起こしできません（アップロードしたファイルだけです）。',
  material_not_found: '資料が見つかりません。',
  event_not_found: '行事が見つかりません。',
  no_changes: '変わったところがありません。',
  not_stamped: 'この資料には、変更の印が付いていません。',
  network_error: '通信に失敗しました。時間をおいて、もう一度お試しください。',
  invalid_token: 'ログインの期限が切れています。LINEからこの画面を開き直してください。',
  still_public: '公開中の資料は消せません。先に「公開する」のチェックを外して保存してください。',
  send_failed: 'LINEで送れませんでした。',
  no_token: '配信用トークンが未設定です。',
  not_approved: '承認された会員だけが対象です。',
};
function aiErrorText(res) {
  const base = AI_ERRORS[res && res.error] || ('AIの下書きに失敗しました（' + ((res && res.error) || 'unknown') + '）。');
  return res && res.detail && (res.error === 'ai_bad_request' || res.error === 'ai_key_invalid') ? base + '\n詳細：' + res.detail : base;
}

function aiDraftBlockHtml(prefix) {
  return `
      <div class="card" id="${prefix}-ai">
        <p><strong>✨ AIで下書き</strong></p>
        <p class="muted">資料と行事の情報から、参加を呼びかける文面をAI（Claude）が作ります。30秒〜1分ほどかかります。</p>
        <input id="${prefix}-ai-hint" maxlength="500" placeholder="希望があれば（例：もっと短く／子どもの楽しさを強調）">
        <button class="btn" id="${prefix}-ai-btn" type="button" style="margin-top:6px;">✨ AIで下書きを作る</button>
        <div id="${prefix}-ai-msg"></div>
      </div>`;
}

// getTarget() → { materialId, eventId }。下書きは textarea に入れるだけ（保存・配信はしない）
function wireAiDraft(prefix, getTarget, textareaId, initialText) {
  const btn = document.getElementById(prefix + '-ai-btn');
  if (!btn) return;
  // キーが未登録なら押せないようにして、その旨を表示する（状態は一度だけ問い合わせて覚える）
  (async () => {
    if (!state.aiStatus) { const st = await callApi('adminAiStatus', {}); if (st && st.ok) state.aiStatus = st; }
    const st = state.aiStatus;
    if (st && st.configured === false) {
      btn.disabled = true;
      const msg = document.getElementById(prefix + '-ai-msg');
      if (msg) msg.innerHTML = '<p class="muted">AIは未設定です（APIキーの登録が済むと使えるようになります）。</p>';
    }
  })();
  btn.onclick = async () => {
    const ta = document.getElementById(textareaId);
    const msg = document.getElementById(prefix + '-ai-msg');
    const cur = ta.value.trim();
    if (cur && cur !== String(initialText || '').trim() && !confirm('いま入っている文面を、AIの下書きで置き換えます。よろしいですか？')) return;
    const hint = document.getElementById(prefix + '-ai-hint').value.trim();
    btn.disabled = true; const label = btn.textContent; btn.textContent = '✨ 作成中…（30秒〜1分）';
    msg.innerHTML = '';
    const res = await callApi('adminAiDraftNotice', Object.assign({ hint }, getTarget()));
    btn.disabled = false; btn.textContent = label;
    if (!res.ok) {
      msg.innerHTML = `<p class="warn" style="white-space:pre-wrap;">${escapeHtml(aiErrorText(res))}</p>`;
      return;
    }
    ta.value = res.notice;
    ta.dispatchEvent(new Event('input'));
    const cautions = (res.cautions || []).filter(Boolean);
    msg.innerHTML = `
        <div class="card warn" style="margin-top:8px;">
          <p><strong>AIが書いた下書きです。</strong>日時・金額・申込方法を、資料と見比べてから使ってください。気に入らなければ、希望を書いてもう一度押せます。</p>
          ${cautions.length ? `<p>確かめてほしい点：</p><ul>${cautions.map(c => `<li>${escapeHtml(c)}</li>`).join('')}</ul>` : ''}
        </div>`;
  };
}

// opts = { text, back, backLabel, remember, label, materialId?, eventId? }（label＝予約一覧に出す見出し）
async function renderBroadcastCompose(opts) {
  const o = opts || {};
  const initial = o.text || '';
  const backFn = o.back || renderAdminMaterials;
  const backLabel = o.backLabel || '資料の管理';
  rememberAdmin(o.remember || 'materials'); // リロード時の戻り先
  $app.innerHTML = `
    <section class="screen">
      ${topBar('LINEにて通知', backLabel)}
      <h1>LINEにて通知</h1>
      <div class="card warn">
        <p><strong>公式LINEの友だち全員に一斉配信します。</strong></p>
        <p class="muted">送信は取り消せません。配信前に文面と残り通数をご確認ください。</p>
      </div>
      <p class="muted" id="quota-line">残り通数を確認中...</p>
      ${o.intro ? `<p class="muted">✅ ${escapeHtml(o.intro)}</p>` : ''}
      ${o.cautions ? `<div class="card warn" id="bc-cautions"><p><strong>AIが書いた下書きです。</strong>変わったところ（日付・金額など）が正しいか、読んでから送ってください。</p>${o.cautions.filter(Boolean).length ? `<p>確かめてほしい点：</p><ul>${o.cautions.filter(Boolean).map(c => `<li>${escapeHtml(c)}</li>`).join('')}</ul>` : ''}</div>` : ''}
      ${(o.materialId || o.eventId) && !state.isGuest ? aiDraftBlockHtml('bc') : ''}
      <label>配信する文面 <span class="req">*</span></label>
      <textarea id="bc-text" rows="12" style="width:100%;box-sizing:border-box;">${escapeHtml(initial)}</textarea>
      <p class="hint"><span id="bc-count">0</span>/4900字。リンクを載せると会員はタップで資料一覧を開けます（未承認の方は閲覧できません）。</p>
      <label>配信のタイミング</label>
      <label class="check"><input type="radio" name="bc-when" value="now" checked> 今すぐ配信する</label>
      <label class="check"><input type="radio" name="bc-when" value="later"> 日時を指定して予約する</label>
      <div id="bc-later" style="display:none;">
        <input id="bc-at" type="datetime-local" step="60" style="width:100%;box-sizing:border-box;padding:10px 12px;font-size:16px;border:1px solid var(--border);border-radius:6px;margin-top:4px;">
        <p class="hint">日本時間です。指定した時刻から1〜2分のうちに配信されます。送る前なら、下の「予約中の配信」から取り消せます。</p>
      </div>
      <div class="card" id="bc-test">
        <p><strong>👀 送る前に、自分のLINEで確かめる</strong></p>
        <p class="muted">あなたにだけ届きます（1通分を使います）。リンクが開くか、読みやすいかを見てください。</p>
        <button class="btn" id="bc-test-btn" type="button">自分にだけ試しに送る</button>
        <div id="bc-test-msg"></div>
      </div>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ ${escapeHtml(backLabel)}</button>
        <button class="btn primary" id="send-btn">この内容で配信する</button>
      </div>
      <h2 class="sub">予約中の配信</h2>
      <div id="bc-sched"><p class="muted">読み込み中...</p></div>
    </section>
  `;
  const ta = document.getElementById('bc-text');
  const cnt = document.getElementById('bc-count');
  const updateCount = () => { cnt.textContent = String(ta.value.length); };
  ta.addEventListener('input', updateCount); updateCount();
  if ((o.materialId || o.eventId) && !state.isGuest) wireAiDraft('bc', () => ({ materialId: o.materialId || '', eventId: o.eventId || '' }), 'bc-text', initial);
  document.getElementById('topback').onclick = backFn;
  document.getElementById('back-btn').onclick = backFn;

  // 残り通数を表示
  (async () => {
    const q = await callApi('broadcastQuota', {});
    const el = document.getElementById('quota-line');
    if (!el) return;
    if (!q.ok) {
      el.innerHTML = q.error === 'no_token'
        ? '⚠️ 配信用トークンが未設定です（管理者にご連絡ください）。'
        : '残り通数を取得できませんでした（' + escapeHtml(q.error || '') + '）。';
      el.className = 'muted warn';
      return;
    }
    if (q.remaining == null) { el.textContent = '今月の配信可能数：上限なし'; return; }
    el.innerHTML = `今月の残り：<strong>約${q.remaining}通</strong>（上限${q.limit}・使用済${q.used}）。友だち1人につき1通を消費します。`;
    if (q.remaining < 120) el.className = 'muted warn';
  })();

  // 配信のタイミング（今すぐ／予約）の切り替え
  const atEl = document.getElementById('bc-at');
  const sendBtn = document.getElementById('send-btn');
  const draftKey = 'bc:' + (o.materialId || o.eventId || o.label || 'general');
  watchDraft(draftKey, () => readFieldValues(['bc-text']), setFieldValues);
  const testBtn = document.getElementById('bc-test-btn');
  testBtn.onclick = async () => {
    const text = ta.value.trim();
    const tm = document.getElementById('bc-test-msg');
    if (!text) { alert('文面を入力してください。'); return; }
    testBtn.disabled = true;
    const r = await callApi('adminSendTestToMe', { text });
    testBtn.disabled = false;
    tm.innerHTML = r.ok ? '<p>✅ 送りました。公式LINEのトークを見てください。この画面の文面は残っています。</p>'
      : `<p class="warn">送れませんでした（${escapeHtml(errText(r.error))}）。公式LINEを友だちに追加しているか、残り通数があるかを確かめてください。</p>`;
  };
  const isLater = () => (document.querySelector('input[name="bc-when"]:checked') || {}).value === 'later';
  document.querySelectorAll('input[name="bc-when"]').forEach(r => {
    r.onchange = () => {
      document.getElementById('bc-later').style.display = isLater() ? '' : 'none';
      sendBtn.textContent = isLater() ? 'この日時で予約する' : 'この内容で配信する';
      if (isLater() && !atEl.value) atEl.value = defaultScheduleValue();
    };
  });
  atEl.min = localDateTimeValue(new Date(Date.now() + 60000));
  drawScheduledBroadcasts();

  sendBtn.onclick = async () => {
    const text = ta.value.trim();
    if (!text) { alert('文面を入力してください。'); return; }
    if (isLater()) {
      const v = atEl.value;
      if (!v) { alert('配信する日時を入れてください。'); return; }
      if (new Date(v).getTime() <= Date.now()) { alert('配信日時は、今より後の時刻にしてください。'); return; }
      if (!confirm(`${formatSendAt(v)} に、公式LINEの友だち全員へ配信するよう予約します。よろしいですか？（送る前なら取り消せます）`)) return;
      sendBtn.disabled = true; sendBtn.textContent = '予約中...';
      const r = await callApi('adminScheduleBroadcast', { text, sendAt: v, label: o.label || '' });
      if (r.ok) {
        draftClear(draftKey);
        $app.innerHTML = `
          <section class="screen">
            <h1>配信を予約しました</h1>
            <div class="card"><p>⏰ <strong>${escapeHtml(formatSendAt(r.sendAt))}</strong> に、公式LINEの友だち全員へ配信します。</p>
            <p class="muted">取り消すときは、もう一度「LINEにて通知」を開き、「予約中の配信」から取り消してください。</p></div>
            <button class="btn back" id="done-btn">‹ ${escapeHtml(backLabel)}</button>
          </section>`;
        document.getElementById('done-btn').onclick = backFn;
      } else {
        const msg = r.error === 'send_at_past' ? '配信日時が過ぎています。今より後の時刻にしてください。'
          : r.error === 'send_at_too_far' ? '予約できるのは60日先までです。'
          : r.error === 'no_token' ? '配信用トークンが未設定です。'
          : (r.error || 'unknown');
        alert('予約できませんでした：' + msg);
        sendBtn.disabled = false; sendBtn.textContent = 'この日時で予約する';
      }
      return;
    }
    if (!confirm('公式LINEの友だち全員に配信します。送信後は取り消せません。よろしいですか？')) return;
    const btn = document.getElementById('send-btn');
    btn.disabled = true; btn.textContent = '配信中...';
    // 同じ文面のあいだは同じ番号で送る。電波が切れて押し直しても、LINE側が二重に配信しない
    const retryKey = broadcastRetryKey(text);
    const res = await callApi('broadcast', { text, label: o.label || '', retryKey });
    if (res.ok && res.sent) {
      draftClear(draftKey); clearBroadcastRetryKey();
      $app.innerHTML = `
        <section class="screen">
          <h1>配信しました</h1>
          <div class="card"><p>✅ 公式LINEの友だち全員に配信しました。</p>${res.duplicate ? '<p class="muted">さきほどの配信は、もう届いていました。二重には送っていません。</p>' : ''}</div>
          <button class="btn back" id="done-btn">‹ ${escapeHtml(backLabel)}</button>
        </section>`;
      document.getElementById('done-btn').onclick = backFn;
    } else {
      const msg = res.error === 'no_token' ? '配信用トークンが未設定です。'
        : res.error === 'line_api_error' ? `LINE側でエラー（${res.status}）：${res.detail || ''}`
        : errText(res.error);
      if (res.error === 'network_error') alert('電波が途切れて、配信できたかどうかを確かめられませんでした。\n\n電波のよい所で、文面を変えずに、もう一度「この内容で配信する」を押してください。すでに届いていても、二重に届くことはありません。');
      else alert('配信に失敗しました：' + msg);
      btn.disabled = false; btn.textContent = 'この内容で配信する';
    }
  };
}

// 二重配信よけの番号。画面を開き直しても、同じ文面なら12時間は同じ番号を使う
function broadcastRetryKey(text) {
  try {
    const k = JSON.parse(localStorage.getItem('kl_bc_retry') || 'null');
    if (k && k.text === text && Date.now() - k.at < 12 * 3600 * 1000) return k.key;
  } catch (e) { /* noop */ }
  let key;
  if (window.crypto && crypto.randomUUID) key = crypto.randomUUID();
  else { const b = Array.from(crypto.getRandomValues(new Uint8Array(16))); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = b.map(x => x.toString(16).padStart(2, '0')).join(''); key = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; }
  try { localStorage.setItem('kl_bc_retry', JSON.stringify({ key, text, at: Date.now() })); } catch (e) { /* noop */ }
  return key;
}
function clearBroadcastRetryKey() { try { localStorage.removeItem('kl_bc_retry'); } catch (e) { /* noop */ } }

// 予約中の配信（と最近の結果）を通知画面の下に描く。予約中は取り消せる。
async function drawScheduledBroadcasts() {
  const el = document.getElementById('bc-sched');
  if (!el) return;
  const r = await callApi('adminListScheduledBroadcasts', {});
  if (!document.getElementById('bc-sched')) return;
  if (!r.ok) { el.innerHTML = `<p class="muted">予約の一覧を読み込めませんでした（${escapeHtml(r.error || '')}）。</p>`; return; }
  const head = (b) => escapeHtml(b.label || (b.text || '').split('\n')[0].slice(0, 40));
  const pend = (r.pending || []).map(b => `
    <div class="card">
      <p><strong>⏰ ${escapeHtml(formatSendAt(b.sendAt))}</strong> ${b.status === '送信中' ? statusBadge('hold', '送信中') : statusBadge('ok', '予約中')}</p>
      <p class="muted">${head(b)}</p>
      ${b.status === '予約中' ? `<button class="btn bc-cancel" data-id="${escapeAttr(String(b.id))}">この予約を取り消す</button>` : ''}
    </div>`).join('');
  const kind = (s) => s === '送信済' ? 'ok' : s === '失敗' ? 'todo' : 'off';
  const rec = (r.recent || []).map(b => `
    <p class="muted">${statusBadge(kind(b.status), b.status)} ${escapeHtml(formatSendAt(b.sendAt))} ${head(b)}${b.by ? `（${escapeHtml(b.by)}さん）` : ''}${b.error ? `<br>⚠️ ${escapeHtml(b.error)}` : ''}</p>`).join('');
  el.innerHTML = (pend || '<p class="muted">予約中の配信はありません。</p>')
    + (rec ? `<details style="margin-top:8px;"><summary class="muted">これまでの配信（最近10件）</summary>${rec}</details>` : '');
  el.querySelectorAll('button.bc-cancel').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('この予約を取り消します。よろしいですか？')) return;
      btn.disabled = true;
      const c = await callApi('adminCancelScheduledBroadcast', { id: btn.dataset.id });
      if (!c.ok) alert(c.error === 'not_cancellable' ? 'すでに送信が始まっているか、取り消し済みです。' : '取り消せませんでした：' + (c.error || 'unknown'));
      drawScheduledBroadcasts();
    };
  });
}
// <input type="datetime-local"> 用の 'YYYY-MM-DDTHH:MM'（端末の時刻＝日本時間）
function localDateTimeValue(d) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
// 予約の初期値＝翌日の朝9:00
function defaultScheduleValue() {
  const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0);
  return localDateTimeValue(d);
}
// 'YYYY-MM-DD HH:MM' / 'YYYY-MM-DDTHH:MM' → '11月8日（日）9:00'
function formatSendAt(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(v || ''));
  if (!m) return String(v || '');
  const wd = '日月火水木金土'[new Date(+m[1], +m[2] - 1, +m[3]).getDay()];
  return `${+m[2]}月${+m[3]}日（${wd}）${+m[4]}:${m[5]}`;
}

const MATERIAL_CATEGORIES = ['イベント', '会報', '総会資料', 'Q&A', '支援・寄贈情報', 'その他'];

// カテゴリ別の色（淡い地＋濃い文字）。未知カテゴリは「その他」色。
const CATEGORY_COLORS = {
  'イベント': ['var(--ok-soft)', 'var(--ok-ink)'],
  '会報': ['var(--cat-member-soft)', 'var(--cat-member-ink)'],
  '総会資料': ['var(--cat-docs-soft)', 'var(--cat-docs-ink)'],
  'Q&A': ['var(--hold-soft)', 'var(--hold-ink)'],
  '支援・寄贈情報': ['var(--cat-admin-soft)', 'var(--cat-admin-ink)'],
  'その他': ['var(--off-soft)', 'var(--off-ink)'],
};
function categoryChip(cat) {
  const c = CATEGORY_COLORS[cat] || CATEGORY_COLORS['その他'];
  return `<span class="catchip" style="background:${c[0]};color:${c[1]}">${escapeHtml(cat || 'その他')}</span>`;
}
const CATEGORY_ICONS = { 'イベント': 'calendar', '会報': 'book', '総会資料': 'list', 'Q&A': 'bell', '支援・寄贈情報': 'money', 'その他': 'book' };
function categoryIcon(cat) { return CATEGORY_ICONS[cat] || 'book'; }
// 直近 NEW_DAYS 日以内に登録/公開された資料は「NEW」
const NEW_DAYS = 31;
function isNewByDate(publishedAt) {
  if (!publishedAt) return false;
  const t = Date.parse(publishedAt + 'T00:00:00');
  if (isNaN(t)) return false;
  return (Date.now() - t) <= NEW_DAYS * 24 * 3600 * 1000 && (Date.now() - t) >= -2 * 24 * 3600 * 1000;
}
// 「案内のみ」（外部申込）の行事の申込・問い合わせ先の一文。
// 案内資料がひもづいていれば「上の案内をご覧ください」、まだ資料がない（予定だけ）なら事務局への問い合わせを案内する。
const OFFICE_NAME = 'さいたま市里親会事務局';
const OFFICE_TEL = '048-711-2489';
function externalSignupNote(e) {
  if (e && e.materials && e.materials.length) return '<p class="muted">お申し込み・お問い合わせは、上の案内をご覧ください。</p>';
  return `<p class="muted">お申し込み・お問い合わせは、${OFFICE_NAME}（<a href="tel:${OFFICE_TEL.replace(/-/g, '')}">${OFFICE_TEL}</a>）へお願いします。</p>`;
}

function newBadge() { return `<span class="newbadge">NEW</span>`; }
// 資料がNEW＝直近31日に登録 または ひもづく行事がこれから（募集中・開催待。終了で自動的に消える）
function isNewMaterial(m) { return isNewByDate(m && m.publishedAt) || !!(m && m.eventOpen); }

function renderMaterialForm(m, opts) {
  opts = opts || {};
  const cur = m || { title: '', category: 'イベント', url: '', status: '公開' };
  const isFileMat = !!(m && m.isFile);
  // 既存資料が一覧外の旧カテゴリ（例：しおり）を持つ場合は先頭に足して保持
  const catOpts = MATERIAL_CATEGORIES.slice();
  if (cur.category && !catOpts.includes(cur.category)) catOpts.unshift(cur.category);
  $app.innerHTML = `
    <section class="screen">
      <h1>${m ? '資料の編集' : '資料の追加'}</h1>
      ${opts.replaced ? '<div class="card" id="m-replaced"><p><strong>✅ ファイルを差し替えました</strong></p><p class="muted">続けて、AIが新しいファイルを文字に起こしています（検索用）。題名に古い日付などが残っていたら、直して「保存」を押してください。</p></div>' : ''}
      ${opts.justSaved ? `<div class="card" id="m-saved"><p><strong>✅ ${escapeHtml(opts.savedText || '資料を保存しました')}</strong></p><p class="muted">続けて、下の「✨ AIで下書きを作る」でLINE通知の文面を作れます。文面がいらなければ「‹ 戻る」で一覧に戻ってください。</p></div>` : ''}
      <label>タイトル <span class="req">*</span></label>
      <input id="m-title" value="${escapeAttr(cur.title)}">
      <label>カテゴリ</label>
      <select id="m-cat">
        ${catOpts.map(c => `<option value="${c}" ${cur.category === c ? 'selected' : ''}>${c}</option>`).join('')}
      </select>
      <label>関連する行事（任意）</label>
      <select id="m-event">
        <option value="">（なし）</option>
        ${(state.adminEvents || []).map(e => `<option value="${escapeAttr(e.eventId)}" ${cur.eventId === e.eventId ? 'selected' : ''}>${escapeHtml(e.name)}（${escapeHtml(e.date || '')}）</option>`).join('')}
      </select>
      <p class="hint">行事にひもづけると、その行事一覧にも資料が表示され、行事が終わるまでは「NEW」が付きます。行事側は「行事の管理」で作成できます。</p>
      ${isFileMat ? `
      <div class="card"><p>アップロード済みファイル：<strong>${escapeHtml(cur.note || cur.title)}</strong></p>
      ${state.isGuest ? '<p class="muted">差し替えるときは、新しく「資料を追加」してください。</p>' : `
      <details id="m-rep"><summary>🔄 別のファイルに差し替える</summary>
        <p class="muted">新しい版が届いたときや、間違えて載せたときに使います。題名・LINEの文面はそのままで、中のファイルだけ入れ替わります。会員には新しいファイルが見えます。</p>
        <input id="m-rep-file" type="file" accept="application/pdf,image/*" multiple>
        <button class="btn" id="m-rep-btn" type="button" style="margin-top:6px;">このファイルに差し替える</button>
        <div id="m-rep-msg"></div>
      </details>`}</div>
      ${state.isGuest ? '' : materialReviseCardHtml(cur)}
      ${state.isGuest ? '' : materialTextCardHtml(cur)}` : `
      ${m ? '' : `
      <label>① ファイルをアップロード（PDF等）</label>
      <input id="m-file" type="file" accept="application/pdf,image/*" multiple>
      <div id="m-files"></div>
      <p class="hint">スマホでは、LINEで届いたPDFは先に「ファイル」（iPhone）や「ダウンロード」（Android）に保存してから選びます。<strong>公式LINEのトークにPDFを送る</strong>だけでも登録できます。</p>
      <p class="hint">ファイルを<strong>2つ以上</strong>選ぶと、上から順に<strong>1つのPDFにまとめて</strong>保存します（例：通知と日程表）。写真（JPEG・PNG）は1枚を1ページにします。続けて選ぶと後ろに足せます。</p>
      <p class="hint">アップロードしたファイルは Cloudflare に安全に保管し、<strong>承認会員だけ</strong>が閲覧できます（リンクが漏れても期限切れ＆認証で保護）。</p>
      ${state.isGuest ? '' : '<label class="check"><input type="checkbox" id="m-autotext" checked> 保存したら、AIで文字に起こす（会員の資料検索とQ&amp;Aボットで、中身からも探せるようにします）</label>'}
      <label>② または URL（Googleドライブ等の共有リンク）</label>` /* edit-link: just URL */}
      ${m ? '<label>URL（共有リンク）</label>' : ''}
      <input id="m-url" type="url" placeholder="https://drive.google.com/..." value="${escapeAttr(cur.url)}">`}
      <p class="hint">資料はすべて会員限定です（登録会員のみ閲覧）。</p>
      <label>LINE通知の文面（任意）</label>
      ${m && !state.isGuest ? aiDraftBlockHtml('m') : ''}
      ${!m && !state.isGuest ? '<p class="hint">ファイルを選んで文面を<strong>空欄のまま保存</strong>すると、続けて「✨ AIで下書きを作る」画面に移ります（AIは保存したファイルを読んで書きます）。</p>' : ''}
      <textarea id="m-notice" rows="10" style="width:100%;box-sizing:border-box;font-size:0.95rem;line-height:1.5;padding:10px;" maxlength="5000" placeholder="空欄なら「新しい資料を公開しました」の定型文になります">${escapeHtml(cur.noticeText || '')}</textarea>
      <p class="hint">「📢 LINEにて通知」を押したときに、最初から入っている文面です（送る前に直せます）。友だち全員に届くので、個人の携帯番号などは書かないでください。</p>
      <label class="check"><input type="checkbox" id="m-pub" ${cur.status !== '非公開' ? 'checked' : ''}> 公開する（オフで非公開＝会員にも表示されません）</label>
      <div class="actions">
        <button class="btn back" id="back-btn">‹ 戻る</button>
        <button class="btn primary" id="submit-btn">保存</button>
      </div>
      ${m && !state.isGuest && cur.status === '非公開' ? '<div class="card" style="margin-top:24px;"><p class="muted">間違えて載せた資料は、消すことができます（消すと元に戻せません）。</p><button class="btn danger" id="m-delete" type="button">🗑 この資料を消す</button></div>' : ''}
    </section>
  `;
  const draftKey = 'mat:' + (m ? m.id : 'new');
  if (!opts.justSaved) watchDraft(draftKey, () => readFieldValues(['m-title', 'm-cat', 'm-event', 'm-url', 'm-notice', 'm-pub']), setFieldValues);
  const delBtn = document.getElementById('m-delete');
  if (delBtn) delBtn.onclick = async () => {
    if (!confirm(`「${m.title}」を消します。\nファイルも消え、元に戻せません。よろしいですか？`)) return;
    delBtn.disabled = true;
    const r = await callApi('adminDeleteMaterial', { id: m.id });
    if (r.ok) { draftClear(draftKey); renderAdminMaterials(); }
    else { alert('消せませんでした：' + errText(r.error)); delBtn.disabled = false; }
  };
  const repBtn = document.getElementById('m-rep-btn');
  if (repBtn) repBtn.onclick = async () => {
    const files = Array.from(document.getElementById('m-rep-file').files || []);
    const rm = document.getElementById('m-rep-msg');
    if (!files.length) { alert('新しいファイルを選んでください。'); return; }
    if (!confirm(`「${m.title}」の中身を、選んだファイルに差し替えます。\n会員には新しいファイルが見えるようになります。よろしいですか？`)) return;
    repBtn.disabled = true;
    try {
      rm.innerHTML = '<p class="muted">ファイルを整えています…</p>';
      const file = await prepareFile(files);
      if (file.size > 25 * 1024 * 1024) throw new Error('ファイルが大きすぎます（25MBまで）。');
      rm.innerHTML = '<p class="muted">差し替えています…</p>';
      const r = await postFile('/replace-file', { id: m.id, filename: file.name }, file, file.type || 'application/pdf');
      if (!r.ok) throw new Error(errText(r.error));
      draftFlush();
      await loadMaterialsAndEvents();
      const fresh = (state.adminMaterials || []).find(x => x.id === m.id);
      renderMaterialForm(fresh || m, { autoTranscribe: true, replaced: true });
    } catch (e) {
      rm.innerHTML = `<p class="warn">差し替えられませんでした：${escapeHtml(String(e && e.message || e))}</p>`;
      repBtn.disabled = false;
    }
  };
  document.getElementById('back-btn').onclick = renderAdminMaterials;
  if (m && !state.isGuest) wireAiDraft('m', () => ({ materialId: m.id, eventId: document.getElementById('m-event').value || '' }), 'm-notice', cur.noticeText || '');
  if (isFileMat && !state.isGuest) wireMaterialText(m, !!opts.autoTranscribe);
  if (isFileMat && !state.isGuest) wireMaterialRevise(m);
  if (opts.justSaved) { const ai = document.getElementById('m-ai'); if (ai && ai.scrollIntoView) ai.scrollIntoView({ block: 'center' }); }
  // 選んだファイル（順番つき）。選び直すたびに後ろへ足す
  const picked = [];
  const drawPicked = () => {
    const box = document.getElementById('m-files');
    if (!box) return;
    box.innerHTML = picked.length ? `
      <div class="card">
        ${picked.length > 1 ? '<p><strong>この順番で1つのPDFにまとめます</strong></p>' : ''}
        ${picked.map((f, i) => `
          <div style="display:flex;align-items:center;gap:6px;padding:4px 0;">
            <span style="flex:1;word-break:break-all;">${i + 1}. ${escapeHtml(f.name)} <span class="muted">（${Math.max(1, Math.round(f.size / 1024)).toLocaleString()}KB）</span></span>
            <button class="chip mf-up" type="button" data-i="${i}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button class="chip mf-del" type="button" data-i="${i}">外す</button>
          </div>`).join('')}
      </div>` : '';
    box.querySelectorAll('.mf-up').forEach(b => { b.onclick = () => { const i = Number(b.dataset.i); const f = picked.splice(i, 1)[0]; picked.splice(i - 1, 0, f); drawPicked(); }; });
    box.querySelectorAll('.mf-del').forEach(b => { b.onclick = () => { picked.splice(Number(b.dataset.i), 1); drawPicked(); }; });
  };
  const fileEl = document.getElementById('m-file');
  if (fileEl) fileEl.onchange = () => {
    for (const f of Array.from(fileEl.files || [])) picked.push(f);
    fileEl.value = ''; // 同じファイルをもう一度選べるように
    drawPicked();
  };
  document.getElementById('submit-btn').onclick = async () => {
    const title = document.getElementById('m-title').value.trim();
    const category = document.getElementById('m-cat').value;
    const eventId = document.getElementById('m-event').value;
    const status = document.getElementById('m-pub').checked ? '公開' : '非公開';
    const noticeText = document.getElementById('m-notice').value.trim();
    if (!title) { alert('タイトルは必須です。'); return; }

    if (picked.length) {
      const btn = document.getElementById('submit-btn');
      btn.disabled = true;
      let file;
      btn.textContent = picked.length > 1 ? 'PDFをまとめています...' : 'ファイルを整えています...';
      try { file = await prepareFile(picked); }
      catch (e) {
        alert('ファイルを使えませんでした：' + (e && e.message ? e.message : e) + (picked.length > 1 ? '\n（パスワード付きのPDFはまとめられません）' : ''));
        btn.disabled = false; btn.textContent = '保存'; return;
      }
      if (file.size > 25 * 1024 * 1024) {
        alert(`ファイルが大きすぎます（${(file.size / 1048576).toFixed(1)}MB）。25MBまでです。`);
        btn.disabled = false; btn.textContent = '保存'; return;
      }
      btn.textContent = 'アップロード中...';
      const autoEl = document.getElementById('m-autotext');
      const autoText = !!(autoEl && autoEl.checked);
      const res = await uploadMaterialFile(file, { title, category, status, eventId });
      if (res.ok) draftClear(draftKey);
      if (res.ok && noticeText) {
        // 文面は長くなるのでURLに載せず、アップロード後に別の呼び出しで保存する
        const r2 = await callApi('adminUpsertMaterial', { id: res.id, title, url: '', category, status, eventId, noticeText });
        if (!r2.ok) alert('ファイルは保存しましたが、LINE通知の文面を保存できませんでした（' + (r2.error || 'unknown') + '）。資料の「編集」から入れ直してください。');
      }
      if (res.ok && autoText && noticeText && res.id) callApi('adminAiTranscribeMaterial', { id: res.id }); // 一覧に戻る場合は裏で起こす
      if (res.ok && !noticeText && !state.isGuest && res.id) {
        // 文面が空なら、保存した資料の編集画面に移って、そのままAIで下書きを作れるようにする
        const r3 = await callApi('adminListAllMaterials', {});
        const saved = r3.ok ? (r3.materials || []).find(x => x.id === res.id) : null;
        if (saved) { state.adminMaterials = r3.materials; renderMaterialForm(saved, { justSaved: true, autoTranscribe: autoText }); return; }
      }
      if (res.ok) { renderAdminMaterials(); }
      else { alert('アップロードに失敗しました：' + errText(res.error)); btn.disabled = false; btn.textContent = '保存'; }
      return;
    }

    const urlEl = document.getElementById('m-url');
    const url = urlEl ? urlEl.value.trim() : '';
    if (!isFileMat && !url) { alert('ファイルを選ぶか、URLを入力してください。'); return; }
    const payload = { title, url, category, status, eventId, noticeText };
    if (m) payload.id = m.id;
    const res = await callApi('adminUpsertMaterial', payload);
    if (res.ok) { draftClear(draftKey); renderAdminMaterials(); }
    else { alert('保存に失敗しました：' + (res.error || 'unknown')); }
  };
}

// ===== 資料の管理：日付などが変わったときに資料を直す・印を外す =====
function materialReviseCardHtml(m) {
  return `
      <div class="card" id="m-rev">
        <p><strong>✏️ 日付・場所などが変わったとき</strong></p>
        <p class="muted">資料の1ページ目に変更の印を付け、AIで文字にした資料（文字の版）の日付なども直します。行事の内容を変えたときは、「行事の管理」で行事を直して保存すると、続けてこの画面に進めます。</p>
        ${m.stamped ? '<p>✅ いまは、変更の印を付けた資料を会員に見せています。</p>' : ''}
        <div class="actions" style="flex-wrap:wrap;">
          <button class="btn" id="m-rev-go" type="button">✏️ 資料を直す</button>
          ${m.stamped ? '<button class="btn" id="m-rev-orig" type="button">元の資料（印なし）を見る</button><button class="btn" id="m-rev-undo" type="button">印を外して元に戻す</button>' : ''}
        </div>
        <div id="m-rev-msg"></div>
      </div>`;
}
function wireMaterialRevise(m) {
  const go = document.getElementById('m-rev-go');
  if (!go) return;
  const backHere = async () => {
    const r = await callApi('adminListAllMaterials', {});
    const fresh = r.ok ? (r.materials || []).find(x => x.id === m.id) : null;
    if (r.ok) state.adminMaterials = r.materials;
    renderMaterialForm(fresh || m);
  };
  go.onclick = () => renderMaterialRevise({ mat: { id: m.id, title: m.title, isFile: true, note: m.note || '' }, back: backHere, backLabel: '資料の編集' });
  const orig = document.getElementById('m-rev-orig');
  if (orig) orig.onclick = async () => {
    const u = await callApi('materialUrl', { id: m.id, orig: true });
    if (u.ok && u.url) openUrl(u.url, true); else alert('資料を開けませんでした：' + (u.error || 'unknown'));
  };
  const undo = document.getElementById('m-rev-undo');
  if (undo) undo.onclick = async () => {
    if (!confirm('変更の印を外して、元の資料に戻します（文字の版の直しと題名はそのままです）。よろしいですか？')) return;
    const r = await callApi('adminRevertMaterialFile', { id: m.id });
    if (!r.ok) { alert('元に戻せませんでした：' + (AI_ERRORS[r.error] || r.error || 'unknown')); return; }
    backHere();
  };
}

// ===== 資料の本文（AIの文字起こし）。会員が見るのはPDFのまま。検索とQ&Aボットの手がかりにだけ使う =====
function materialTextCardHtml(m) {
  return `
      <div class="card" id="m-text">
        <p><strong>🔎 本文の文字起こし（検索・Q&amp;Aボット用）</strong></p>
        <p class="muted">会員が見るのはPDFのままです。ここで起こした文字は、会員の資料検索とQ&amp;Aボットが中身から探すときの手がかりにだけ使います。スキャンした資料でも探せるようになります。</p>
        <p id="m-text-st">${m.hasBodyText ? `✅ 文字起こし済み（${escapeHtml(m.bodyTextAt || '')}）` : 'まだ文字起こししていません。'}</p>
        <div class="actions">
          <button class="btn" id="m-text-ai" type="button">${m.hasBodyText ? '✨ AIでやり直す' : '✨ AIで文字に起こす'}</button>
          <button class="btn" id="m-text-open" type="button">本文を見る・直す</button>
        </div>
        <div id="m-text-msg"></div>
        <div id="m-text-edit" style="display:none;">
          <textarea id="m-text-ta" rows="12" style="width:100%;box-sizing:border-box;font-size:0.9rem;line-height:1.5;padding:8px;" maxlength="200000"></textarea>
          <p class="hint">読み違いがあれば直して「本文を保存」を押してください。空にして保存すると、検索・ボットで使わなくなります。</p>
          <button class="btn primary" id="m-text-save" type="button">本文を保存</button>
        </div>
      </div>`;
}

function wireMaterialText(m, autoStart) {
  const aiBtn = document.getElementById('m-text-ai');
  if (!aiBtn) return;
  const st = document.getElementById('m-text-st');
  const msg = document.getElementById('m-text-msg');
  const box = document.getElementById('m-text-edit');
  const ta = document.getElementById('m-text-ta');
  const showText = (text) => { ta.value = text || ''; box.style.display = ''; };
  (async () => {
    if (!state.aiStatus) { const s = await callApi('adminAiStatus', {}); if (s && s.ok) state.aiStatus = s; }
    if (state.aiStatus && state.aiStatus.configured === false) { aiBtn.disabled = true; msg.innerHTML = '<p class="muted">AIは未設定です（APIキーの登録が済むと使えるようになります）。</p>'; }
  })();
  const run = async () => {
    aiBtn.disabled = true; const label = aiBtn.textContent; aiBtn.textContent = '✨ 文字起こし中…（ページ数により1〜5分）';
    msg.innerHTML = '';
    const res = await callApi('adminAiTranscribeMaterial', { id: m.id });
    aiBtn.disabled = false; aiBtn.textContent = '✨ AIでやり直す';
    if (!document.body.contains(aiBtn)) return; // 別の画面に移っていたら何もしない（保存はサーバーで済んでいる）
    if (!res.ok) { aiBtn.textContent = label; msg.innerHTML = `<p class="warn" style="white-space:pre-wrap;">${escapeHtml(aiErrorText(res))}</p>`; return; }
    m.hasBodyText = true; m.bodyTextAt = res.at || '';
    st.textContent = `✅ 文字起こし済み（${res.at || ''}）・${(res.text || '').length.toLocaleString()}字`;
    msg.innerHTML = '<p class="muted">保存しました。読み違いがないか、ざっと確かめてください（会員が見るのはPDFのままです）。</p>'
      + (res.reapplied ? `<p class="muted">前に直した変更（${res.reapplied}つ）は、起こし直した文字にも反映しました。</p>` : '')
      + (res.missed ? `<p class="warn">前に直した変更のうち${res.missed}つは、起こし直した文字の中に見つかりませんでした。「本文を見る・直す」で確かめるか、もう一度「✏️ 資料を直す」を使ってください。</p>` : '');
    showText(res.text);
  };
  aiBtn.onclick = async () => {
    if (m.hasBodyText && !confirm('今の本文を、AIの文字起こしで置き換えます。よろしいですか？')) return;
    run();
  };
  document.getElementById('m-text-open').onclick = async () => {
    if (box.style.display === '') { box.style.display = 'none'; return; }
    const r = await callApi('adminGetMaterialText', { id: m.id });
    if (!r.ok) { alert('本文を読み込めませんでした：' + (r.error || 'unknown')); return; }
    showText(r.text);
  };
  document.getElementById('m-text-save').onclick = async () => {
    const r = await callApi('adminSaveMaterialText', { id: m.id, text: ta.value });
    if (!r.ok) { alert('本文を保存できませんでした：' + (r.error || 'unknown')); return; }
    m.hasBodyText = !!ta.value.trim();
    st.textContent = m.hasBodyText ? '✅ 本文を保存しました（手直し）' : '本文を消しました（検索・ボットでは使いません）。';
  };
  if (autoStart && !m.hasBodyText) run();
}

// PDF結合ライブラリ（pdf-lib・MIT）。同梱の vendor/ から必要なときだけ読み込む
let pdfLibLoading = null;
function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  if (!pdfLibLoading) {
    pdfLibLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = (window.GUEST_MODE ? '../' : '') + 'vendor/pdf-lib.min.js?v=1.17.1';
      s.onload = () => (window.PDFLib ? resolve(window.PDFLib) : reject(new Error('部品を読み込めませんでした')));
      s.onerror = () => { pdfLibLoading = null; reject(new Error('部品を読み込めませんでした（通信を確認してください）')); };
      document.head.appendChild(s);
    });
  }
  return pdfLibLoading;
}

// 複数のPDF・画像を、並んだ順に1つのPDFにまとめる（端末の中で処理。サーバーへは結果だけ送る）
async function mergeFilesToPdf(files) {
  const { PDFDocument } = await loadPdfLib();
  const out = await PDFDocument.create();
  const A4L = 842; // A4の長辺（pt）
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const name = (f.name || '').toLowerCase();
    const isPdf = f.type === 'application/pdf' || name.endsWith('.pdf');
    const isJpg = f.type === 'image/jpeg' || /\.jpe?g$/.test(name);
    const isPng = f.type === 'image/png' || name.endsWith('.png');
    if (isPdf) {
      let src;
      try { src = await PDFDocument.load(bytes); }
      catch (e) { throw new Error(`「${f.name}」を開けません`); }
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach(p => out.addPage(p));
    } else if (isJpg || isPng) {
      const img = isJpg ? await out.embedJpg(bytes) : await out.embedPng(bytes);
      const scale = A4L / Math.max(img.width, img.height);
      const w = img.width * scale, h = img.height * scale;
      out.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
    } else {
      throw new Error(`「${f.name}」はまとめられない形式です`);
    }
  }
  const data = await out.save();
  return new File([data], 'merged.pdf', { type: 'application/pdf' });
}

// 管理者によるファイルアップロード（R2へ。認証はX-Id-Tokenヘッダ）
async function uploadMaterialFile(file, meta) {
  return postFile('/upload', { title: meta.title, category: meta.category, status: meta.status, filename: file.name, eventId: meta.eventId || '' }, file, file.type);
}

// CSV生成＆ダウンロード（Excelの文字化け回避にUTF-8 BOMを付与）
function downloadCsv(filename, rows) {
  const esc = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csv = '﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n');
  try {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    alert('CSVのダウンロードに失敗しました。PCのブラウザでお試しください。');
  }
}

// ===== ユーティリティ =====
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escapeAttr(s) { return escapeHtml(s); }

// ===== インラインSVGアイコン（外部依存なし。currentColorで色がつく） =====
const ICONS = {
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3.5v3M16 3.5v3"/>',
  book: '<path d="M5 4.5h11a2 2 0 0 1 2 2v13H7a2 2 0 0 0-2 2z"/><path d="M5 19.5a2 2 0 0 1 2-2h11"/>',
  user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c0-3.6 3-5.6 7-5.6s7 2 7 5.6"/>',
  admin: '<path d="M4 8h9M19 8h1M4 16h5M15 16h5"/><circle cx="15.5" cy="8" r="2"/><circle cx="11.5" cy="16" r="2"/>',
  money: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><circle cx="12" cy="12" r="2.4"/>',
  bell: '<path d="M6 9.5a6 6 0 0 1 12 0c0 4.5 2 5.5 2 5.5H4s2-1 2-5.5Z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v5M12 15.5h.01"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5l3.5 2"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6.2 6.2l11.6 11.6"/>',
  send: '<path d="M20.5 4 3.5 11l6.5 2.2L12 20l2-6z"/><path d="M20.5 4 9.8 13.2"/>',
  download: '<path d="M12 4v10M8 11l4 4 4-4M5 19h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4"/>',
  back: '<path d="M14 6l-6 6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
};
function icon(name, cls) {
  const p = ICONS[name];
  if (!p) return '';
  return `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}

// 状態バッジ（色＋アイコン＋文字の三点で伝える）。kind: ok/todo/hold/off
function statusBadge(kind, label) {
  const map = { ok: ['st-ok', 'check'], todo: ['st-todo', 'alert'], hold: ['st-hold', 'clock'], off: ['st-off', 'ban'], danger: ['st-danger', 'alert'] };
  const [cls, ic] = map[kind] || map.off;
  return `<span class="st ${cls}">${icon(ic)}${escapeHtml(label)}</span>`;
}
// 行事の状態 → バッジ種別
function eventStatusKind(s) { return s === '募集中' ? 'ok' : (s === '中止' || s === '開催済') ? 'off' : 'hold'; }

init();
