import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { attachGame, REGIONS } from './game.js';
import { activeProvider, warmUp } from './locations.js';
import * as usage from './usage.js';
import { authRouter } from './auth.js';
import { adminEnabled } from './accounts.js';
import { storageKind, checkStorage } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1); // Render などのプロキシ越しでも利用者のIPでレート制限する
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });

const { rooms } = attachGame(io);
warmUp();

app.use('/api', authRouter());

app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

// 今月の Google Maps 利用量（課金防止の確認用）
app.get('/usage.json', async (_req, res) => {
  if (activeProvider() !== 'google') return res.json({ provider: activeProvider() });
  res.json({ provider: 'google', ...(await usage.snapshot()) });
});

app.get('/config.json', (_req, res) => {
  res.json({
    provider: activeProvider(),
    // Mapillary のクライアントトークンはブラウザから使う前提の公開用トークン
    mapillaryToken: activeProvider() === 'mapillary' ? process.env.MAPILLARY_TOKEN : null,
    // ブラウザ用キー（Google Cloud で HTTP リファラー制限をかけること）
    googleMapsKey: activeProvider() === 'google' ? process.env.GOOGLE_MAPS_API_KEY : null,
    regions: Object.fromEntries(Object.entries(REGIONS).map(([k, v]) => [k, v.label])),
  });
});

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

if (activeProvider() === 'google') {
  usage.snapshot().then((u) => console.log(`[usage] ${u.month} streetview ${u.streetview.used}/${u.streetview.limit}, maps ${u.maps.used}/${u.maps.limit} (storage: ${u.storage})`));
}

if (!adminEnabled) console.warn('[accounts] ADMIN_PASSWORD が未設定です。アカウントの承認ができません（/admin が無効）。');
if (storageKind === 'file') console.warn('[accounts] アカウントは data/accounts.json に保存されます（Render 無料プランでは再起動で消えます。Upstash Redis の設定を推奨）。');
checkStorage();

server.listen(PORT, () => {
  console.log(`GeoRush listening on http://localhost:${PORT} (provider: ${activeProvider()})`);
});
