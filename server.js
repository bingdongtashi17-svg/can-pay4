'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
const { createBackend } = require('./core.js');

const { ADMIN_ID = 'yazyuu', ADMIN_PASSWORD, ADMIN_CODE, PORT = 3000 } = process.env;
const DATA = process.env.DATA_FILE || path.join(__dirname, 'data.json');
// UPSTASH_REDIS_REST_URL / TOKEN があれば Upstash に保存し、なければ data.json に保存する
const { UPSTASH_REDIS_REST_URL: R_URL, UPSTASH_REDIS_REST_TOKEN: R_TOKEN } = process.env, R_KEY = 'canpay:data';
if (!R_URL !== !R_TOKEN) { console.error('UPSTASH_REDIS_REST_URL と UPSTASH_REDIS_REST_TOKEN は両方設定してください'); process.exit(1); }
if (process.env.RENDER && !R_URL) { console.error('Render では Upstash の設定が必要です(ファイルは消えるため)'); process.exit(1); }
async function redis(cmd) {
  const r = await fetch(R_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + R_TOKEN }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(10000) });
  const d = await r.json();
  if (!r.ok || d.error) throw new Error('Upstash: ' + (d.error || r.status));
  return d.result;
}
let cache = null, dirty = false;
const save = D => { cache = JSON.stringify(D); dirty = true; };
const B = createBackend({ rd: () => cache, save, adminId: ADMIN_ID, adminPassword: ADMIN_PASSWORD, adminCode: ADMIN_CODE });

// ログイン状態 (サーバーを再起動すると再ログインが必要)
const sessions = new Map();
// 取引が同時に来ても消えないよう、APIは1件ずつ処理する
let queue = Promise.resolve();
// 保存に成功してから返事をする。失敗したら変更を取り消す
async function persist() {
  if (R_URL) return redis(['SET', R_KEY, cache]);
  fs.writeFileSync(DATA + '.tmp', cache); fs.renameSync(DATA + '.tmp', DATA);
}
const serial = fn => {
  const p = queue.then(async () => {
    const before = cache; dirty = false;
    try { const out = await fn(); if (dirty) await persist(); return out; }
    catch (e) { cache = before; throw e; }
  });
  queue = p.catch(() => {}); return p;
};

const send = (res, status, body, type, extra = {}) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra }); res.end(body); };
const readBody = req => new Promise((ok, ng) => {
  const a = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > 10e6) { req.destroy(); ng(new Error('too large')); } else a.push(c); });
  req.on('end', () => ok(Buffer.concat(a).toString('utf8'))); req.on('error', ng);
});

function csv(q) {
  const D = B.load();
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const head = ['ID', '日時', '種別', '利用者ID', '表示名', '店舗', '金額', '状態', 'メモ', '取消理由'];
  const rows = B.txFilter(D, q).reverse().map(t => B.txv(D, t)).map(t => [t.id, new Date(t.created_at).toISOString(), t.type, t.username, t.display_name, t.shop_name, t.amount, t.status, t.note, t.void_reason].map(cell).join(','));
  return '﻿' + [head.map(cell).join(','), ...rows].join('\r\n');
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith('/api/')) {
      if (u.pathname !== '/' && u.pathname !== '/index.html') return send(res, 404, 'not found', 'text/plain');
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public/index.html')), 'text/html; charset=utf-8');
    }
    await serial(() => B.ensure());
    if (u.pathname === '/api/logo') {
      const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(B.load().settings.logo_data || '');
      return m ? send(res, 200, Buffer.from(m[2], 'base64'), m[1]) : send(res, 404, '', 'text/plain');
    }
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'canfes') return send(res, 403, '{"error":"不正なリクエストです"}', 'application/json');
    const body = await readBody(req);
    const token = req.headers['x-canpay-token']; let newToken = null;
    const ses = {
      get: () => sessions.get(token) ?? null,
      set: v => { sessions.delete(token); if (v == null) newToken = 'clear'; else { newToken = crypto.randomBytes(32).toString('base64url'); sessions.set(newToken, v); } },
    };
    if (u.pathname === '/api/admin/export.csv') {
      const D = B.load(), me = D.users.find(x => x.id === +ses.get() && x.active);
      return me && me.role === 'admin' ? send(res, 200, csv(Object.fromEntries(u.searchParams)), 'text/csv; charset=utf-8') : send(res, 403, '権限がありません', 'text/plain; charset=utf-8');
    }
    const r = await serial(() => B.handle(req.url, { method: req.method, body: body || undefined }, ses));
    send(res, r.status, await r.text(), 'application/json; charset=utf-8', newToken ? { 'X-Canpay-Token': newToken } : {});
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, '{"error":"エラーが発生しました"}', 'application/json'); }
});
(async () => {
  // 読み込みに失敗したら起動しない(空のデータで上書きしないため)
  cache = R_URL ? await redis(['GET', R_KEY]) : fs.existsSync(DATA) ? fs.readFileSync(DATA, 'utf8') : null;
  if (!cache && (!ADMIN_PASSWORD || !/^[A-Za-z0-9]{4,20}$/.test(ADMIN_CODE || ''))) {
    console.error('初回は ADMIN_PASSWORD と ADMIN_CODE(半角英数字4〜20文字) を設定してください'); process.exit(1);
  }
  server.listen(PORT, () => console.log('Canpay: http://localhost:' + PORT));
})().catch(e => { console.error(e.message); process.exit(1); });
