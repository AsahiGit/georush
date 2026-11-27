import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { attachGame, REGIONS } from './game.js';
import { activeProvider, warmUp } from './locations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });

const { rooms } = attachGame(io);
warmUp();

app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

app.get('/config.json', (_req, res) => {
  res.json({
    provider: activeProvider(),
    // Mapillary のクライアントトークンはブラウザから使う前提の公開用トークン
    mapillaryToken: activeProvider() === 'mapillary' ? process.env.MAPILLARY_TOKEN : null,
    regions: Object.fromEntries(Object.entries(REGIONS).map(([k, v]) => [k, v.label])),
  });
});

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

server.listen(PORT, () => {
  console.log(`GeoRush listening on http://localhost:${PORT} (provider: ${activeProvider()})`);
});
