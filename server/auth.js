import express from 'express';
import * as accounts from './accounts.js';
import { StorageError } from './store.js';

export const SESSION_COOKIE = 'georush_session';
const ADMIN_COOKIE = 'georush_admin';
const secureCookies = process.env.NODE_ENV === 'production';

function setCookie(res, name, value, maxAgeSec) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (secureCookies) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
const clearCookie = (res, name) => setCookie(res, name, '', 0);

/** クッキーからログイン中のユーザー名を取り出す（署名のみ確認。承認状態は呼び出し側で確認） */
export function sessionUser(cookieHeader) {
  return accounts.readToken(accounts.parseCookies(cookieHeader)[SESSION_COOKIE], 'user');
}
const isAdmin = (req) => accounts.readToken(accounts.parseCookies(req.headers.cookie)[ADMIN_COOKIE], 'admin') === 'admin';

/** IPごとの簡易レート制限 */
function rateLimit(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, windowMs).unref();
  return (req, res, next) => {
    const now = Date.now();
    const k = req.ip;
    let h = hits.get(k);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(k, h); }
    if (++h.n > max) return res.status(429).json({ ok: false, error: '試行回数が多すぎます。しばらくしてからお試しください' });
    next();
  };
}

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('[auth]', e);
  const error = e instanceof StorageError
    ? 'アカウントの保存先（Upstash Redis）に接続できません。サーバーの環境変数とログを確認してください'
    : 'サーバーエラーが発生しました';
  res.status(500).json({ ok: false, error });
});

export function authRouter() {
  const r = express.Router();
  r.use(express.json({ limit: '4kb' }));
  // JSON 以外の POST は拒否（他サイトのフォームからの送信を防ぐ）
  r.use((req, res, next) => {
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({ ok: false, error: 'Unsupported' });
    next();
  });

  // ---- 一般ユーザー ----
  r.get('/me', wrap(async (req, res) => {
    const user = sessionUser(req.headers.cookie);
    const ok = await accounts.canHost(user);
    if (user && !ok) clearCookie(res, SESSION_COOKIE);
    res.json({ user: ok ? user : null });
  }));

  r.post('/signup', rateLimit(5, 60 * 60 * 1000), wrap(async (req, res) => {
    const result = await accounts.signup(req.body?.username, req.body?.password);
    if (result.ok) console.log(`[accounts] 新しい申請: ${req.body.username}`);
    res.status(result.ok ? 200 : 400).json(result);
  }));

  r.post('/login', rateLimit(10, 10 * 60 * 1000), wrap(async (req, res) => {
    const result = await accounts.login(req.body?.username, req.body?.password);
    if (!result.ok) return res.status(401).json(result);
    setCookie(res, SESSION_COOKIE, accounts.makeToken('user', result.username), 30 * 86400);
    res.json({ ok: true, user: result.username });
  }));

  r.post('/logout', (req, res) => { clearCookie(res, SESSION_COOKIE); res.json({ ok: true }); });

  // ---- 管理者 ----
  r.get('/admin/me', (req, res) => res.json({ enabled: accounts.adminEnabled, admin: accounts.adminEnabled && isAdmin(req) }));

  r.post('/admin/login', rateLimit(5, 15 * 60 * 1000), (req, res) => {
    if (!accounts.adminEnabled) return res.status(403).json({ ok: false, error: '管理画面は無効です（ADMIN_PASSWORD を8文字以上で設定してください）' });
    if (!accounts.checkAdminPassword(req.body?.password)) return res.status(401).json({ ok: false, error: 'パスワードが違います' });
    setCookie(res, ADMIN_COOKIE, accounts.makeToken('admin', 'admin', 1), 86400);
    res.json({ ok: true });
  });
  r.post('/admin/logout', (req, res) => { clearCookie(res, ADMIN_COOKIE); res.json({ ok: true }); });

  const adminOnly = (req, res, next) => (accounts.adminEnabled && isAdmin(req) ? next() : res.status(401).json({ ok: false, error: '管理者としてログインしてください' }));

  r.get('/admin/accounts', adminOnly, wrap(async (req, res) => {
    res.json({ ok: true, accounts: await accounts.listAccounts() });
  }));

  r.post('/admin/accounts/:username/:action', adminOnly, wrap(async (req, res) => {
    const { username, action } = req.params;
    let ok;
    if (action === 'approve') ok = await accounts.setStatus(username, 'approved');
    else if (action === 'reject') ok = await accounts.setStatus(username, 'rejected');
    else if (action === 'delete') ok = await accounts.deleteAccount(username);
    else return res.status(400).json({ ok: false, error: '不明な操作です' });
    if (ok) console.log(`[accounts] ${username}: ${action}`);
    res.status(ok ? 200 : 404).json(ok ? { ok: true } : { ok: false, error: 'アカウントが見つかりません' });
  }));

  return r;
}
