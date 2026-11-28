// 永続化の共通部分
//   - UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN があれば Upstash Redis（再起動しても消えない）
//   - なければ data/ 以下の JSON ファイル（Render 無料プランでは再起動で消えるので本番では非推奨）

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, '..', 'data');

const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
export const storageKind = redisUrl && redisToken ? 'redis' : 'file';

/** 保存先（Upstash）との通信エラー */
export class StorageError extends Error {}

export async function redis(cmd) {
  try {
    return await redisRaw(cmd);
  } catch (e) {
    throw new StorageError(e.message);
  }
}

async function redisRaw(cmd) {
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

/** 起動時に保存先へ接続できるか確認し、問題があれば原因をログに出す */
export async function checkStorage() {
  if (storageKind !== 'redis') return;
  if (!/^https:\/\//.test(redisUrl)) {
    console.error('[store] UPSTASH_REDIS_REST_URL は https:// で始まる REST URL を設定してください（redis:// や rediss:// の URL ではありません）。Upstash の管理画面の「REST API」欄にあります。');
    return;
  }
  try {
    const pong = await redisRaw(['PING']);
    console.log(`[store] Upstash Redis に接続しました (${pong})`);
  } catch (e) {
    console.error(`[store] Upstash Redis に接続できません: ${e.message}（UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN を確認してください）`);
  }
}
