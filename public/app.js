/* global L, mapillary, io */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const COLORS = ['#f5b829', '#4fc3f7', '#ff7aa2', '#3ecf8e', '#b388ff', '#ff9f43', '#00d2d3', '#ee5253',
    '#c8d6e5', '#feca57', '#48dbfb', '#ff6b81', '#7bed9f', '#a29bfe', '#fd9644', '#45aaf2'];
  const REGION_VIEW = { world: { center: [20, 0], zoom: 1 }, japan: { center: [36.5, 137.5], zoom: 4 } };

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* noop */ } },
    sget(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    sset(k, v) { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* noop */ } },
  };

  // タブごとのプレイヤー識別子（リロードしても同じプレイヤーとして復帰できる）
  let secret = store.sget('georush.secret');
  if (!secret) {
    secret = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
    store.sset('georush.secret', secret);
  }

  // ---- 状態 ----
  let config = { provider: 'commons', mapillaryToken: null, regions: { world: '世界', japan: '日本' } };
  let myId = null;
  let room = null;        // サーバーからの公開状態
  let roundData = null;   // 現在のラウンド情報
  let lastResult = null;
  let myGuessSent = false;
  let localEndsAt = null;
  let autoSubmitted = false;

  const socket = io({ transports: ['websocket', 'polling'] });

  // ---- 共通UI ----
  function showScreen(name) {
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== `screen-${name}`;
  }
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const colorOf = (id) => {
    const idx = room ? room.players.findIndex((p) => p.id === id) : 0;
    return COLORS[(idx < 0 ? 0 : idx) % COLORS.length];
  };
  const fmtKm = (km) => (km == null ? '未回答' : km < 1 ? `${Math.round(km * 1000)} m` : `${km < 100 ? km.toFixed(1) : Math.round(km).toLocaleString()} km`);
  const isHost = () => room && room.hostId === myId;

  function pinIcon(color) {
    return L.divIcon({ className: '', html: `<div class="pin" style="background:${color}"></div>`, iconSize: [22, 22], iconAnchor: [11, 26] });
  }
  const tiles = () => L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '&copy; OpenStreetMap contributors',
  });

  // ---- ホーム ----
  $('in-name').value = store.get('georush.name') || '';
  const params = new URLSearchParams(location.search);
  if (params.get('room')) $('in-code').value = params.get('room').toUpperCase();

  function getName() {
    const n = $('in-name').value.trim();
    if (!n) { $('in-name').focus(); showHomeError('名前を入力してください'); return null; }
    store.set('georush.name', n);
    return n;
  }
  function showHomeError(msg) { $('home-error').textContent = msg; $('home-error').hidden = !msg; }

  function onJoined(res) {
    if (!res?.ok) { showHomeError(res?.error || '接続に失敗しました'); store.sset('georush.room', null); return; }
    myId = res.playerId;
    store.sset('georush.room', res.code);
    history.replaceState(null, '', `?room=${res.code}`);
    showHomeError('');
    render(); // room_state は ack より先に届くので、自分のIDが分かった時点で描き直す
  }

  $('btn-create').onclick = () => {
    const name = getName();
    if (name) socket.emit('create_room', { name, secret }, onJoined);
  };
  $('btn-join').onclick = () => {
    const name = getName();
    const code = $('in-code').value.trim().toUpperCase();
    if (!name) return;
    if (code.length !== 4) { showHomeError('4文字の部屋コードを入力してください'); return; }
    socket.emit('join_room', { name, code, secret }, onJoined);
  };
  $('in-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });

  socket.on('connect', () => {
    // 再接続時は同じ部屋に自動で戻る
    const code = store.sget('georush.room');
    if (code) socket.emit('join_room', { code, secret, name: store.get('georush.name') }, (res) => {
      if (res?.ok) onJoined(res);
      else { store.sset('georush.room', null); room = null; render(); }
    });
  });
  socket.on('disconnect', () => toast('接続が切れました。再接続中…'));

  // ---- ロビー ----
  $('btn-copy').onclick = async () => {
    const url = `${location.origin}${location.pathname}?room=${room.code}`;
    try { await navigator.clipboard.writeText(url); toast('招待リンクをコピーしました'); }
    catch { prompt('このリンクを共有してください', url); }
  };
  const sendSettings = () => socket.emit('update_settings', {
    region: $('set-region').value, rounds: Number($('set-rounds').value), timeLimit: Number($('set-time').value),
  });
  ['set-region', 'set-rounds', 'set-time'].forEach((id) => $(id).addEventListener('change', sendSettings));
  $('btn-start').onclick = () => socket.emit('start_game');
  $('btn-leave').onclick = () => {
    socket.emit('leave_room');
    store.sset('georush.room', null);
    room = null;
    history.replaceState(null, '', location.pathname);
    render();
  };

  function renderLobby() {
    $('lobby-code').textContent = room.code;
    $('lobby-players').innerHTML = room.players.map((p) => `
      <li><span class="dot ${p.connected ? '' : 'off'}" style="background:${p.connected ? colorOf(p.id) : ''}"></span>
      ${esc(p.name)}${p.id === myId ? '（あなた）' : ''}
      <span class="tag">${p.id === room.hostId ? 'ホスト' : ''}</span></li>`).join('');
    const sel = $('set-region');
    if (!sel.options.length) {
      sel.innerHTML = Object.entries(config.regions).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    }
    sel.value = room.settings.region;
    ensureOption($('set-rounds'), room.settings.rounds);
    $('set-time').value = String(room.settings.timeLimit);
    for (const id of ['set-region', 'set-rounds', 'set-time']) $(id).disabled = !isHost();
    $('btn-start').hidden = !isHost();
    $('lobby-wait').hidden = isHost();
    $('lobby-error').textContent = room.error || '';
    $('lobby-error').hidden = !room.error;
  }
  function ensureOption(select, value) {
    if (![...select.options].some((o) => o.value === String(value))) select.add(new Option(String(value), String(value)));
    select.value = String(value);
  }

  // ---- 画像ビューア ----
  let mlyViewer = null;
  const photo = { scale: 1, x: 0, y: 0 };
  function applyPhoto() {
    $('photo-img').style.transform = `translate(-50%, -50%) translate(${photo.x}px, ${photo.y}px) scale(${photo.scale})`;
  }
  function resetPhoto() { Object.assign(photo, { scale: 1, x: 0, y: 0 }); applyPhoto(); }
  function zoomPhoto(f) { photo.scale = Math.min(8, Math.max(1, photo.scale * f)); if (photo.scale === 1) { photo.x = 0; photo.y = 0; } applyPhoto(); }
  $('zoom-in').onclick = () => zoomPhoto(1.4);
  $('zoom-out').onclick = () => zoomPhoto(1 / 1.4);
  $('zoom-reset').onclick = resetPhoto;
  (() => {
    const el = $('viewer-photo');
    const pointers = new Map();
    let pinchDist = 0;
    el.addEventListener('wheel', (e) => { e.preventDefault(); zoomPhoto(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.zoom-btns')) return;
      el.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      el.classList.add('dragging');
    });
    el.addEventListener('pointermove', (e) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const cur = { x: e.clientX, y: e.clientY };
      pointers.set(e.pointerId, cur);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist) zoomPhoto(d / pinchDist);
        pinchDist = d;
      } else if (pointers.size === 1) {
        photo.x += cur.x - prev.x;
        photo.y += cur.y - prev.y;
        applyPhoto();
      }
    });
    const up = (e) => { pointers.delete(e.pointerId); pinchDist = 0; if (!pointers.size) el.classList.remove('dragging'); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  })();

  function showImage(image) {
    if (image.type === 'mapillary') {
      $('viewer-photo').hidden = true;
      $('viewer-mly').hidden = false;
      if (!mlyViewer) {
        mlyViewer = new mapillary.Viewer({
          accessToken: config.mapillaryToken, container: 'viewer-mly', imageId: image.id,
          component: { cover: false },
        });
      } else {
        mlyViewer.resize();
        mlyViewer.moveTo(image.id).catch((e) => console.warn(e));
      }
    } else {
      $('viewer-mly').hidden = true;
      $('viewer-photo').hidden = false;
      resetPhoto();
      const img = $('photo-img');
      img.classList.add('loading');
      img.onload = () => img.classList.remove('loading');
      img.src = image.url;
    }
  }

  // ---- 回答用の地図 ----
  let guessMap = null;
  let guessMarker = null;
  function initGuessMap() {
    if (guessMap) return;
    guessMap = L.map('guess-map', { worldCopyJump: true, zoomControl: true, attributionControl: true }).setView([20, 0], 1);
    tiles().addTo(guessMap);
    guessMap.on('click', (e) => {
      if (myGuessSent) return;
      if (!guessMarker) guessMarker = L.marker(e.latlng, { icon: pinIcon(colorOf(myId)) }).addTo(guessMap);
      else guessMarker.setLatLng(e.latlng);
      $('btn-guess').disabled = false;
      $('btn-guess').textContent = 'ここで回答する';
    });
    // パネルの大きさが変わったら地図を追従させる
    new ResizeObserver(() => guessMap.invalidateSize()).observe($('guess-map'));
  }
  function submitGuess() {
    if (!guessMarker || myGuessSent) return;
    const { lat, lng } = guessMarker.getLatLng();
    socket.emit('guess', { lat, lng });
    myGuessSent = true;
    $('btn-guess').disabled = true;
    $('btn-guess').textContent = '回答済み';
    $('guess-panel').classList.remove('open');
  }
  $('btn-guess').onclick = submitGuess;
  $('btn-map-toggle').onclick = () => {
    const p = $('guess-panel');
    p.classList.toggle('open');
    $('btn-map-toggle').textContent = p.classList.contains('open') ? '📷 画像に戻る' : '🗺 地図を開く';
    setTimeout(() => guessMap?.invalidateSize(), 50);
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ' && room?.state === 'round' && !$('btn-guess').disabled && document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault();
      submitGuess();
    }
  });

  socket.on('round_start', (data) => {
    roundData = data;
    lastResult = null;
    myGuessSent = !!data.alreadyGuessed;
    autoSubmitted = false;
    localEndsAt = data.remainingMs != null ? Date.now() + data.remainingMs : null;
    showScreen('game');
    initGuessMap();
    if (guessMarker) { guessMarker.remove(); guessMarker = null; }
    const v = REGION_VIEW[data.region] || REGION_VIEW.world;
    guessMap.setView(v.center, v.zoom);
    setTimeout(() => guessMap.invalidateSize(), 50);
    $('btn-guess').disabled = true;
    $('btn-guess').textContent = myGuessSent ? '回答済み' : '地図をクリックしてピンを置く';
    $('guess-panel').classList.remove('open');
    $('btn-map-toggle').textContent = '🗺 地図を開く';
    showImage(data.image);
    render();
  });

  function renderGame() {
    if (!roundData) return;
    $('hud-round').textContent = `${roundData.round}/${roundData.total}`;
    const me = room.players.find((p) => p.id === myId);
    $('hud-score').textContent = (me?.score ?? 0).toLocaleString();
    $('hud-players').innerHTML = room.players.length > 1 ? room.players.map((p) =>
      `<li class="${p.hasGuessed ? 'done' : ''}"><span class="dot" style="background:${colorOf(p.id)}"></span>${esc(p.name)} ${p.hasGuessed ? '✓' : '…'}</li>`).join('') : '';
    $('guessed-overlay').hidden = !myGuessSent || room.players.length < 2;
    $('hud-timer-wrap').hidden = localEndsAt == null;
  }

  setInterval(() => {
    if (room?.state !== 'round' || localEndsAt == null) return;
    const ms = Math.max(0, localEndsAt - Date.now());
    const s = Math.ceil(ms / 1000);
    $('hud-timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('hud-timer-wrap').classList.toggle('warn', s <= 10);
    // 時間切れ直前、ピンが置いてあれば自動で回答
    if (ms < 400 && !autoSubmitted && guessMarker && !myGuessSent) { autoSubmitted = true; submitGuess(); }
  }, 200);

  // ---- 結果 ----
  let resultMap = null;
  let resultLayer = null;
  socket.on('round_result', (data) => {
    lastResult = data;
    render();
  });

  function renderResult() {
    const r = lastResult;
    if (!r) return;
    $('result-title').textContent = `ラウンド ${r.round}/${r.total} の結果`;
    $('result-list').innerHTML = r.guesses.map((g) => `
      <li class="${g.id === myId ? 'me' : ''}">
        <div class="row"><span><span class="dot" style="display:inline-block;background:${colorOf(g.id)}"></span> ${esc(g.name)}</span>
        <span class="pts">+${g.points.toLocaleString()}</span></div>
        <div class="row muted small"><span>${fmtKm(g.distanceKm)}</span><span>合計 ${g.total.toLocaleString()}</span></div>
        <div class="bar"><i style="width:${(g.points / 50).toFixed(1)}%"></i></div>
      </li>`).join('');
    $('result-credit').textContent = r.credit?.label || '';
    $('result-credit').href = r.credit?.url || '#';
    $('btn-next').hidden = !isHost();
    $('btn-next').textContent = r.isLast ? '最終結果を見る' : '次のラウンドへ';
    $('result-wait').hidden = isHost();

    if (!resultMap) {
      resultMap = L.map('result-map', { worldCopyJump: true });
      tiles().addTo(resultMap);
      resultLayer = L.layerGroup().addTo(resultMap);
    }
    resultMap.invalidateSize();
    resultLayer.clearLayers();
    const target = L.latLng(r.location.lat, r.location.lng);
    L.marker(target, {
      icon: L.divIcon({ className: '', html: '<div style="font-size:30px;line-height:30px">🚩</div>', iconSize: [30, 30], iconAnchor: [6, 28] }),
      zIndexOffset: 1000,
    }).addTo(resultLayer).bindTooltip('正解', { permanent: true, direction: 'top', className: 'pin-label', offset: [8, -28] });
    const pts = [target];
    for (const g of r.guesses) {
      if (!g.guess) continue;
      // 日付変更線をまたぐ場合は近い方向に線を引く
      let lng = g.guess.lng;
      if (lng - target.lng > 180) lng -= 360;
      if (target.lng - lng > 180) lng += 360;
      const p = L.latLng(g.guess.lat, lng);
      pts.push(p);
      const c = colorOf(g.id);
      L.polyline([p, target], { color: c, weight: 3, dashArray: '6 6' }).addTo(resultLayer);
      L.marker(p, { icon: pinIcon(c) }).addTo(resultLayer)
        .bindTooltip(esc(g.name), { permanent: r.guesses.length <= 6, direction: 'top', className: 'pin-label', offset: [0, -24] });
    }
    setTimeout(() => {
      resultMap.invalidateSize();
      if (pts.length > 1) resultMap.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 12 });
      else resultMap.setView(target, 5);
    }, 30);
  }
  $('btn-next').onclick = () => socket.emit('next_round');

  // ---- 最終結果 ----
  function renderFinal() {
    const sorted = [...room.players].sort((a, b) => b.score - a.score);
    const medals = ['🥇', '🥈', '🥉'];
    const max = room.totalRounds * 5000;
    $('final-list').innerHTML = sorted.map((p, i) => `
      <li class="${p.id === myId ? 'me' : ''}"><span class="rank">${medals[i] || i + 1}</span>
      <span>${esc(p.name)}</span><span class="pts">${p.score.toLocaleString()}<span class="muted small"> / ${max.toLocaleString()}</span></span></li>`).join('');
    $('btn-again').hidden = !isHost();
    $('btn-to-lobby').hidden = !isHost();
    $('final-wait').hidden = isHost();
  }
  $('btn-again').onclick = () => socket.emit('start_game');
  $('btn-to-lobby').onclick = () => socket.emit('back_to_lobby');

  // ---- 状態の反映 ----
  socket.on('room_state', (s) => {
    const prevState = room?.state;
    room = s;
    if (s.state === 'round' && s.remainingMs != null && localEndsAt == null) localEndsAt = Date.now() + s.remainingMs;
    if (s.state !== 'round') localEndsAt = prevState === 'round' ? null : localEndsAt;
    render();
  });

  function render() {
    if (!room) { showScreen('home'); return; }
    switch (room.state) {
      case 'lobby': showScreen('lobby'); renderLobby(); break;
      case 'loading': showScreen('loading'); break;
      case 'round': if (roundData) { showScreen('game'); renderGame(); } break;
      case 'result': if (lastResult) { showScreen('result'); renderResult(); } break;
      case 'final': showScreen('final'); renderFinal(); break;
      default: showScreen('home');
    }
  }

  fetch('/config.json').then((r) => r.json()).then((c) => { config = c; render(); }).catch(() => {});
  render();
})();
