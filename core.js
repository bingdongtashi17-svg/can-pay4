/* CanfesPay core: ブラウザ(localStorage)でもNode(サーバー)でも同じコードで動くバックエンド本体 */
(function (root) {
'use strict';
function createBackend(io) {
const { rd, save } = io;
const DEF = { event_name: 'キャンフェス', currency_name: 'キャンコイン', currency_unit: 'キャン', logo_emoji: '🎪', logo_data: '', logo_v: '0', color_primary: '#0099D9', color_accent: '#C16543', registration_open: '1', initial_grant: '0', qr_ttl_sec: '300', admin_code: '' };
class E extends Error { constructor(s, m) { super(m); this.status = s; } }
const now = () => Date.now();
const load = () => JSON.parse(rd());
const nid = (D, k) => (D.seq[k] = (D.seq[k] || 0) + 1);
async function sha(s) {
  if (crypto.subtle) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
const hashPw = async pw => { const salt = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()); return salt + ':' + await sha(salt + pw); };
const checkPw = async (pw, st) => { const [s, h] = st.split(':'); return (await sha(s + pw)) === h; };
const token = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, ''); };
function int(v, min, max, label) {
  const n = typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw new E(400, `${label}は${min}〜${max}の整数で入力してください`);
  return n;
}
function str(v, max, label, required = false) {
  const s = (v ?? '').toString().trim();
  if (required && !s) throw new E(400, `${label}を入力してください`);
  if (s.length > max) throw new E(400, `${label}は${max}文字以内で入力してください`);
  return s;
}
// 二重操作の防止 (ボタン連打・通信の再送など)
const shared = io.shared || { recent: new Map(), fails: [] };   // サーバーレスでは外から渡す(リクエストをまたいで保持)
const once = (D, key, ms = 5000) => {
  const t = now(), g = D._g || (D._g = {});
  for (const k in g) if (g[k] < t - 60000) delete g[k];                    // D._g はDBに保存される → 別のサーバー環境からの連打も防げる
  for (const [k, v] of shared.recent) if (v < t - 60000) shared.recent.delete(k);
  if (Math.max(g[key] || 0, shared.recent.get(key) || 0) > t - ms) throw new E(429, '同じ操作がすぐ前に実行されています。二重送信を防ぐため、少し待ってからもう一度どうぞ');
  g[key] = t; shared.recent.set(key, t); if (io.attempt) io.attempt.keys.push(key);
};
const audit = (D, actor, action, detail = '') => D.audit.push({ id: nid(D, 'audit'), actor_id: actor, action, detail: String(detail).slice(0, 500), created_at: now() });
const settings = D => ({ ...DEF, ...D.settings });
const pubSettings = D => { const { logo_data, admin_code, ...s } = settings(D); return { ...s, has_logo: !!logo_data }; };
const uView = (D, u) => u && ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role, balance: u.balance, shop_id: u.shop_id, active: !!u.active, created_at: u.created_at, shop_name: u.shop_id ? (D.shops.find(s => s.id === u.shop_id) || {}).name || null : null });
const txv = (D, t) => { const u = D.users.find(x => x.id === t.user_id) || {}, s = D.shops.find(x => x.id === t.shop_id); return { ...t, shop_name: s ? s.name : null, username: u.username, display_name: u.display_name }; };
const byId = (D, k, id) => D[k].find(x => x.id === id);

async function newUser(c, { username, display_name, password, role, shop_id = null }, keep = false) {
  username = str(username, 20, 'ID', true);
  if (!/^[A-Za-z0-9_.-]{3,20}$/.test(username)) throw new E(400, 'IDは半角英数字と _ . - の3〜20文字にしてください');
  display_name = str(display_name, 20, '表示名', true);
  if (typeof password !== 'string' || password.length < 6 || password.length > 72) throw new E(400, 'パスワードは6〜72文字にしてください');
  const ph = await hashPw(password); if (!keep) c.D = load();
  if (c.D.users.some(u => u.username.toLowerCase() === username.toLowerCase())) throw new E(409, 'そのIDは既に使われています');
  if (role === 'shop') for (const x of c.D.users) if (x.role === 'shop' && await checkPw(password, x.pass_hash)) throw new E(409, 'そのパスワードは他の店舗で使われています。別のものにしてください');
  const u = { id: nid(c.D, 'users'), username, display_name, pass_hash: ph, role, shop_id, balance: 0, active: 1, created_at: now() };
  c.D.users.push(u); return u;
}
function addTx(D, o) { const t = { id: nid(D, 'tx'), type: o.type, user_id: o.user_id, shop_id: o.shop_id ?? null, amount: o.amount, note: o.note || '', charge_id: o.charge_id ?? null, peer: o.peer ?? null, pair_id: null, status: 'completed', void_reason: null, voided_at: null, voided_by: null, created_by: o.created_by ?? null, created_at: now() }; D.tx.push(t); return t; }
function delta(u, d) { if (u.balance + d < 0) throw new E(402, '残高が不足しています'); u.balance += d; }
const cst = c => (c.status === 'pending' && c.expires_at < now() ? 'expired' : c.status);
const need = (c, ...roles) => { if (!c.user) throw new E(401, 'ログインしてください'); if (roles.length && !roles.includes(c.user.role)) throw new E(403, '権限がありません'); };
function shopRows(D) {
  return D.shops.map(s => {
    const ts = D.tx.filter(t => t.shop_id === s.id && t.type === 'payment' && t.status === 'completed');
    const acc = D.users.filter(u => u.shop_id === s.id).map(u => u.username).join(', ');
    return { id: s.id, name: s.name, description: s.description, active: s.active, sales: ts.reduce((a, t) => a - t.amount, 0), count: ts.length, accounts: acc || null };
  }).sort((a, b) => b.sales - a.sales || a.id - b.id);
}
function txFilter(D, q) {
  const k = String(q.q || '').slice(0, 40).toLowerCase(), qs = String(q.q || '').trim();
  return D.tx.filter(t => {
    const u = D.users.find(x => x.id === t.user_id) || {}, s = D.shops.find(x => x.id === t.shop_id);
    if (q.q && !([u.username, u.display_name, t.note, s && s.name].some(x => (x || '').toLowerCase().includes(k)) || String(t.id) === qs)) return false;
    if (['payment', 'topup', 'grant', 'adjust', 'transfer', 'shopsend'].includes(q.type) && t.type !== q.type) return false;
    if (['completed', 'voided'].includes(q.status) && t.status !== q.status) return false;
    if (q.shop_id && t.shop_id !== (+q.shop_id || 0)) return false;
    return true;
  }).sort((a, b) => b.id - a.id);
}
const R = [];
const r = (m, p, fn) => { const keys = []; R.push({ m, keys, re: new RegExp('^' + p.replace(/:([A-Za-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$'), fn }); };

r('GET', '/me', c => ({ user: uView(c.D, c.user) || null, settings: pubSettings(c.D) }));
r('POST', '/register', async c => {
  const s = settings(c.D);
  if (s.registration_open !== '1') throw new E(403, '現在、新規登録は受け付けていません');
  const u = await newUser(c, { ...c.body, role: 'user' }), bonus = +s.initial_grant || 0;
  if (bonus > 0) { delta(u, bonus); addTx(c.D, { type: 'grant', user_id: u.id, amount: bonus, note: '登録ボーナス' }); }
  save(c.D); c.setSid(u.id); return { user: uView(c.D, u) };
});
r('POST', '/enter', async c => {
  const name = str(c.body.name, 20, '名前', true), lc = name.toLowerCase();
  let u = c.D.users.find(x => x.role === 'user' && x.display_name.toLowerCase() === lc);
  if (u) { if (!u.active) throw new E(403, 'この名前は停止されています。運営にお問い合わせください'); c.setSid(u.id); return { user: uView(c.D, u), created: false }; }
  const s = settings(c.D); if (s.registration_open !== '1') throw new E(403, '現在、新規登録は受け付けていません');
  let un; do { un = 'u' + String(Math.floor(Math.random() * 1e6)).padStart(6, '0'); } while (c.D.users.some(x => x.username === un));
  u = await newUser(c, { username: un, display_name: name, password: token(12), role: 'user' });
  const bonus = +s.initial_grant || 0; if (bonus > 0) { delta(u, bonus); addTx(c.D, { type: 'grant', user_id: u.id, amount: bonus, note: '登録ボーナス' }); }
  save(c.D); c.setSid(u.id); return { user: uView(c.D, u), created: true };
});
r('POST', '/login', async c => {
  const un = str(c.body.username, 20, 'ID'), pw = (c.body.password ?? '').toString().slice(0, 72);
  const u = c.D.users.find(x => x.username.toLowerCase() === un.toLowerCase());
  const ok = u && await checkPw(pw, u.pass_hash);
  if (!u || !ok) throw new E(401, 'IDまたはパスワードが違います');
  if (!u.active) throw new E(403, 'このアカウントは停止されています。運営にお問い合わせください');
  c.setSid(u.id); return { user: uView(c.D, u) };
});
r('POST', '/logout', c => { c.setSid(null); return { ok: true }; });
r('POST', '/password', async c => {
  need(c);
  if (!(await checkPw((c.body.current ?? '').toString().slice(0, 72), c.user.pass_hash))) throw new E(400, '現在のパスワードが違います');
  const np = c.body.next;
  if (typeof np !== 'string' || np.length < 6 || np.length > 72) throw new E(400, '新しいパスワードは6〜72文字にしてください');
  const ph = await hashPw(np); c.D = load(); byId(c.D, 'users', c.user.id).pass_hash = ph; save(c.D); return { ok: true };
});
r('GET', '/transactions', c => {
  need(c, 'user'); const before = c.q.before ? +c.q.before : 9e15;
  return { items: c.D.tx.filter(t => t.user_id === c.user.id && t.id < before).sort((a, b) => b.id - a.id).slice(0, 30).map(t => txv(c.D, t)), balance: c.user.balance };
});
r('GET', '/charges/:token/status', c => {
  need(c, 'shop', 'admin'); const ch = c.D.charges.find(x => x.token === c.p.token);
  if (!ch || (c.user.role !== 'admin' && ch.created_by !== c.user.id)) throw new E(404, 'QRコードが見つかりません');
  const payer = ch.paid_by ? (byId(c.D, 'users', ch.paid_by) || {}).display_name : null;
  return { status: cst(ch), payer: payer ?? null, amount: ch.amount };
});
r('POST', '/charges/:token/cancel', c => {
  need(c, 'shop', 'admin'); const ch = c.D.charges.find(x => x.token === c.p.token);
  if (!ch || (c.user.role !== 'admin' && ch.created_by !== c.user.id)) throw new E(404, 'QRコードが見つかりません');
  const ok = ch.status === 'pending'; if (ok) { ch.status = 'cancelled'; save(c.D); } return { ok };
});
r('POST', '/charges/:token/pay', c => {
  need(c, 'user'); const D = c.D, ch = D.charges.find(x => x.token === c.p.token), u = byId(D, 'users', c.user.id);
  if (!ch) throw new E(404, 'QRコードが見つかりません');
  if (ch.status === 'paid') { if (ch.paid_by === u.id) return { tx: txv(D, byId(D, 'tx', ch.tx_id)), already: true, balance: u.balance }; throw new E(409, 'このQRコードは既に使用されています'); }
  if (ch.status === 'cancelled') throw new E(410, 'このQRコードは取り消されました');
  if (ch.expires_at < now()) throw new E(410, 'QRコードの有効期限が切れています。もう一度表示してもらってください');
  if (!u.active || u.role !== 'user') throw new E(403, 'このアカウントでは利用できません');
  let t;
  if (ch.kind === 'payment') {
    const shop = byId(D, 'shops', ch.shop_id); if (!shop || !shop.active) throw new E(403, 'この店舗は現在利用できません');
    delta(u, -ch.amount); t = addTx(D, { type: 'payment', user_id: u.id, shop_id: ch.shop_id, amount: -ch.amount, note: ch.memo, charge_id: ch.id });
  } else { delta(u, ch.amount); t = addTx(D, { type: 'topup', user_id: u.id, amount: ch.amount, note: ch.memo || '窓口チャージ', charge_id: ch.id, created_by: ch.created_by }); }
  Object.assign(ch, { status: 'paid', paid_by: u.id, paid_at: now(), tx_id: t.id }); save(D);
  return { tx: txv(D, t), already: false, balance: u.balance };
});
r('GET', '/charges/:token', c => {
  need(c, 'user'); const ch = c.D.charges.find(x => x.token === c.p.token);
  if (!ch) throw new E(404, 'QRコードが見つかりません');
  const s = ch.shop_id ? byId(c.D, 'shops', ch.shop_id) : null;
  return { charge: { kind: ch.kind, amount: ch.amount, memo: ch.memo, shop_name: s ? s.name : null, status: cst(ch), mine: ch.paid_by === c.user.id, expires_at: ch.expires_at }, balance: c.user.balance };
});
r('POST', '/charges', c => {
  need(c, 'shop', 'admin'); const amount = int(c.body.amount, 1, c.user.role === 'admin' ? 1e12 : 1000000, '金額'), memo = str(c.body.memo, 60, 'メモ');
  let kind = 'topup', shop_id = null;
  if (c.user.role === 'shop') { kind = 'payment'; shop_id = c.user.shop_id; const s = byId(c.D, 'shops', shop_id); if (!s || !s.active) throw new E(403, 'この店舗は停止中です'); }
  const tk = token(18), exp = now() + Math.max(30, +settings(c.D).qr_ttl_sec || 300) * 1000;
  c.D.charges.push({ id: nid(c.D, 'charges'), token: tk, kind, shop_id, created_by: c.user.id, amount, memo, status: 'pending', expires_at: exp, paid_by: null, paid_at: null, tx_id: null, created_at: now() });
  save(c.D); return { charge: { token: tk, kind, amount, memo, expires_at: exp }, url: location.href.split('#')[0] + '#pay=' + tk };
});
r('POST', '/user/code', c => {
  need(c, 'user'); c.D.codes = (c.D.codes || []).filter(x => x.expires_at > now() - 120000);
  const code = 'CFPAY-U-' + token(18), exp = now() + 60000; c.D.codes.push({ code, user_id: c.user.id, expires_at: exp, used: false, tx_id: null }); save(c.D); return { code, expires_at: exp };
});
r('GET', '/user/code/:code', c => {
  need(c, 'user'); const k = (c.D.codes || []).find(x => x.code === c.p.code && x.user_id === c.user.id); if (!k) throw new E(404, 'コードが見つかりません');
  if (k.used) return { status: 'used', tx: txv(c.D, byId(c.D, 'tx', k.tx_id)), balance: c.user.balance };
  return { status: k.expires_at < now() ? 'expired' : 'active' };
});
r('POST', '/pay-by-code', c => {
  need(c, 'shop'); const D = c.D, amount = int(c.body.amount, 1, 1000000, '金額'), k = (D.codes || []).find(x => x.code === String(c.body.code));
  if (!k) throw new E(404, 'コードが見つかりません'); if (k.used) throw new E(409, 'このコードは既に使用されています');
  if (k.expires_at < now()) throw new E(410, 'コードの有効期限が切れています。お客さんに表示し直してもらってください');
  const u = byId(D, 'users', k.user_id); if (!u || !u.active || u.role !== 'user') throw new E(403, 'このアカウントでは利用できません');
  const shop = byId(D, 'shops', c.user.shop_id); if (!shop || !shop.active) throw new E(403, 'この店舗は停止中です');
  delta(u, -amount);
  const ch = { id: nid(D, 'charges'), token: token(18), kind: 'payment', shop_id: shop.id, created_by: c.user.id, amount, memo: '', status: 'paid', expires_at: now(), paid_by: u.id, paid_at: now(), tx_id: null, created_at: now() };
  D.charges.push(ch); const t = addTx(D, { type: 'payment', user_id: u.id, shop_id: shop.id, amount: -amount, note: '', charge_id: ch.id }); ch.tx_id = t.id; k.used = true; k.tx_id = t.id;
  save(D); return { tx: txv(D, t), payer: u.display_name };
});
r('POST', '/admin-enter', async c => {
  shared.fails = shared.fails.filter(t => t > now() - 60000); if (shared.fails.length >= 10) throw new E(429, '失敗が続いたため、しばらく入れません。1分ほど待ってからお試しください');
  const code = String(c.body.code ?? '').trim(); if (!code) throw new E(401, 'コードを入力してください');
  if (code !== settings(c.D).admin_code) { // 運営コードでなければ、店舗コード(店舗アカウントのパスワード)として照合
    for (const x of c.D.users) {
      if (x.role !== 'shop' || !x.active) continue; const sh = byId(c.D, 'shops', x.shop_id); if (!sh || !sh.active) continue;
      if (await checkPw(code, x.pass_hash)) { c.setSid(x.id); return { user: uView(c.D, x) }; }
    }
    shared.fails.push(now()); throw new E(401, 'コードが違います');
  }
  const u = c.D.users.find(x => x.role === 'admin' && x.active); if (!u) throw new E(403, '運営アカウントがありません');
  c.setSid(u.id); return { user: uView(c.D, u) };
});
r('GET', '/admin/code', c => { need(c, 'admin'); return { code: settings(c.D).admin_code }; });
r('GET', '/users/names', c => { need(c, 'user', 'shop'); return { names: c.D.users.filter(u => u.role === 'user' && u.active && u.id !== c.user.id).map(u => u.display_name).sort() }; });
r('POST', '/transfer', c => {
  need(c, 'user'); const D = c.D, amount = int(c.body.amount, 1, 1000000, '金額'), note = str(c.body.note, 30, 'ひとこと');
  const to = str(c.body.to, 20, '送り先', true).toLowerCase(), r2 = D.users.find(x => x.role === 'user' && x.display_name.toLowerCase() === to), me2 = byId(D, 'users', c.user.id);
  if (!r2) throw new E(404, 'その名前の利用者は見つかりません'); if (r2.id === me2.id) throw new E(400, '自分には送金できません'); if (!r2.active) throw new E(400, 'その利用者には送金できません'); once(D, 'tf:' + c.user.id + ':' + r2.id + ':' + amount);
  delta(me2, -amount); delta(r2, amount);
  const t1 = addTx(D, { type: 'transfer', user_id: me2.id, amount: -amount, note, peer: r2.display_name, created_by: me2.id }), t2 = addTx(D, { type: 'transfer', user_id: r2.id, amount, note, peer: me2.display_name, created_by: me2.id });
  t1.pair_id = t2.id; t2.pair_id = t1.id; save(D); return { tx: txv(D, t1), balance: me2.balance, to: r2.display_name };
});
const shopAvail = (D, sid) => D.tx.filter(t => t.shop_id === sid && t.status === 'completed').reduce((a, t) => t.type === 'payment' || t.type === 'shopsend' ? a - t.amount : a, 0);
r('POST', '/shop/send', c => {
  need(c, 'shop'); const D = c.D, sh = byId(D, 'shops', c.user.shop_id); if (!sh || !sh.active) throw new E(403, 'この店舗は停止中です');
  const amount = int(c.body.amount, 1, 1000000, '金額'), note = str(c.body.note, 30, 'ひとこと'), to = str(c.body.to, 20, '送り先', true).toLowerCase();
  const u = D.users.find(x => x.role === 'user' && x.display_name.toLowerCase() === to); if (!u) throw new E(404, 'その名前の利用者は見つかりません'); if (!u.active) throw new E(400, 'その利用者には送金できません'); once(D, 'ss:' + sh.id + ':' + u.id + ':' + amount);
  delta(u, amount); const t = addTx(D, { type: 'shopsend', user_id: u.id, shop_id: sh.id, amount, note, peer: sh.name, created_by: c.user.id });
  audit(D, c.user.id, 'shop_send', `${sh.name} → ${u.display_name} ${amount}`); save(D); return { to: u.display_name, avail: shopAvail(D, sh.id), tx: txv(D, t) };
});
r('GET', '/shop/summary', c => {
  need(c, 'shop'); const ts = c.D.tx.filter(t => t.shop_id === c.user.shop_id && (t.type === 'payment' || t.type === 'shopsend')).sort((a, b) => b.id - a.id), ok = ts.filter(t => t.status === 'completed' && t.type === 'payment');
  return { shop: { name: (byId(c.D, 'shops', c.user.shop_id) || {}).name }, sales: ok.reduce((a, t) => a - t.amount, 0), avail: shopAvail(c.D, c.user.shop_id), n: ok.length, items: ts.slice(0, 100).map(t => txv(c.D, t)) };
});
r('GET', '/admin/stats', c => {
  need(c, 'admin'); const D = c.D, us = D.users.filter(u => u.role === 'user'), ok = D.tx.filter(t => t.status === 'completed'), pay = ok.filter(t => t.type === 'payment');
  return { stats: { users: us.length, circulating: us.reduce((a, u) => a + u.balance, 0), issued: ok.filter(t => ['grant', 'topup', 'adjust'].includes(t.type)).reduce((a, t) => a + t.amount, 0), spent: pay.reduce((a, t) => a - t.amount, 0), payments: pay.length }, shops: shopRows(D), recent: [...D.tx].sort((a, b) => b.id - a.id).slice(0, 10).map(t => txv(D, t)) };
});
r('GET', '/admin/shops', c => { need(c, 'admin'); return { shops: shopRows(c.D) }; });
r('POST', '/admin/shops', async c => {
  need(c, 'admin'); const name = str(c.body.name, 30, '店舗名', true), description = str(c.body.description, 100, '説明');
  if (c.D.shops.some(s => s.name === name)) throw new E(409, 'その店舗名は既に使われています');
  c.D = load(); const s = { id: nid(c.D, 'shops'), name, description, active: 1, created_at: now() }; c.D.shops.push(s);
  if (c.body.username) await newUser(c, { username: c.body.username, display_name: name, password: c.body.password, role: 'shop', shop_id: s.id }, true);
  audit(c.D, c.user.id, 'shop_create', name); save(c.D); return { id: s.id };
});
r('PATCH', '/admin/shops/:id', c => {
  need(c, 'admin'); const s = byId(c.D, 'shops', +c.p.id); if (!s) throw new E(404, '店舗が見つかりません');
  if (c.body.active !== undefined) { s.active = c.body.active ? 1 : 0; audit(c.D, c.user.id, 'shop_active', `shop#${s.id} ${c.body.active}`); }
  if (c.body.name !== undefined) s.name = str(c.body.name, 30, '店舗名', true);
  save(c.D); return { ok: true };
});
r('GET', '/admin/users', c => {
  need(c, 'admin'); const q = str(c.q.q, 40, '検索語').toLowerCase(), role = ['user', 'shop', 'admin'].includes(c.q.role) ? c.q.role : null;
  return { users: c.D.users.filter(u => (u.username.toLowerCase().includes(q) || u.display_name.toLowerCase().includes(q)) && (!role || u.role === role)).sort((a, b) => b.id - a.id).slice(0, 500).map(({ pass_hash, ...u }) => ({ ...u, shop_name: u.shop_id ? (byId(c.D, 'shops', u.shop_id) || {}).name || null : null })) };
});
r('POST', '/admin/users', async c => {
  need(c, 'admin'); const role = ['user', 'shop', 'admin'].includes(c.body.role) ? c.body.role : 'user'; let shop_id = null;
  if (role === 'shop') { shop_id = int(c.body.shop_id, 1, 1e9, '店舗'); if (!byId(c.D, 'shops', shop_id)) throw new E(404, '店舗が見つかりません'); }
  const u = await newUser(c, { ...c.body, role, shop_id }); audit(c.D, c.user.id, 'user_create', `${c.body.username} (${role})`); save(c.D); return { id: u.id };
});
r('PATCH', '/admin/users/:id', async c => {
  need(c, 'admin'); const id = +c.p.id; let u = byId(c.D, 'users', id); if (!u) throw new E(404, 'ユーザーが見つかりません');
  const b = c.body; let ph = null;
  if (b.active !== undefined) throw new E(403, 'アカウントの停止・再開はできません');
  if (b.password) { if (typeof b.password !== 'string' || b.password.length < 6 || b.password.length > 72) throw new E(400, 'パスワードは6〜72文字にしてください'); ph = await hashPw(b.password); c.D = load(); u = byId(c.D, 'users', id); }
  const dn = b.display_name ? str(b.display_name, 20, '表示名', true) : null;
  if (b.active !== undefined) { u.active = b.active ? 1 : 0; audit(c.D, c.user.id, b.active ? 'user_enable' : 'user_disable', u.username); }
  if (ph) { u.pass_hash = ph; audit(c.D, c.user.id, 'pw_reset', u.username); }
  if (dn) u.display_name = dn;
  save(c.D); return { ok: true };
});
r('POST', '/admin/grant', c => {
  need(c, 'admin'); const amount = int(c.body.amount, -1e12, 1e12, '金額'); if (amount === 0) throw new E(400, '0は指定できません');
  const note = str(c.body.note, 60, 'メモ'), un = str(c.body.username, 20, 'ID', true).toLowerCase(); once(c.D, 'g:' + un + ':' + amount);
  const u = c.D.users.find(x => x.role === 'user' && x.username.toLowerCase() === un) || c.D.users.find(x => x.role === 'user' && x.display_name.toLowerCase() === un);
  if (!u) throw new E(404, 'その名前の利用者は見つかりません'); if (!u.active) throw new E(400, '停止中のアカウントです');
  delta(u, amount); const t = addTx(c.D, { type: amount > 0 ? 'grant' : 'adjust', user_id: u.id, amount, note, created_by: c.user.id });
  audit(c.D, c.user.id, 'grant', `${u.username} ${amount} ${note}`); save(c.D); return { tx: txv(c.D, t), balance: u.balance };
});
r('GET', '/admin/backup', c => { need(c, 'admin'); return { backup: c.D }; });
r('POST', '/admin/restore', c => {
  need(c, 'admin'); const b = c.body.backup;
  if (!b || !Array.isArray(b.users) || !Array.isArray(b.tx) || !Array.isArray(b.shops) || !b.users.some(u => u.role === 'admin')) throw new E(400, 'バックアップファイルが正しくありません');
  for (const k of ['audit', 'codes', 'charges']) if (!Array.isArray(b[k])) b[k] = [];
  if (!b.settings || typeof b.settings !== 'object') b.settings = {};
  audit(b, c.user.id, 'restore', `ユーザー${b.users.length} 取引${b.tx.length}`); save(b); return { ok: true };
});
r('POST', '/admin/reset-users', c => {
  need(c, 'admin'); if (c.body.confirm !== '削除') throw new E(400, '確認の入力が違います');
  const ids = new Set(c.D.users.filter(u => u.role === 'user').map(u => u.id));
  const n = ids.size, tn = c.D.tx.filter(t => ids.has(t.user_id)).length;
  c.D.users = c.D.users.filter(u => !ids.has(u.id)); c.D.tx = c.D.tx.filter(t => !ids.has(t.user_id));
  c.D.codes = (c.D.codes || []).filter(k => !ids.has(k.user_id));
  audit(c.D, c.user.id, 'reset_users', `${n}人 取引${tn}件`); save(c.D); return { count: n, tx: tn };
});
r('POST', '/admin/zero', c => {
  need(c, 'admin'); const us = c.body.all ? c.D.users.filter(u => u.role === 'user') : c.D.users.filter(u => u.role === 'user' && u.id === +c.body.id);
  if (!us.length) throw new E(404, '利用者が見つかりません'); let n = 0;
  for (const u of us) { const b = u.balance; if (!b) continue; delta(u, -b); addTx(c.D, { type: 'adjust', user_id: u.id, amount: -b, note: '残高を0にリセット', created_by: c.user.id }); n++; }
  audit(c.D, c.user.id, 'zero', c.body.all ? `全員 ${n}人` : us[0].username); save(c.D); return { count: n };
});
r('POST', '/admin/grant-all', c => {
  need(c, 'admin'); const amount = int(c.body.amount, 1, 1e12, '金額'), note = str(c.body.note, 60, 'メモ'); once(c.D, 'ga:' + amount + ':' + note, 20000);
  const us = c.D.users.filter(u => u.role === 'user' && u.active);
  for (const u of us) { delta(u, amount); addTx(c.D, { type: 'grant', user_id: u.id, amount, note: note || '一括付与', created_by: c.user.id }); }
  audit(c.D, c.user.id, 'grant_all', `${us.length}人 ${amount} ${note}`); save(c.D); return { count: us.length };
});
r('GET', '/admin/transactions', c => { need(c, 'admin'); const off = Math.max(0, +c.q.offset || 0); return { items: txFilter(c.D, c.q).slice(off, off + 50).map(t => txv(c.D, t)) }; });
r('POST', '/admin/transactions/:id/void', c => {
  need(c, 'admin'); const reason = str(c.body.reason, 100, '理由', true), t = byId(c.D, 'tx', +c.p.id);
  if (!t) throw new E(404, '取引が見つかりません'); if (t.status === 'voided') throw new E(409, 'この取引は既に取り消されています');
  const grp = [t]; if (t.pair_id) { const p = byId(c.D, 'tx', t.pair_id); if (p && p.status === 'completed') grp.push(p); }
  const bal = {}; for (const x of grp) { const u = byId(c.D, 'users', x.user_id); bal[u.id] = (bal[u.id] ?? u.balance) - x.amount; }
  if (Object.values(bal).some(v => v < 0)) throw new E(409, '利用者の残高が不足しているため取り消せません(受け取った分を既に使用済み)。残高調整で対応してください');
  for (const x of grp) { byId(c.D, 'users', x.user_id).balance -= x.amount; Object.assign(x, { status: 'voided', void_reason: reason, voided_at: now(), voided_by: c.user.id }); }
  audit(c.D, c.user.id, 'void', `tx#${t.id} ${t.type} ${t.amount}${grp.length > 1 ? ' (送金の相手側も取消)' : ''} 理由:${reason}`); save(c.D); return { ok: true };
});
r('GET', '/admin/audit', c => { need(c, 'admin'); return { items: [...c.D.audit].sort((a, b) => b.id - a.id).slice(0, 100).map(a => ({ ...a, username: a.actor_id ? (byId(c.D, 'users', a.actor_id) || {}).username : null })) }; });
r('PUT', '/admin/settings', c => {
  need(c, 'admin'); const b = c.body, out = {};
  const color = (k, l) => { if (b[k] !== undefined) { if (!/^#[0-9a-fA-F]{6}$/.test(b[k])) throw new E(400, `${l}は #RRGGBB 形式で指定してください`); out[k] = b[k]; } };
  const text = (k, l, max, rq) => { if (b[k] !== undefined) out[k] = str(b[k], max, l, rq); };
  text('event_name', 'イベント名', 20, true); text('currency_name', '通貨名', 20, true); text('currency_unit', '単位', 6, true); text('logo_emoji', 'ロゴ絵文字', 4);
  color('color_primary', 'メインカラー'); color('color_accent', 'アクセントカラー');
  if (b.admin_code !== undefined) { out.admin_code = str(b.admin_code, 20, '運営コード', true); if (!/^[A-Za-z0-9]{4,20}$/.test(out.admin_code)) throw new E(400, '運営コードは半角英数字4〜20文字にしてください'); }
  if (b.registration_open !== undefined) out.registration_open = b.registration_open ? '1' : '0';
  if (b.initial_grant !== undefined) out.initial_grant = String(int(b.initial_grant, 0, 100000, '登録ボーナス'));
  if (b.qr_ttl_sec !== undefined) out.qr_ttl_sec = String(int(b.qr_ttl_sec, 30, 3600, 'QR有効秒数'));
  if (b.logo_data !== undefined) {
    if (b.logo_data !== '' && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.logo_data) || b.logo_data.length > 400000)) throw new E(400, 'ロゴはPNG/JPEG/WebPの約300KB以下にしてください');
    out.logo_data = b.logo_data; out.logo_v = String(now());
  }
  Object.assign(c.D.settings, out); audit(c.D, c.user.id, 'settings', Object.keys(out).join(',')); save(c.D); return { settings: pubSettings(c.D) };
});

async function ensure() {
  if (rd()) return;
  const D = { seq: {}, settings: { admin_code: io.adminCode }, users: [], shops: [], charges: [], tx: [], audit: [] };
  D.users.push({ id: nid(D, 'users'), username: io.adminId, display_name: '運営', pass_hash: await hashPw(io.adminPassword), role: 'admin', shop_id: null, balance: 0, active: 1, created_at: now() });
  if (!rd()) save(D);
}
async function handle(url, o, ses = { get: () => null, set() { } }) {
  const u = new URL(url, 'http://x'), method = (o.method || 'GET').toUpperCase(), path = u.pathname.replace(/^\/api/, '');
  try {
    await ensure(); const D = load();
    let user = null; const sid = ses.get(); if (sid) { const x = byId(D, 'users', +sid); if (x && x.active) user = x; }
    const body = o.body ? JSON.parse(o.body) : {}, q = Object.fromEntries(u.searchParams);
    for (const rt of R) {
      if (rt.m !== method) continue; const m = rt.re.exec(path); if (!m) continue;
      const p = {}; rt.keys.forEach((k, i) => p[k] = decodeURIComponent(m[i + 1]));
      const c = { D, user, body, q, p, setSid: ses.set }; const out = await rt.fn(c);
      return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new E(404, 'APIが見つかりません');
  } catch (e) {
    if (!(e instanceof E)) console.error(e);
    return new Response(JSON.stringify({ error: e instanceof E ? e.message : 'エラーが発生しました' }), { status: e.status || 500, headers: { 'Content-Type': 'application/json' } });
  }
}
return { handle, ensure, load, txFilter, txv, E };
}
if (typeof module !== 'undefined' && module.exports) module.exports = { createBackend }; else root.CanfesCore = { createBackend };
})(typeof window !== 'undefined' ? window : globalThis);

