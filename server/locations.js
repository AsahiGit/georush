// ロケーション（出題地点）の取得
// - MAPILLARY_TOKEN があれば Mapillary の路上画像（360°含む）
// - なければ Wikimedia Commons の位置情報付き写真（APIキー不要）

const UA = 'GeoRush/1.0 (location guessing game; Node.js)';

// [緯度, 経度] の出題候補。ここを中心にランダムにずらして画像を探す。
const SEEDS = {
  world: [
    // ヨーロッパ
    [48.857, 2.352], [51.507, -0.128], [52.52, 13.405], [41.902, 12.496], [40.417, -3.704],
    [38.722, -9.139], [52.370, 4.895], [50.850, 4.352], [47.498, 19.040], [50.075, 14.438],
    [48.208, 16.373], [59.329, 18.069], [59.913, 10.752], [60.170, 24.938], [55.676, 12.568],
    [53.349, -6.260], [55.953, -3.188], [45.464, 9.190], [43.769, 11.256], [40.852, 14.268],
    [41.385, 2.173], [37.389, -5.984], [43.296, 5.370], [45.764, 4.836], [47.376, 8.541],
    [46.948, 7.447], [52.230, 21.012], [50.065, 19.945], [44.426, 26.103], [42.698, 23.322],
    [37.984, 23.728], [41.008, 28.978], [64.147, -21.942], [54.687, 25.280], [56.949, 24.106],
    [59.437, 24.754], [45.815, 15.982], [44.787, 20.457], [50.450, 30.523], [43.238, 76.946],
    // 北米
    [40.713, -74.006], [34.052, -118.244], [41.878, -87.630], [29.760, -95.370], [37.775, -122.419],
    [47.606, -122.332], [25.762, -80.192], [39.739, -104.990], [33.749, -84.388], [42.360, -71.059],
    [36.170, -115.140], [45.501, -73.567], [43.653, -79.383], [49.283, -123.121], [51.045, -114.057],
    [46.813, -71.208], [44.977, -93.265], [35.227, -80.843], [32.715, -117.161], [21.307, -157.858],
    [61.218, -149.900], [19.433, -99.133], [20.659, -103.349], [21.161, -86.851], [25.687, -100.316],
    // 中南米
    [-23.551, -46.633], [-22.907, -43.173], [-34.604, -58.382], [-33.449, -70.669], [-12.046, -77.043],
    [4.711, -74.072], [-0.180, -78.468], [10.481, -66.904], [-34.901, -56.165], [-16.500, -68.150],
    [9.928, -84.091], [14.634, -90.507], [18.486, -69.931], [-25.264, -57.576], [-3.119, -60.022],
    // アジア
    [37.567, 126.978], [35.180, 129.075], [25.033, 121.565], [22.320, 114.169], [1.352, 103.820],
    [13.756, 100.502], [18.788, 98.985], [21.028, 105.854], [10.823, 106.630], [3.139, 101.687],
    [-6.209, 106.846], [-8.409, 115.189], [14.600, 120.984], [10.316, 123.885], [11.556, 104.928],
    [28.614, 77.209], [19.076, 72.878], [12.972, 77.595], [6.927, 79.861], [27.717, 85.324],
    [23.811, 90.413], [41.299, 69.240], [47.886, 106.906], [25.205, 55.271], [31.768, 35.214],
    [32.085, 34.782], [31.950, 35.933], [33.894, 35.502], [41.716, 44.783], [40.179, 44.499],
    [39.920, 32.854], [38.423, 27.143], [24.713, 46.675], [39.904, 116.407], [31.230, 121.474],
    // オセアニア
    [-33.869, 151.209], [-37.814, 144.963], [-27.470, 153.026], [-31.950, 115.860], [-34.929, 138.601],
    [-42.882, 147.327], [-36.848, 174.763], [-41.287, 174.776], [-43.532, 172.637], [-45.031, 168.663],
    [-12.463, 130.846], [-18.142, 178.441],
    // アフリカ
    [-33.925, 18.424], [-26.204, 28.047], [-29.858, 31.022], [-1.292, 36.822], [-6.792, 39.208],
    [5.603, -0.187], [6.524, 3.379], [14.716, -17.467], [33.573, -7.590], [31.629, -7.981],
    [36.806, 10.181], [30.044, 31.236], [9.025, 38.747], [0.347, 32.582], [-1.944, 30.062],
    [-22.560, 17.083], [-24.628, 25.923], [-18.879, 47.508], [-20.160, 57.501], [-15.387, 28.322],
  ],
  japan: [
    [35.681, 139.767], [35.659, 139.700], [35.710, 139.810], [35.443, 139.638], [35.861, 139.645],
    [35.607, 140.106], [35.320, 139.550], [36.391, 139.060], [36.555, 139.883], [36.341, 140.447],
    [34.702, 135.496], [34.986, 135.758], [34.690, 135.196], [34.685, 135.805], [34.226, 135.167],
    [35.170, 136.881], [34.975, 138.383], [34.711, 137.726], [35.391, 136.722], [34.730, 136.508],
    [36.561, 136.656], [36.695, 137.213], [36.065, 136.222], [36.648, 138.195], [35.662, 138.568],
    [37.902, 139.023], [38.268, 140.870], [39.720, 140.103], [39.702, 141.154], [40.822, 140.747],
    [38.240, 140.363], [37.750, 140.468], [43.062, 141.354], [43.771, 142.365], [41.769, 140.729],
    [42.985, 144.381], [42.923, 143.196], [34.396, 132.459], [34.655, 133.919], [35.468, 133.051],
    [35.501, 134.235], [34.186, 131.471], [34.340, 134.043], [33.839, 132.765], [33.559, 133.531],
    [34.066, 134.559], [33.590, 130.401], [32.803, 130.708], [32.750, 129.878], [33.249, 130.299],
    [33.238, 131.613], [31.911, 131.424], [31.596, 130.557], [26.212, 127.681], [24.341, 124.156],
  ],
};

const JITTER = { world: 0.15, japan: 0.08 };

// 場所の手がかりにならない写真（人物・物撮り・宇宙写真など）をタイトルで除外
const BAD_WORDS = [
  'portraits?', 'logos?', 'maps?', 'flags?', 'coat.?of.?arms', 'signature', 'plans?', 'diagram', 'documents?',
  'posters?', 'menu', 'tickets?', 'screenshot', 'selfie', 'interview', 'awards?', 'conference', 'meeting',
  'books?', 'labels?', 'stamps?', 'coins?', 'banknotes?', 'ISS\\d+', 'NASA', 'view of earth', 'astronauts?',
  'flowers?', 'dahlia', 'roses?', 'orchids?', 'insects?', 'birds?', 'butterfl\\w*', 'moths?', 'beetles?', 'spiders?',
  'fung\\w*', 'mushrooms?', 'macro', 'close.?up', 'food', 'dish', 'cakes?', 'cats?', 'dogs?', 'specimens?',
  'herbarium', 'museum', 'exhibit\\w*', 'paintings?', 'sculptures?', 'statues?', 'navire', 'ships?', 'vessels?',
  'aircraft', 'airplanes?', 'cockpit', 'interior', 'inside', 'concerts?', 'match', 'players?', 'team',
  'football', 'wedding', 'protests?', 'speech', 'honou?rable', 'MP', 'minister', 'president', 'mayor',
  'actor', 'actress', 'singer', 'musician', 'politician', 'headshot', 'cosplay',
];
const BAD_TITLE = new RegExp(`\\b(?:${BAD_WORDS.join('|')})\\b`, 'i');

export function activeProvider() {
  if (process.env.GOOGLE_MAPS_API_KEY && process.env.GOOGLE_SERVER_KEY) return 'google';
  return process.env.MAPILLARY_TOKEN ? 'mapillary' : 'commons';
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function jitter([lat, lng], amount) {
  return [lat + (Math.random() * 2 - 1) * amount, lng + (Math.random() * 2 - 1) * amount];
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fromCommons([lat, lng]) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', generator: 'geosearch',
    ggscoord: `${lat}|${lng}`, ggsradius: '10000', ggsnamespace: '6', ggslimit: '50',
    prop: 'coordinates|imageinfo', colimit: 'max', iiprop: 'url|size|mime', iiurlwidth: '1600',
  });
  const data = await getJson(`https://commons.wikimedia.org/w/api.php?${params}`);
  const pages = Object.values(data?.query?.pages ?? {});
  const candidates = pages.filter((p) => {
    const info = p.imageinfo?.[0];
    const coord = p.coordinates?.[0];
    if (!info || !coord || !info.thumburl) return false;
    if (info.mime !== 'image/jpeg') return false;
    if (BAD_TITLE.test(p.title)) return false;
    const ratio = info.width / info.height;
    return info.width >= 1000 && ratio >= 1.2 && ratio <= 2.6;
  });
  if (!candidates.length) return null;
  const p = candidates[Math.floor(Math.random() * candidates.length)];
  const info = p.imageinfo[0];
  return {
    key: `commons:${p.pageid}`,
    lat: p.coordinates[0].lat,
    lng: p.coordinates[0].lon,
    image: { type: 'photo', url: info.thumburl },
    // タイトルは場所のヒントになるので結果発表時のみ表示
    credit: { label: p.title.replace(/^File:/, ''), url: info.descriptionurl },
  };
}

async function fromMapillary([lat, lng]) {
  const d = 0.02;
  const params = new URLSearchParams({
    access_token: process.env.MAPILLARY_TOKEN,
    fields: 'id,computed_geometry,is_pano',
    bbox: [lng - d, lat - d, lng + d, lat + d].join(','),
    limit: '100',
  });
  const data = await getJson(`https://graph.mapillary.com/images?${params}`);
  const imgs = (data?.data ?? []).filter((i) => i.computed_geometry?.coordinates);
  if (!imgs.length) return null;
  const panos = imgs.filter((i) => i.is_pano);
  const pool = panos.length ? panos : imgs;
  const img = pool[Math.floor(Math.random() * pool.length)];
  const [ilng, ilat] = img.computed_geometry.coordinates;
  return {
    key: `mly:${img.id}`,
    lat: ilat,
    lng: ilng,
    image: { type: 'mapillary', id: img.id },
    credit: { label: 'Mapillary', url: `https://www.mapillary.com/app/?pKey=${img.id}` },
  };
}

// Google ストリートビュー: メタデータAPI（無料・課金対象外）で実在するパノラマを探す
// 半径が大きいと Google 側で UNKNOWN_ERROR（一時的な失敗）になりやすいので、失敗したら半径を狭めて再試行する
const GSV_RADII = { world: [25000, 5000, 1000], japan: [3000, 1000] };
async function googleMetadata(lat, lng, radius) {
  const params = new URLSearchParams({
    location: `${lat.toFixed(5)},${lng.toFixed(5)}`,
    radius: String(radius),
    source: 'outdoor',
    key: process.env.GOOGLE_SERVER_KEY,
  });
  return getJson(`https://maps.googleapis.com/maps/api/streetview/metadata?${params}`);
}

async function fromGoogle([lat, lng], region) {
  const japan = region === 'japan';
  [lat, lng] = jitter([lat, lng], japan ? 0.2 : 1.0);
  let data;
  for (const radius of GSV_RADII[japan ? 'japan' : 'world']) {
    data = await googleMetadata(lat, lng, radius);
    if (data.status !== 'UNKNOWN_ERROR') break;
  }
  if (data.status === 'ZERO_RESULTS' || data.status === 'NOT_FOUND') return null;
  if (data.status === 'OVER_QUERY_LIMIT') throw new Error('HTTP 429');
  if (data.status === 'UNKNOWN_ERROR') throw new TransientError('Street View metadata: UNKNOWN_ERROR');
  if (data.status !== 'OK') throw new Error(`Street View metadata: ${data.status} ${data.error_message ?? ''}`);
  // 個人投稿の360°写真（室内・ドローン等）を避け、Google 撮影分だけを使う
  if (!/Google/i.test(data.copyright ?? '')) return null;
  return {
    key: `gsv:${data.pano_id}`,
    lat: data.location.lat,
    lng: data.location.lng,
    image: { type: 'google', pano: data.pano_id },
    credit: {
      label: 'Google ストリートビューで開く',
      url: `https://www.google.com/maps/@?api=1&map_action=pano&pano=${encodeURIComponent(data.pano_id)}`,
    },
  };
}

/** 再試行すれば通る可能性がある失敗（間隔を空けて続ける） */
class TransientError extends Error {}

// 同じ警告が大量に出ないよう、1分ごとにまとめて出力する
const warnCounts = new Map();
function warnOnce(msg) {
  const n = warnCounts.get(msg) ?? 0;
  warnCounts.set(msg, n + 1);
  if (n === 0) console.warn('[locations]', msg);
}
setInterval(() => {
  for (const [msg, n] of warnCounts) if (n > 1) console.warn(`[locations] ${msg}（直近1分で ${n} 回）`);
  warnCounts.clear();
}, 60_000).unref();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POOL_TARGET = 40;
const pools = {};

function fetcherFor() {
  return { google: fromGoogle, mapillary: fromMapillary, commons: fromCommons }[activeProvider()];
}

function getPool(region) {
  if (!pools[region]) pools[region] = { items: [], keys: new Set(), queue: [], filling: false };
  return pools[region];
}

/** 1件取得を試みる。失敗時は null、レート制限なら 'rate' */
async function tryOne(region) {
  const pool = getPool(region);
  const seeds = SEEDS[region] ?? SEEDS.world;
  if (!pool.queue.length) pool.queue = shuffle([...seeds]);
  const seed = pool.queue.pop();
  try {
    return await fetcherFor()(jitter(seed, JITTER[region] ?? 0.15), region);
  } catch (e) {
    if (String(e.message).includes('429')) return 'rate';
    warnOnce(e.message);
    // 一時的な失敗が続くときは、レート制限と同じく間隔を広げて再試行する
    if (e instanceof TransientError) return 'rate';
    return null;
  }
}

function addToPool(region, loc) {
  const pool = getPool(region);
  if (!loc || loc === 'rate' || pool.keys.has(loc.key)) return false;
  pool.keys.add(loc.key);
  pool.items.push(loc);
  return true;
}

/** バックグラウンドでプールを補充（APIに優しく1件ずつ） */
async function fill(region) {
  const pool = getPool(region);
  if (pool.filling) return;
  pool.filling = true;
  let backoff = 1000;
  try {
    while (pool.items.length < POOL_TARGET) {
      const loc = await tryOne(region);
      if (loc === 'rate') {
        backoff = Math.min(backoff * 2, 60_000);
      } else {
        backoff = activeProvider() === 'commons' ? 600 : 200;
        addToPool(region, loc);
      }
      await sleep(backoff);
    }
  } finally {
    pool.filling = false;
  }
}

export function warmUp() {
  for (const region of Object.keys(SEEDS)) fill(region);
}

/** count 件のロケーションを取得（足りなければ取れた分だけ返す） */
export async function fetchLocations(region, count) {
  if (!SEEDS[region]) region = 'world';
  const pool = getPool(region);
  const deadline = Date.now() + 25_000;
  // プールが足りなければその場で補充（最大25秒）
  while (pool.items.length < count && Date.now() < deadline) {
    const loc = await tryOne(region);
    if (loc === 'rate') await sleep(3000);
    else addToPool(region, loc);
  }
  shuffle(pool.items);
  const picked = pool.items.splice(0, count);
  fill(region); // 使った分を補充
  return picked;
}
