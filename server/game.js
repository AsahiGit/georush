import { randomUUID } from 'node:crypto';
import { fetchLocations, activeProvider } from './locations.js';
import * as usage from './usage.js';
import { canHost } from './accounts.js';
import { sessionUser } from './auth.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 16;
const MAX_SCORE = 5000;

export const REGIONS = {
  world: { label: '世界', scaleKm: 2000 },
  japan: { label: '日本', scaleKm: 150 },
};
const TIME_LIMITS = [0, 30, 60, 90, 120, 180, 300];
const MODES = ['move', 'nomove', 'nmpz'];
const SPEEDUP_SECONDS = 15;
// 1回のページ表示で作られる Google 地図の数（回答用 + 結果用）
const MAPS_PER_CLIENT = 2;
const metered = () => activeProvider() === 'google';

export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function scoreFor(km, scaleKm) {
  if (km < 0.025) return MAX_SCORE;
  return Math.round(MAX_SCORE * Math.exp(-km / scaleKm));
}

const cleanName = (n) => String(n ?? '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Player';
const isFn = (f) => typeof f === 'function';

export function attachGame(io) {
  /** @type {Map<string, any>} */
  const rooms = new Map();

  function genCode() {
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    } while (rooms.has(code));
    return code;
  }

  function publicState(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      hostConnected: [...room.players.values()].some((p) => p.id === room.hostId && p.connected),
      state: room.state,
      settings: room.settings,
      round: room.roundIndex + 1,
      totalRounds: room.locations.length || room.settings.rounds,
      remainingMs: room.roundEndsAt ? Math.max(0, room.roundEndsAt - Date.now()) : null,
      error: room.error,
      provider: activeProvider(),
      usageLeft: room.usageLeft ?? null,
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        connected: p.connected,
        hasGuessed: room.state === 'round' && !!p.guess,
      })),
    };
  }

  const broadcast = (room) => io.to(room.code).emit('room_state', publicState(room));

  function roundPayload(room) {
    const loc = room.locations[room.roundIndex];
    return {
      round: room.roundIndex + 1,
      total: room.locations.length,
      region: room.settings.region,
      mode: room.settings.mode,
      image: loc.image,
      remainingMs: room.roundEndsAt ? Math.max(0, room.roundEndsAt - Date.now()) : null,
    };
  }

  function removePlayer(room, player) {
    clearTimeout(player.removeTimer);
    room.players.delete(player.secret);
    if (room.players.size === 0) {
      clearTimeout(room.timer);
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === player.id) {
      // ホストを引き継げるのは承認済みアカウントでログインしているプレイヤーだけ
      const hosts = [...room.players.values()].filter((p) => p.canHost);
      const next = hosts.find((p) => p.connected) ?? hosts[0];
      if (next) room.hostId = next.id;
    }
    maybeEndRound(room);
    broadcast(room);
  }

  /** ラウンド開始前に無料枠を確認し、足りなければゲームを終了する */
  async function guardedStartRound(room, index) {
    if (metered()) {
      const n = [...room.players.values()].filter((p) => p.connected).length;
      if (!(await usage.canUse('streetview', n))) {
        room.state = 'final';
        room.error = 'Google ストリートビューの今月の無料枠の上限に近づいたため、ゲームを終了しました。来月1日（太平洋時間）にリセットされます。';
        await refreshUsage(room);
        broadcast(room);
        return;
      }
      usage.add('streetview', n);
    }
    startRound(room, index);
  }

  async function refreshUsage(room) {
    if (!metered()) return;
    const s = await usage.snapshot();
    room.usageLeft = { streetview: s.streetview.left, maps: s.maps.left };
  }

  function startRound(room, index) {
    room.roundIndex = index;
    room.state = 'round';
    for (const p of room.players.values()) p.guess = null;
    clearTimeout(room.timer);
    const t = room.settings.timeLimit;
    room.roundEndsAt = t > 0 ? Date.now() + t * 1000 : null;
    if (t > 0) room.timer = setTimeout(() => endRound(room), t * 1000 + 500);
    io.to(room.code).emit('round_start', roundPayload(room));
    broadcast(room);
  }

  /** 誰かが回答したら残り時間を短縮（設定がオンのとき） */
  function speedUp(room) {
    if (!room.settings.speedup || room.state !== 'round') return;
    const limit = Date.now() + SPEEDUP_SECONDS * 1000;
    if (room.roundEndsAt && room.roundEndsAt <= limit) return;
    const unanswered = [...room.players.values()].filter((p) => p.connected && !p.guess).length;
    if (unanswered === 0) return;
    room.roundEndsAt = limit;
    clearTimeout(room.timer);
    room.timer = setTimeout(() => endRound(room), SPEEDUP_SECONDS * 1000 + 500);
    io.to(room.code).emit('timer_update', { remainingMs: SPEEDUP_SECONDS * 1000 });
  }

  function maybeEndRound(room) {
    if (room.state !== 'round') return;
    const active = [...room.players.values()].filter((p) => p.connected);
    if (active.length > 0 && active.every((p) => p.guess)) endRound(room);
  }

  function endRound(room) {
    if (room.state !== 'round') return;
    clearTimeout(room.timer);
    room.roundEndsAt = null;
    const loc = room.locations[room.roundIndex];
    const scale = REGIONS[room.settings.region].scaleKm;
    const guesses = [...room.players.values()].map((p) => {
      let distanceKm = null;
      let points = 0;
      if (p.guess) {
        distanceKm = haversineKm(p.guess, loc);
        points = scoreFor(distanceKm, scale);
      }
      p.score += points;
      return { id: p.id, name: p.name, guess: p.guess, distanceKm, points, total: p.score };
    });
    guesses.sort((a, b) => b.points - a.points);
    room.state = 'result';
    room.lastResult = {
      round: room.roundIndex + 1,
      total: room.locations.length,
      isLast: room.roundIndex + 1 >= room.locations.length,
      location: { lat: loc.lat, lng: loc.lng },
      credit: loc.credit,
      guesses,
    };
    io.to(room.code).emit('round_result', room.lastResult);
    broadcast(room);
  }

  async function startGame(room) {
    room.state = 'loading';
    room.error = null;
    room.locations = [];
    room.roundIndex = -1;
    for (const p of room.players.values()) {
      p.score = 0;
      p.guess = null;
    }
    broadcast(room);
    let locations = [];
    try {
      locations = await fetchLocations(room.settings.region, room.settings.rounds);
    } catch (e) {
      console.error('[startGame]', e);
    }
    if (!rooms.has(room.code)) return; // 待っている間に部屋が消えた
    if (metered()) {
      const n = [...room.players.values()].filter((p) => p.connected).length;
      const okMaps = await usage.canUse('maps', n * MAPS_PER_CLIENT);
      if (!okMaps) {
        await refreshUsage(room);
        room.state = 'lobby';
        room.error = 'Google マップの今月の無料枠の上限に近づいたため、ゲームを開始できません。来月1日（太平洋時間）にリセットされます。';
        broadcast(room);
        return;
      }
      if (!(await usage.canUse('streetview', n * locations.length))) {
        await refreshUsage(room);
        room.state = 'lobby';
        room.error = `Google ストリートビューの今月の無料枠が足りません（残り ${room.usageLeft.streetview} パノラマ、このゲームで最大 ${n * locations.length} 必要）。ラウンド数を減らすか、来月までお待ちください。`;
        broadcast(room);
        return;
      }
    }
    if (!locations.length) {
      room.state = 'lobby';
      room.error = '出題地点を取得できませんでした。もう一度お試しください。';
      broadcast(room);
      return;
    }
    room.locations = locations;
    await guardedStartRound(room, 0);
  }

  io.on('connection', (socket) => {
    /** @type {{room: any, player: any} | null} */
    let current = null;

    const requireHost = () => current && current.room.hostId === current.player.id;
    // ログイン状態は接続時のクッキーで判定（ログイン・ログアウト後はクライアントが再接続する）
    const user = sessionUser(socket.handshake.headers.cookie);
    const hostOk = canHost(user);

    async function attach(room, player) {
      if (current && current.room !== room) leave();
      player.canHost = await hostOk;
      player.socketId = socket.id;
      player.connected = true;
      clearTimeout(player.removeTimer);
      current = { room, player };
      // ホストが切断中なら、接続してきたプレイヤーに引き継ぐ
      const host = [...room.players.values()].find((p) => p.id === room.hostId);
      if ((!host || !host.connected) && player.canHost) room.hostId = player.id;
      socket.join(room.code);
      broadcast(room);
      if (metered()) refreshUsage(room).then(() => broadcast(room));
      if (room.state === 'round') {
        // 途中参加・再接続でもパノラマを1回読み込むので数える
        if (metered()) usage.add('streetview', 1);
        socket.emit('round_start', { ...roundPayload(room), alreadyGuessed: !!player.guess });
      }
      if (room.state === 'result' && room.lastResult) socket.emit('round_result', room.lastResult);
    }

    function leave() {
      if (!current) return;
      const { room, player } = current;
      socket.leave(room.code);
      current = null;
      if (rooms.has(room.code)) removePlayer(room, player);
    }

    socket.on('create_room', async (data, ack) => {
      if (!isFn(ack)) return;
      if (!user) return ack({ ok: false, error: '部屋を作るにはログインが必要です', needLogin: true });
      if (!(await canHost(user))) return ack({ ok: false, error: 'このアカウントでは部屋を作れません（承認が取り消された可能性があります）', needLogin: true });
      const secret = typeof data?.secret === 'string' ? data.secret.slice(0, 64) : randomUUID();
      const code = genCode();
      const player = { id: randomUUID().slice(0, 8), secret, name: cleanName(data?.name), score: 0, guess: null, connected: true };
      const room = {
        code,
        hostId: player.id,
        state: 'lobby',
        settings: { rounds: 5, timeLimit: 120, region: 'world', mode: 'move', speedup: false },
        players: new Map([[secret, player]]),
        locations: [],
        roundIndex: -1,
        roundEndsAt: null,
        timer: null,
        error: null,
        lastResult: null,
      };
      rooms.set(code, room);
      await attach(room, player);
      ack({ ok: true, code, playerId: player.id });
    });

    socket.on('join_room', async (data, ack) => {
      if (!isFn(ack)) return;
      const code = String(data?.code ?? '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) return ack({ ok: false, error: '部屋が見つかりません' });
      const secret = typeof data?.secret === 'string' ? data.secret.slice(0, 64) : randomUUID();
      let player = room.players.get(secret);
      if (!player) {
        if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: '満員です' });
        player = { id: randomUUID().slice(0, 8), secret, name: cleanName(data?.name), score: 0, guess: null, connected: true };
        room.players.set(secret, player);
      } else if (data?.name) {
        player.name = cleanName(data.name);
      }
      await attach(room, player);
      ack({ ok: true, code, playerId: player.id });
    });

    socket.on('leave_room', () => leave());

    // ブラウザが Google 地図を作ったことの報告（1接続あたり最大 MAPS_PER_CLIENT 回まで数える）
    socket.data.mapsCounted = 0;
    socket.on('map_created', () => {
      if (!metered() || socket.data.mapsCounted >= MAPS_PER_CLIENT) return;
      socket.data.mapsCounted++;
      usage.add('maps', 1);
    });

    socket.on('update_settings', (s) => {
      if (!requireHost() || current.room.state !== 'lobby') return;
      const st = current.room.settings;
      const rounds = Number(s?.rounds);
      if (Number.isInteger(rounds) && rounds >= 1 && rounds <= 10) st.rounds = rounds;
      const t = Number(s?.timeLimit);
      if (TIME_LIMITS.includes(t)) st.timeLimit = t;
      if (s?.region in REGIONS) st.region = s.region;
      if (MODES.includes(s?.mode)) st.mode = s.mode;
      if (typeof s?.speedup === 'boolean') st.speedup = s.speedup;
      broadcast(current.room);
    });

    socket.on('start_game', () => {
      if (!requireHost()) return;
      if (!['lobby', 'final'].includes(current.room.state)) return;
      startGame(current.room);
    });

    socket.on('guess', (g) => {
      if (!current || current.room.state !== 'round' || current.player.guess) return;
      const lat = Number(g?.lat);
      let lng = Number(g?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90) return;
      lng = ((((lng + 180) % 360) + 360) % 360) - 180; // 地図を何周かした座標を正規化
      current.player.guess = { lat, lng };
      speedUp(current.room);
      broadcast(current.room);
      maybeEndRound(current.room);
    });

    socket.on('next_round', () => {
      if (!requireHost() || current.room.state !== 'result') return;
      const room = current.room;
      if (room.roundIndex + 1 < room.locations.length) guardedStartRound(room, room.roundIndex + 1);
      else {
        room.state = 'final';
        broadcast(room);
      }
    });

    socket.on('back_to_lobby', () => {
      if (!requireHost()) return;
      const room = current.room;
      clearTimeout(room.timer);
      room.state = 'lobby';
      room.roundEndsAt = null;
      broadcast(room);
    });

    socket.on('disconnect', () => {
      if (!current) return;
      const { room, player } = current;
      if (player.socketId !== socket.id) return;
      player.connected = false;
      // 一時的な切断（スマホのバックグラウンド等）に備えて猶予を置く
      const grace = room.state === 'lobby' ? 30_000 : 180_000;
      player.removeTimer = setTimeout(() => {
        if (!player.connected && rooms.has(room.code)) removePlayer(room, player);
      }, grace);
      if (room.hostId === player.id) {
        const next = [...room.players.values()].find((p) => p.connected && p.canHost);
        if (next) room.hostId = next.id;
      }
      maybeEndRound(room);
      broadcast(room);
    });
  });

  return { rooms };
}
