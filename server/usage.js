// Google Maps Platform の月間利用量カウンター
// 無料枠を超える前にゲームを止めるため、課金対象になる読み込みを数える。
//
// 保存先:
//   - UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN があれば Upstash Redis（再起動しても消えない）
//   - なければ data/usage.json（Render 無料プランでは再起動で消えるので本番では非推奨）
//
// Google の無料枠は太平洋時間の毎月1日0時にリセットされるので、月の区切りもそれに合わせる。

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, '..', 'data', 'usage.json');

export const LIMITS = {
  // Dynamic Street View: 無料 5,000 パノラマ/月 → 既定で 4,500 で停止
  streetview: Number(process.env.STREETVIEW_MONTHLY_LIMIT) || 4500,
  // Dynamic Maps: 無料 10,000 読み込み/月 → 既定で 9,000 で停止
  maps: Number(process.env.MAPS_MONTHLY_LIMIT) || 9000,
};

export function monthKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  return `${y}-${m}`;
}

const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
export const storageKind = redisUrl && redisToken ? 'redis' : 'file';

async function redis(cmd) {
  const res = await fetch(redisUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${redisToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Upstash: ${data.error}`);
  return data.result;
}

// メモリ上の値（保存先の読み書きに失敗しても数え続ける）
const cache = { month: null, streetview: 0, maps: 0, loaded: false };

async function load() {
  const month = monthKey();
  if (cache.loaded && cache.month === month) return;
  cache.month = month;
  cache.streetview = 0;
  cache.maps = 0;
  try {
    if (storageKind === 'redis') {
      const [sv, mp] = await Promise.all([
        redis(['GET', `georush:${month}:streetview`]),
        redis(['GET', `georush:${month}:maps`]),
      ]);
      cache.streetview = Number(sv) || 0;
      cache.maps = Number(mp) || 0;
    } else {
      const json = JSON.parse(await fs.readFile(FILE, 'utf8'));
      if (json.month === month) {
        cache.streetview = json.streetview || 0;
        cache.maps = json.maps || 0;
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[usage] load failed:', e.message);
  }
  cache.loaded = true;
}

let writing = Promise.resolve();
async function persist(kind, n) {
  const month = cache.month;
  if (storageKind === 'redis') {
    const key = `georush:${month}:${kind}`;
    const total = await redis(['INCRBY', key, n]);
    await redis(['EXPIRE', key, 60 * 60 * 24 * 70]);
    cache[kind] = Math.max(cache[kind], Number(total) || 0); // 他インスタンス分も反映
  } else {
    writing = writing.then(async () => {
      await fs.mkdir(path.dirname(FILE), { recursive: true });
      await fs.writeFile(FILE, JSON.stringify({ month, streetview: cache.streetview, maps: cache.maps }));
    });
    await writing;
  }
}

/** 使用量を加算する */
export async function add(kind, n = 1) {
  if (n <= 0) return;
  await load();
  cache[kind] += n;
  try {
    await persist(kind, n);
  } catch (e) {
    console.warn('[usage] persist failed:', e.message);
  }
}

/** 現在の使用量と残り */
export async function snapshot() {
  await load();
  return {
    month: cache.month,
    storage: storageKind,
    streetview: { used: cache.streetview, limit: LIMITS.streetview, left: Math.max(0, LIMITS.streetview - cache.streetview) },
    maps: { used: cache.maps, limit: LIMITS.maps, left: Math.max(0, LIMITS.maps - cache.maps) },
  };
}

/** need 件分の余裕があるか */
export async function canUse(kind, need) {
  await load();
  return cache[kind] + need <= LIMITS[kind];
}
