// アカウント管理
// - 誰でも申請できるが、管理者が承認するまでログインできない
// - 承認済みアカウントだけが部屋を作れる（ホストになれる）
// - パスワードは scrypt でハッシュ化して保存する

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { DATA_DIR, storageKind, redis } from './store.js';

const scrypt = promisify(scryptCb);
const FILE = path.join(DATA_DIR, 'accounts.json');
const REDIS_KEY = 'georush:accounts';

export const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
export const STATUSES = ['pending', 'approved', 'rejected'];

// ---- 保存 ----
/** @type {Map<string, any> | null} ファイル保存時のキャッシュ */
let fileCache = null;
let writing = Promise.resolve();

async function loadFile() {
  if (fileCache) return fileCache;
  try {
    const json = JSON.parse(await fs.readFile(FILE, 'utf8'));
    fileCache = new Map(Object.entries(json));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[accounts] load failed:', e.message);
    fileCache = new Map();
  }
  return fileCache;
}
function saveFile() {
  writing = writing.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(FILE, JSON.stringify(Object.fromEntries(fileCache), null, 2));
  }).catch((e) => console.warn('[accounts] save failed:', e.message));
  return writing;
}

const key = (username) => username.toLowerCase();

export async function getAccount(username) {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) return null;
  if (storageKind === 'redis') {
    const raw = await redis(['HGET', REDIS_KEY, key(username)]);
    return raw ? JSON.parse(raw) : null;
  }
  return (await loadFile()).get(key(username)) ?? null;
}

async function putAccount(acc) {
  if (storageKind === 'redis') await redis(['HSET', REDIS_KEY, key(acc.username), JSON.stringify(acc)]);
  else { (await loadFile()).set(key(acc.username), acc); await saveFile(); }
}

export async function listAccounts() {
  let list;
  if (storageKind === 'redis') {
    const flat = (await redis(['HGETALL', REDIS_KEY])) || [];
    list = [];
    for (let i = 1; i < flat.length; i += 2) list.push(JSON.parse(flat[i]));
  } else {
    list = [...(await loadFile()).values()];
  }
  return list
    .map(({ username, status, createdAt, decidedAt }) => ({ username, status, createdAt, decidedAt: decidedAt ?? null }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteAccount(username) {
  if (storageKind === 'redis') return (await redis(['HDEL', REDIS_KEY, key(username)])) > 0;
  const m = await loadFile();
  const ok = m.delete(key(username));
  if (ok) await saveFile();
  return ok;
}

export async function setStatus(username, status) {
  if (!STATUSES.includes(status)) return false;
  const acc = await getAccount(username);
  if (!acc) return false;
  acc.status = status;
  acc.decidedAt = Date.now();
  await putAccount(acc);
  return true;
}

// ---- パスワード ----
async function hashPassword(password, salt = randomBytes(16)) {
  const hash = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}
async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const hash = await scrypt(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && timingSafeEqual(expected, hash);
}

export function validateCredentials(username, password) {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) return 'ユーザー名は半角英数字と _ - で3〜20文字にしてください';
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return 'パスワードは8〜128文字にしてください';
  return null;
}

/** 申請（承認待ちで作成） */
export async function signup(username, password) {
  const err = validateCredentials(username, password);
  if (err) return { ok: false, error: err };
  if (await getAccount(username)) return { ok: false, error: 'このユーザー名は使われています' };
  await putAccount({ username, pass: await hashPassword(password), status: 'pending', createdAt: Date.now() });
  return { ok: true };
}

/** ログイン（承認済みのみ成功） */
export async function login(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') return { ok: false, error: 'ユーザー名かパスワードが違います' };
  const acc = await getAccount(username);
  // 存在しないユーザーでも同じくらい時間をかけて、ユーザー名の有無を推測しにくくする
  const ok = acc ? await verifyPassword(password, acc.pass) : (await hashPassword(password), false);
  if (!ok) return { ok: false, error: 'ユーザー名かパスワードが違います' };
  if (acc.status === 'pending') return { ok: false, error: 'アカウントは承認待ちです。管理者の承認をお待ちください' };
  if (acc.status !== 'approved') return { ok: false, error: 'このアカウントは利用できません' };
  return { ok: true, username: acc.username };
}

/** ホストできるか（承認状態は毎回確認するので、承認を取り消せば即座に反映される） */
export async function canHost(username) {
  if (!username) return false;
  try {
    return (await getAccount(username))?.status === 'approved';
  } catch (e) {
    console.warn('[accounts] check failed:', e.message);
    return false;
  }
}

// ---- セッション（署名付きトークンを HttpOnly クッキーに入れる） ----
const SESSION_DAYS = 30;
let secret = process.env.SESSION_SECRET;
if (!secret) {
  secret = randomBytes(32).toString('hex');
  console.warn('[accounts] SESSION_SECRET が未設定です。再起動するとログインが切れます。');
}
const sign = (s) => createHmac('sha256', secret).update(s).digest('base64url');

export function makeToken(kind, subject, days = SESSION_DAYS) {
  const body = Buffer.from(JSON.stringify({ k: kind, s: subject, e: Date.now() + days * 86400_000 })).toString('base64url');
  return `${body}.${sign(body)}`;
}
export function readToken(token, kind) {
  if (typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.k !== kind || p.e < Date.now()) return null;
    return p.s;
  } catch { return null; }
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// ---- 管理者 ----
const adminPassword = process.env.ADMIN_PASSWORD || '';
export const adminEnabled = adminPassword.length >= 8;
const digest = (s) => createHash('sha256').update(String(s)).digest();
export function checkAdminPassword(password) {
  if (!adminEnabled || typeof password !== 'string') return false;
  return timingSafeEqual(digest(password), digest(adminPassword));
}
