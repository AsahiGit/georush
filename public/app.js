/* global L, mapillary, io, google */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const COLORS = ['#f5b829', '#4fc3f7', '#ff7aa2', '#3ecf8e', '#b388ff', '#ff9f43', '#00d2d3', '#ee5253',
    '#c8d6e5', '#feca57', '#48dbfb', '#ff6b81', '#7bed9f', '#a29bfe', '#fd9644', '#45aaf2'];
  const REGION_VIEW = { world: { center: [20, 0], zoom: 1 }, japan: { center: [36.5, 137.5], zoom: 4 } };
  const MODE_LABEL = { move: '移動あり', nomove: '移動なし', nmpz: '固定' };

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
  let config = { provider: 'commons', mapillaryToken: null, googleMapsKey: null, regions: { world: '世界', japan: '日本' } };
  let myId = null;
  let room = null;        // サーバーからの公開状態
  let roundData = null;   // 現在のラウンド情報
  let lastResult = null;
  let roundHistory = []; // このゲームの各ラウンド結果
  let myGuessSent = false;
  let localEndsAt = null;
  let roundDurationMs = null;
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
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const colorOf = (id) => {
    const idx = room ? room.players.findIndex((p) => p.id === id) : 0;
    return COLORS[(idx < 0 ? 0 : idx) % COLORS.length];
  };
  const fmtKm = (km) => (km == null ? '未回答' : km < 1 ? `${Math.round(km * 1000)} m` : `${km < 100 ? km.toFixed(1) : Math.round(km).toLocaleString()} km`);
  const isHost = () => room && room.hostId === myId;
  const hostWaitText = (normal) => (room?.hostConnected === false
    ? 'ホストがいません。ログイン済み（承認済みアカウント）のプレイヤーが参加するとホストになります'
    : normal);
  const useGoogle = () => config.provider === 'google' && !!config.googleMapsKey;

  // =====================================================================
  // 地図アダプター（Google マップ / Leaflet を同じ形で扱う）
  // Google の規約上、ストリートビューと Google 以外の地図は組み合わせられないため、
  // Google モードでは回答用・結果用の地図も Google マップにする。
  // =====================================================================
  let googleReady = null;
  function loadGoogle() {
    if (googleReady) return googleReady;
    googleReady = new Promise((resolve, reject) => {
      window.__georushGmaps = resolve;
      window.gm_authFailure = () => toast('Google マップのAPIキーが無効です（キーの制限設定を確認してください）');
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(config.googleMapsKey)}&v=weekly&loading=async&libraries=geometry&language=ja&callback=__georushGmaps`;
      s.async = true;
      s.onerror = () => reject(new Error('Google Maps の読み込みに失敗しました'));
      document.head.appendChild(s);
    });
    return googleReady;
  }

  function pinSvg(color) {
    return {
      path: 'M12 0C5.4 0 0 5.4 0 12c0 9 12 24 12 24s12-15 12-24C24 5.4 18.6 0 12 0z',
      fillColor: color, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2,
      scale: 1, anchor: new google.maps.Point(12, 36), labelOrigin: new google.maps.Point(12, -10),
    };
  }

  const GoogleMaps = {
    guess(el, onClick) {
      const map = new google.maps.Map(el, {
        center: { lat: 20, lng: 0 }, zoom: 1, disableDefaultUI: true, zoomControl: true,
        clickableIcons: false, gestureHandling: 'greedy', draggableCursor: 'crosshair',
        keyboardShortcuts: false, backgroundColor: '#aad3df',
      });
      socket.emit('map_created');
      let marker = null;
      map.addListener('click', (e) => onClick({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
      return {
        setView(v) { map.setCenter({ lat: v.center[0], lng: v.center[1] }); map.setZoom(v.zoom + 1); },
        setMarker(pos, color) {
          if (!pos) { marker?.setMap(null); marker = null; return; }
          if (!marker) marker = new google.maps.Marker({ map, icon: pinSvg(color), clickable: false });
          marker.setPosition(pos);
        },
        resize() { /* Google マップはコンテナの大きさに自動追従する */ },
      };
    },
    result(el) {
      const map = new google.maps.Map(el, {
        center: { lat: 20, lng: 0 }, zoom: 2, disableDefaultUI: true, zoomControl: true,
        clickableIcons: false, gestureHandling: 'greedy', backgroundColor: '#aad3df',
      });
      socket.emit('map_created');
      let items = [];
      let anim = null;
      return {
        show(r) {
          items.forEach((o) => o.setMap(null));
          items = [];
          cancelAnimationFrame(anim);
          const target = { lat: r.location.lat, lng: r.location.lng };
          items.push(new google.maps.Marker({
            map, position: target, zIndex: 1000,
            label: { text: '🚩', fontSize: '28px' },
            icon: { path: google.maps.SymbolPath.CIRCLE, scale: 0 },
            title: '正解',
          }));
          const bounds = new google.maps.LatLngBounds(target);
          const lines = [];
          for (const g of r.guesses) {
            if (!g.guess) continue;
            const c = colorOf(g.id);
            bounds.extend(g.guess);
            items.push(new google.maps.Marker({
              map, position: g.guess, icon: pinSvg(c),
              label: r.guesses.length <= 8 ? { text: g.name, color: '#fff', fontWeight: '700', fontSize: '12px', className: 'gm-label' } : null,
              title: g.name,
            }));
            const line = new google.maps.Polyline({
              map, path: [g.guess, g.guess], geodesic: true, strokeOpacity: 0,
              icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: c, scale: 3 }, offset: '0', repeat: '12px' }],
            });
            items.push(line);
            lines.push({ line, from: g.guess });
          }
          if (lines.length) map.fitBounds(bounds, 70);
          else { map.setCenter(target); map.setZoom(5); }
          if (map.getZoom() > 14) map.setZoom(14);
          // ピンから正解へ線が伸びるアニメーション
          const start = performance.now();
          const step = (t) => {
            const k = Math.min(1, (t - start) / 900);
            const e = 1 - (1 - k) ** 3;
            for (const { line, from } of lines) {
              const p = google.maps.geometry
                ? google.maps.geometry.spherical.interpolate(new google.maps.LatLng(from), new google.maps.LatLng(target), e)
                : { lat: from.lat + (target.lat - from.lat) * e, lng: from.lng + (target.lng - from.lng) * e };
              line.setPath([from, p]);
            }
            if (k < 1) anim = requestAnimationFrame(step);
          };
          anim = requestAnimationFrame(step);
        },
      };
    },
  };

  const leafletTiles = () => L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '&copy; OpenStreetMap contributors',
  });
  const leafletPin = (color) => L.divIcon({ className: '', html: `<div class="pin" style="background:${color}"></div>`, iconSize: [22, 22], iconAnchor: [11, 26] });

  const LeafletMaps = {
    guess(el, onClick) {
      const map = L.map(el, { worldCopyJump: true }).setView([20, 0], 1);
      leafletTiles().addTo(map);
      let marker = null;
      map.on('click', (e) => onClick({ lat: e.latlng.lat, lng: e.latlng.lng }));
      new ResizeObserver(() => map.invalidateSize()).observe(el);
      return {
        setView(v) { map.setView(v.center, v.zoom); },
        setMarker(pos, color) {
          if (!pos) { marker?.remove(); marker = null; return; }
          if (!marker) marker = L.marker(pos, { icon: leafletPin(color) }).addTo(map);
          else marker.setLatLng(pos);
        },
        resize() { map.invalidateSize(); },
      };
    },
    result(el) {
      const map = L.map(el, { worldCopyJump: true });
      leafletTiles().addTo(map);
      const layer = L.layerGroup().addTo(map);
      return {
        show(r) {
          map.invalidateSize();
          layer.clearLayers();
          const target = L.latLng(r.location.lat, r.location.lng);
          L.marker(target, {
            icon: L.divIcon({ className: '', html: '<div style="font-size:30px;line-height:30px">🚩</div>', iconSize: [30, 30], iconAnchor: [6, 28] }),
            zIndexOffset: 1000,
          }).addTo(layer).bindTooltip('正解', { permanent: true, direction: 'top', className: 'pin-label', offset: [8, -28] });
          const pts = [target];
          for (const g of r.guesses) {
            if (!g.guess) continue;
            let lng = g.guess.lng; // 日付変更線をまたぐ場合は近い方向に線を引く
            if (lng - target.lng > 180) lng -= 360;
            if (target.lng - lng > 180) lng += 360;
            const p = L.latLng(g.guess.lat, lng);
            pts.push(p);
            const c = colorOf(g.id);
            L.polyline([p, target], { color: c, weight: 3, dashArray: '6 6' }).addTo(layer);
            L.marker(p, { icon: leafletPin(c) }).addTo(layer)
              .bindTooltip(esc(g.name), { permanent: r.guesses.length <= 6, direction: 'top', className: 'pin-label', offset: [0, -24] });
          }
          setTimeout(() => {
            map.invalidateSize();
            if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 12 });
            else map.setView(target, 5);
          }, 30);
        },
      };
    },
  };

  const Maps = () => (useGoogle() ? GoogleMaps : LeafletMaps);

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
    if (name) socket.emit('create_room', { name, secret }, (res) => {
      if (res?.needLogin) { account = null; renderAccount(); openAuth('login'); }
      onJoined(res);
    });
  };

  // ---- アカウント（部屋を作るのに必要。参加はゲストでもできる） ----
  let account = null;
  let authTab = 'login';
  async function api(path, body) {
    const res = await fetch(`/api/${path}`, body === undefined ? { credentials: 'same-origin' } : {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return res.json().catch(() => ({ ok: false, error: `エラー (${res.status})` }));
  }
  // ログイン状態はソケット接続時のクッキーで判定されるので、変わったらつなぎ直す
  function reconnect() { socket.disconnect(); socket.connect(); }
  function renderAccount() {
    $('btn-create').hidden = !account;
    $('account-bar').hidden = !account;
    $('account-name').textContent = account || '';
    $('host-locked').hidden = !!account || !$('auth-form').hidden;
    if (account) $('auth-form').hidden = true;
  }
  function authMsg(text, good = false) {
    $('auth-msg').textContent = text;
    $('auth-msg').hidden = !text;
    $('auth-msg').className = `small ${good ? 'ok-msg' : 'error'}`;
  }
  function openAuth(tab) {
    authTab = tab;
    $('auth-form').hidden = false;
    for (const b of document.querySelectorAll('.auth-tab')) b.classList.toggle('active', b.dataset.tab === tab);
    $('auth-submit').textContent = tab === 'login' ? 'ログイン' : '申請する';
    $('auth-pass').autocomplete = tab === 'login' ? 'current-password' : 'new-password';
    $('auth-note').hidden = tab !== 'signup';
    authMsg('');
    renderAccount();
    $('auth-user').focus();
  }
  $('btn-show-login').onclick = () => openAuth('login');
  $('btn-show-signup').onclick = () => openAuth('signup');
  for (const b of document.querySelectorAll('.auth-tab')) b.onclick = () => openAuth(b.dataset.tab);
  $('auth-cancel').onclick = () => { $('auth-form').hidden = true; renderAccount(); };
  $('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const username = $('auth-user').value.trim();
    const password = $('auth-pass').value;
    if (!username || !password) { authMsg('ユーザー名とパスワードを入力してください'); return; }
    $('auth-submit').disabled = true;
    try {
      const res = await api(authTab, { username, password });
      if (!res.ok) { authMsg(res.error || '失敗しました'); return; }
      $('auth-pass').value = '';
      if (authTab === 'signup') {
        openAuth('login');
        authMsg('申請しました。管理者が承認するとログインできます。', true);
      } else {
        account = res.user;
        renderAccount();
        reconnect();
        toast(`${res.user} としてログインしました`);
      }
    } finally {
      $('auth-submit').disabled = false;
    }
  };
  $('btn-logout').onclick = async () => {
    await api('logout', {});
    account = null;
    renderAccount();
    reconnect();
  };
  api('me').then((r) => { account = r?.user || null; renderAccount(); }).catch(() => renderAccount());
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
  socket.on('disconnect', (reason) => {
    if (reason === 'io client disconnect') return; // ログイン・ログアウトによる意図的なつなぎ直し
    toast('接続が切れました。再接続中…');
  });

  // ---- ロビー ----
  $('btn-copy').onclick = async () => {
    const url = `${location.origin}${location.pathname}?room=${room.code}`;
    try { await navigator.clipboard.writeText(url); toast('招待リンクをコピーしました'); }
    catch { prompt('このリンクを共有してください', url); }
  };
  const sendSettings = () => socket.emit('update_settings', {
    region: $('set-region').value, rounds: Number($('set-rounds').value), timeLimit: Number($('set-time').value),
    mode: $('set-mode').value, speedup: $('set-speedup').checked,
  });
  ['set-region', 'set-rounds', 'set-time', 'set-mode', 'set-speedup'].forEach((id) => $(id).addEventListener('change', sendSettings));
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
    $('set-mode').value = room.settings.mode || 'move';
    $('set-speedup').checked = !!room.settings.speedup;
    $('field-mode').hidden = room.provider !== 'google';
    for (const id of ['set-region', 'set-rounds', 'set-time', 'set-mode', 'set-speedup']) $(id).disabled = !isHost();
    $('btn-start').hidden = !isHost();
    $('lobby-wait').hidden = isHost();
    $('lobby-wait').textContent = hostWaitText('ホストの開始を待っています…');
    $('lobby-error').textContent = room.error || '';
    $('lobby-error').hidden = !room.error;

    const u = room.usageLeft;
    const usageEl = $('lobby-usage');
    usageEl.hidden = !u;
    if (u) {
      const need = room.players.filter((p) => p.connected).length * room.settings.rounds;
      usageEl.textContent = `今月の無料枠の残り: ストリートビュー ${u.streetview.toLocaleString()} 回（このゲームで最大 ${need} 回使用）`;
      usageEl.classList.toggle('low', u.streetview < need);
    }
  }
  function ensureOption(select, value) {
    if (![...select.options].some((o) => o.value === String(value))) select.add(new Option(String(value), String(value)));
    select.value = String(value);
  }

  // =====================================================================
  // 出題ビューア
  // =====================================================================
  // --- Google ストリートビュー ---
  let gsv = null;
  let gsvStart = null;
  function setupGsv(image, mode) {
    const move = mode === 'move';
    const fixed = mode === 'nmpz';
    const pov = { heading: Math.random() * 360, pitch: 0 };
    const opts = {
      pano: image.pano, pov, zoom: 0, visible: true,
      addressControl: false, showRoadLabels: false, fullscreenControl: false,
      motionTracking: false, motionTrackingControl: false, enableCloseButton: false,
      imageDateControl: false, panControl: false,
      linksControl: move, clickToGo: move,
      zoomControl: !fixed, scrollwheel: !fixed, disableDoubleClickZoom: !move,
      keyboardShortcuts: !fixed,
    };
    if (!gsv) {
      gsv = new google.maps.StreetViewPanorama($('viewer-gsv'), opts);
      gsv.addListener('pov_changed', () => {
        $('compass-needle').style.transform = `rotate(${-gsv.getPov().heading}deg)`;
      });
    } else {
      gsv.setOptions(opts);
      gsv.setPano(image.pano);
      gsv.setPov(pov);
      gsv.setZoom(0);
    }
    gsvStart = { pano: image.pano, pov };
    $('compass-needle').style.transform = `rotate(${-pov.heading}deg)`;
    $('gsv-blocker').hidden = !fixed;
    $('btn-return').hidden = !move;
  }
  $('btn-return').onclick = () => {
    if (!gsv || !gsvStart) return;
    gsv.setPano(gsvStart.pano);
    gsv.setPov(gsvStart.pov);
    gsv.setZoom(0);
  };

  // --- Mapillary ---
  let mlyViewer = null;

  // --- 写真 ---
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

  async function showImage(image, mode) {
    $('viewer-gsv').hidden = image.type !== 'google';
    $('viewer-mly').hidden = image.type !== 'mapillary';
    $('viewer-photo').hidden = image.type !== 'photo';
    $('side-tools').hidden = image.type !== 'google';
    $('gsv-blocker').hidden = true;
    if (image.type === 'google') {
      await loadGoogle();
      setupGsv(image, mode);
    } else if (image.type === 'mapillary') {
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
      resetPhoto();
      const img = $('photo-img');
      img.classList.add('loading');
      img.onload = () => img.classList.remove('loading');
      img.src = image.url;
    }
  }

  // =====================================================================
  // 回答用の地図
  // =====================================================================
  let guessMap = null;
  let guessPos = null;
  async function initGuessMap() {
    if (guessMap) return;
    if (useGoogle()) await loadGoogle();
    guessMap = Maps().guess($('guess-map'), (pos) => {
      if (myGuessSent) return;
      guessPos = pos;
      guessMap.setMarker(pos, colorOf(myId));
      $('btn-guess').disabled = false;
      $('btn-guess').textContent = '回答する';
    });
  }
  function submitGuess() {
    if (!guessPos || myGuessSent) return;
    socket.emit('guess', guessPos);
    myGuessSent = true;
    $('btn-guess').disabled = true;
    $('btn-guess').textContent = '回答済み';
    $('guess-panel').classList.remove('open');
    render();
  }
  $('btn-guess').onclick = submitGuess;
  $('btn-map-toggle').onclick = () => {
    const p = $('guess-panel');
    p.classList.toggle('open');
    $('btn-map-toggle').textContent = p.classList.contains('open') ? '📷 景色に戻る' : '🗺 地図を開く';
    setTimeout(() => guessMap?.resize(), 50);
  };

  // 地図パネルの大きさ（ブラウザに記憶）
  let panelSize = Number(store.get('georush.panelSize') ?? 1);
  let panelPinned = store.get('georush.panelPinned') === '1';
  function applyPanel() {
    const p = $('guess-panel');
    p.className = `guess-panel size-${panelSize}${panelPinned ? ' pinned' : ''}${p.classList.contains('open') ? ' open' : ''}`;
    store.set('georush.panelSize', String(panelSize));
    store.set('georush.panelPinned', panelPinned ? '1' : '0');
    setTimeout(() => guessMap?.resize(), 220);
  }
  $('map-bigger').onclick = () => { panelSize = Math.min(3, panelSize + 1); applyPanel(); };
  $('map-smaller').onclick = () => { panelSize = Math.max(0, panelSize - 1); applyPanel(); };
  $('map-pin').onclick = () => { panelPinned = !panelPinned; applyPanel(); };
  applyPanel();

  document.addEventListener('keydown', (e) => {
    if (room?.state !== 'round' || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.key === ' ' && !$('btn-guess').disabled) { e.preventDefault(); submitGuess(); }
    if ((e.key === 'r' || e.key === 'R') && !$('btn-return').hidden && !$('side-tools').hidden) $('btn-return').click();
  });

  socket.on('round_start', async (data) => {
    roundData = data;
    lastResult = null;
    if (data.round === 1) roundHistory = [];
    myGuessSent = !!data.alreadyGuessed;
    autoSubmitted = false;
    guessPos = null;
    localEndsAt = data.remainingMs != null ? Date.now() + data.remainingMs : null;
    roundDurationMs = room?.settings?.timeLimit ? room.settings.timeLimit * 1000 : data.remainingMs;
    showScreen('game');
    try {
      await initGuessMap();
      guessMap.setMarker(null);
      guessMap.setView(REGION_VIEW[data.region] || REGION_VIEW.world);
      setTimeout(() => guessMap.resize(), 50);
      await showImage(data.image, data.mode);
    } catch (e) {
      console.error(e);
      toast(e.message || '読み込みに失敗しました');
    }
    $('btn-guess').disabled = true;
    $('btn-guess').textContent = myGuessSent ? '回答済み' : '地図にピンを置いてください';
    $('guess-panel').classList.remove('open');
    $('btn-map-toggle').textContent = '🗺 地図を開く';
    render();
  });

  socket.on('timer_update', ({ remainingMs }) => {
    localEndsAt = Date.now() + remainingMs;
    if (!myGuessSent) toast(`他のプレイヤーが回答しました — 残り${Math.round(remainingMs / 1000)}秒`);
  });

  function renderGame() {
    if (!roundData) return;
    $('hud-round').textContent = `${roundData.round} / ${roundData.total}`;
    $('hud-map').textContent = config.regions[roundData.region] || roundData.region || '世界';
    const me = room.players.find((p) => p.id === myId);
    $('hud-score').textContent = (me?.score ?? 0).toLocaleString();
    $('hud-players').innerHTML = room.players.length > 1 ? room.players.map((p) =>
      `<li class="${p.hasGuessed ? 'done' : ''}"><span class="dot" style="background:${colorOf(p.id)}"></span>${esc(p.name)} ${p.hasGuessed ? '✓' : '…'}</li>`).join('') : '';
    $('guessed-overlay').hidden = !myGuessSent || room.players.length < 2;
    $('hud-timer-wrap').hidden = localEndsAt == null;
    document.querySelector('.timer-bar').hidden = localEndsAt == null;
  }

  setInterval(() => {
    if (room?.state !== 'round' || localEndsAt == null) return;
    const ms = Math.max(0, localEndsAt - Date.now());
    const s = Math.ceil(ms / 1000);
    $('hud-timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('hud-timer-wrap').classList.toggle('warn', s <= 10);
    const bar = $('timer-bar');
    bar.style.transform = `scaleX(${roundDurationMs ? Math.min(1, ms / roundDurationMs) : 1})`;
    bar.classList.toggle('warn', s <= 10);
    // 時間切れ直前、ピンが置いてあれば自動で回答
    if (ms < 400 && !autoSubmitted && guessPos && !myGuessSent) { autoSubmitted = true; submitGuess(); }
  }, 200);

  // =====================================================================
  // 結果
  // =====================================================================
  let resultMap = null;
  let shownResultKey = null;
  socket.on('round_result', (data) => {
    lastResult = data;
    roundHistory[data.round - 1] = data;
    render();
  });

  function countUp(el, to, prefix = '+', ms = 1000) {
    const start = performance.now();
    el.classList.add('counting');
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms);
      el.textContent = `${prefix}${Math.round(to * (1 - (1 - k) ** 3)).toLocaleString()}`;
      if (k < 1) requestAnimationFrame(step);
      else el.classList.remove('counting');
    };
    requestAnimationFrame(step);
  }

  async function renderResult() {
    const r = lastResult;
    if (!r) return;
    const key = `${room.code}:${r.round}:${r.location.lat}`;
    const fresh = key !== shownResultKey;
    $('result-title').textContent = `ラウンド ${r.round} / ${r.total}`;
    $('btn-next').hidden = !isHost();
    $('btn-next').textContent = r.isLast ? '最終結果を見る' : '次のラウンドへ';
    $('result-wait').hidden = isHost();
    $('result-wait').textContent = hostWaitText('ホストが次に進むのを待っています…');
    if (!fresh) return;
    shownResultKey = key;
    // 自分の結果（大きく表示）
    const mine = r.guesses.find((g) => g.id === myId);
    const myPts = mine?.points ?? 0;
    countUp($('result-my-pts'), myPts, '', 1400);
    animateBar($('result-my-bar'), myPts / 5000);
    $('result-my-dist').innerHTML = mine?.distanceKm != null
      ? `あなたの回答は正解地点から <b>${fmtKm(mine.distanceKm)}</b> 離れていました`
      : '時間切れ — 回答できませんでした';
    $('result-list').hidden = r.guesses.length < 2;
    $('result-list').innerHTML = r.guesses.map((g) => `
      <li class="${g.id === myId ? 'me' : ''}">
        <div class="row"><span><span class="dot" style="display:inline-block;background:${colorOf(g.id)}"></span> ${esc(g.name)}</span>
        <span class="pts" data-pts="${g.points}">+0</span></div>
        <div class="row muted small"><span>${fmtKm(g.distanceKm)}</span><span>合計 ${g.total.toLocaleString()}</span></div>
        <div class="bar"><i style="width:0%" data-w="${(g.points / 50).toFixed(1)}"></i></div>
      </li>`).join('');
    requestAnimationFrame(() => {
      document.querySelectorAll('#result-list .bar i').forEach((b) => { b.style.transition = 'width 1s cubic-bezier(.2,.8,.2,1)'; b.style.width = `${b.dataset.w}%`; });
      document.querySelectorAll('#result-list .pts').forEach((p) => countUp(p, Number(p.dataset.pts)));
    });
    $('result-credit').textContent = r.credit?.label || '';
    $('result-credit').href = r.credit?.url || '#';

    if (!resultMap) {
      if (useGoogle()) await loadGoogle();
      resultMap = Maps().result($('result-map'));
    }
    resultMap.show(r);
  }
  $('btn-next').onclick = () => socket.emit('next_round');

  function animateBar(el, ratio) {
    el.style.transition = 'none';
    el.style.width = '0%';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.style.transition = 'width 1.4s cubic-bezier(.2,.8,.2,1)';
      el.style.width = `${Math.max(0, Math.min(1, ratio)) * 100}%`;
    }));
  }

  // =====================================================================
  // 最終結果
  // =====================================================================
  function renderFinal() {
    const sorted = [...room.players].sort((a, b) => b.score - a.score);
    const medals = ['🥇', '🥈', '🥉'];
    const played = roundHistory.filter(Boolean);
    const max = Math.max(1, played.length || room.totalRounds) * 5000;
    const me = room.players.find((p) => p.id === myId);
    const myScore = me?.score ?? 0;
    const finalKey = `${room.code}:${played.length}:${myScore}`;
    if (renderFinal.key !== finalKey) {
      renderFinal.key = finalKey;
      countUp($('final-my-pts'), myScore, '', 1600);
      animateBar($('final-my-bar'), myScore / max);
    }
    $('final-my-max').textContent = `/ ${max.toLocaleString()} ポイント`;
    $('final-list').hidden = sorted.length < 2;
    $('final-error').textContent = room.error || '';
    $('final-error').hidden = !room.error;
    $('final-list').innerHTML = sorted.map((p, i) => `
      <li class="${p.id === myId ? 'me' : ''}"><span class="rank">${medals[i] || i + 1}</span>
      <span>${esc(p.name)}</span><span class="pts">${p.score.toLocaleString()}<span class="muted small"> / ${max.toLocaleString()}</span></span></li>`).join('');

    // ラウンドごとの成績表
    const table = $('final-table');
    if (!played.length) { table.innerHTML = ''; } else {
      const head = `<thead><tr><th>プレイヤー</th>${played.map((r) => `<th>R${r.round}</th>`).join('')}<th>合計</th></tr></thead>`;
      const best = played.map((r) => Math.max(...r.guesses.map((g) => g.points)));
      const body = sorted.map((p) => `<tr><td>${esc(p.name)}</td>${played.map((r, i) => {
        const g = r.guesses.find((x) => x.id === p.id);
        if (!g) return '<td class="muted">-</td>';
        return `<td class="${g.points === best[i] && g.points > 0 ? 'best' : ''}" title="${fmtKm(g.distanceKm)}">${g.points.toLocaleString()}</td>`;
      }).join('')}<td><b>${p.score.toLocaleString()}</b></td></tr>`).join('');
      table.innerHTML = head + `<tbody>${body}</tbody>`;
    }
    $('btn-again').hidden = !isHost();
    $('btn-to-lobby').hidden = !isHost();
    $('final-wait').hidden = isHost();
    $('final-wait').textContent = hostWaitText('ホストの操作を待っています…');
  }
  $('btn-again').onclick = () => socket.emit('start_game');
  $('btn-to-lobby').onclick = () => socket.emit('back_to_lobby');

  // ---- 状態の反映 ----
  socket.on('room_state', (s) => {
    const prevState = room?.state;
    room = s;
    if (s.state === 'round' && s.remainingMs != null && localEndsAt == null) localEndsAt = Date.now() + s.remainingMs;
    if (s.state !== 'round' && prevState === 'round') localEndsAt = null;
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
