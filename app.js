/* Fırın Bilgi Arayüzü - PWA istemcisi (salt okuma) */
'use strict';
const $ = id => document.getElementById(id);
const S = {
  base: localStorage.getItem('gw') || '',
  key: localStorage.getItem('key') || '',
  poll: +(localStorage.getItem('poll') || 3),
  sound: localStorage.getItem('sound') === '1',
  rangeMin: +(localStorage.getItem('range') || 360),
  status: null, hist: [], lastCrit: '', timer: null, histTimer: null
};
const nf = (v, d = 0) => v == null || isNaN(v) ? '—' : Number(v).toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = min => { if (min == null) return '—'; min = Math.round(min); const h = Math.floor(min / 60), m = min % 60; return h ? `${h} sa ${m} dk` : `${m} dk`; };
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/* ------------------------------------------------------------ veri kaynağı: yerel ağ geçidi (HTTP) veya MQTT bulut (ESP32) */
S.mode = localStorage.getItem('mode') || (location.protocol === 'https:' ? 'mqtt' : 'http');
S.mq = { url: localStorage.getItem('mqUrl') || '', user: localStorage.getItem('mqUser') || '', pass: localStorage.getItem('mqPass') || '', dev: localStorage.getItem('devId') || 'firin1' };
const M = { c: null, status: null, config: null, sessions: [], online: null, lastMsg: 0, waiters: {}, retry: null };
const pfx = () => 'firin/' + S.mq.dev + '/';
const fmtDT = ms => ms ? new Date(ms).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

function mqttRetry(ms) { clearTimeout(M.retry); M.retry = setTimeout(mqttStart, ms); }
async function mqttStart() {
  clearTimeout(M.retry);
  if (M.c) { M.c.onClose = () => { }; M.c.close(); M.c = null; }
  if (S.mode !== 'mqtt') return;
  if (!S.mq.url) { setConn(false, 'Tanı sekmesinden bulut sunucu bilgilerini girin'); return; }
  setConn(false, 'buluta bağlanıyor…');
  const c = new MiniMqtt(S.mq.url, { username: S.mq.user, password: S.mq.pass });
  c.onMessage = mqttMsg;
  c.onClose = () => { if (M.c === c) M.c = null; setConn(false, 'bulut bağlantısı yok, yeniden deneniyor'); mqttRetry(8000); };
  try {
    await c.connect();
    M.c = c;
    c.subscribe(pfx() + '#');
    setTimeout(() => { if (M.c) { M.c.publish(pfx() + 'cmd', JSON.stringify({ cmd: 'refresh' })); loadHistory(); } }, 800);
  } catch (e) { setConn(false, e.message); mqttRetry(10000); }
}
function mqttMsg(topic, text) {
  if (!topic.startsWith(pfx())) return;
  const t = topic.slice(pfx().length);
  if (t === 'online') { M.online = text === '1'; mqttCheck(); return; }
  if (t === 'cmd') return;
  let d; try { d = JSON.parse(text); } catch (e) { return; }
  if (t === 'status') {
    M.lastMsg = Date.now();
    if (!d.time) d.time = Date.now();
    if (M.config && M.config.labels) d.labels = M.config.labels;
    M.status = d; S.status = d; render(d); mqttCheck();
  } else if (t === 'config') { M.config = d; applyConfig(d); }
  else if (t === 'sessions') { M.sessions = Array.isArray(d) ? d : []; }
  else if (t === 'history' || t === 'scan') {
    const w = M.waiters[d.rid]; if (!w) return;
    if (t === 'scan') { clearTimeout(w.to); delete M.waiters[d.rid]; w.res(d); return; }
    w.rows.push(...(d.rows || [])); w.got++;
    if (w.got >= d.of) { clearTimeout(w.to); delete M.waiters[d.rid]; w.res(w.rows.sort((a, b) => a[0] - b[0])); }
  }
}
function mqttCheck() {
  if (S.mode !== 'mqtt' || !M.c) return;
  if (M.online === false) setConn(false, 'kart çevrimdışı');
  else if (M.lastMsg && Date.now() - M.lastMsg > 150000) setConn(false, 'kart 2,5 dakikadır veri göndermiyor');
}
function mqttReq(cmd, args) {
  return new Promise((res, rej) => {
    if (!M.c) return rej(new Error('bulut bağlantısı yok'));
    const rid = Math.random().toString(36).slice(2, 10);
    const w = { rows: [], got: 0, res, rej };
    w.to = setTimeout(() => { delete M.waiters[rid]; rej(new Error('kart cevap vermedi')); }, 20000);
    M.waiters[rid] = w;
    M.c.publish(pfx() + 'cmd', JSON.stringify(Object.assign({ cmd, rid }, args)));
  });
}
async function mqttApi(path) {
  const u = new URL(path, 'http://x'), q = Object.fromEntries(u.searchParams);
  switch (u.pathname) {
    case '/api/status': if (!M.status) throw new Error('karttan henüz veri gelmedi'); return M.status;
    case '/api/config': if (!M.config) throw new Error('ayar bilgisi yok'); return M.config;
    case '/api/sessions': return M.sessions.slice().reverse().map(x => ({ start: fmtDT(x.start), end: fmtDT(x.end), hours: x.hours, maxC: x.maxC, kwh: x.kwh, cost: x.cost }));
    case '/api/logs': return [];
    case '/api/history': return { rows: await mqttReq('history', { minutes: +q.minutes || 360 }) };
    case '/api/scan': return mqttReq('scan', { fc: +q.fc, start: +q.start, count: +q.count });
  }
  throw new Error('desteklenmiyor');
}

async function api(path) {
  if (S.mode === 'mqtt') return mqttApi(path);
  const r = await fetch(S.base.replace(/\/$/, '') + path, { headers: S.key ? { 'X-Key': S.key } : {}, cache: 'no-store' });
  if (r.status === 401) throw new Error('Erişim anahtarı hatalı');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.headers.get('content-type')?.includes('json') ? r.json() : r.text();
}

/* ------------------------------------------------------------ durum */
async function refresh() {
  if (S.mode === 'mqtt') { mqttCheck(); return; }   // MQTT'de veri kart tarafından itilir
  try {
    const s = await api('/api/status');
    S.status = s; render(s);
  } catch (e) {
    setConn(false, e.message);
  }
}
function setConn(ok, msg) {
  const c = $('conn');
  c.className = 'conn ' + (ok ? 'ok' : 'bad');
  c.textContent = ok ? '● Bağlı' : '● Bağlantı yok' + (msg ? ' – ' + msg : '');
}
function render(s) {
  setConn(s.commOk, s.commOk ? '' : 'cihaz cevap vermiyor');
  $('kilnName').textContent = s.kilnName || 'Fırın';
  document.title = (s.values?.pv != null ? Math.round(s.values.pv) + ' °C · ' : '') + (s.kilnName || 'Fırın');
  $('simTag').hidden = !s.simulated;
  const v = s.values || {};
  $('pv').textContent = nf(v.pv, 0);
  $('sp').textContent = nf(v.sp, 0);
  $('dev').textContent = s.deviation == null ? '—' : (s.deviation > 0 ? '+' : '') + nf(s.deviation, 1) + ' °C';
  const b = $('statusBadge');
  b.textContent = s.statusText || (s.running ? 'ÇALIŞIYOR' : '—');
  b.className = 'badge ' + (s.running ? 'run' : 'stop');
  $('rate').textContent = s.rateCph == null ? '—' : (s.rateCph > 0 ? '+' : '') + nf(s.rateCph, 0);
  $('out').textContent = nf(v.out, 0);
  $('powerNow').textContent = s.powerNowKw != null ? '≈ ' + nf(s.powerNowKw, 1) + ' kW' : '';
  $('prog').textContent = (v.program != null ? 'P' + v.program : '—') + (v.segment ? ' / S' + v.segment : '');
  $('segTarget').textContent = v.segTarget ? 'Hedef ' + nf(v.segTarget) + ' °C' : '';
  if (s.etaToTargetMin != null) {
    $('etaLabel').textContent = 'Hedefe kalan';
    $('eta').textContent = hm(s.etaToTargetMin);
    $('segRemain').textContent = 'mevcut hıza göre' + (v.segRemainMin != null ? ' · cihaz: ' + hm(v.segRemainMin) : '');
  } else {
    $('etaLabel').textContent = 'Adım bitimine kalan';
    $('eta').textContent = v.segRemainMin != null && s.running ? hm(v.segRemainMin) : '—';
    $('segRemain').textContent = 'cihazdan (reg 17)';
  }
  const cn = s.cone, cb = $('coneBox');
  cb.hidden = !cn;
  if (cn) cb.innerHTML = `Orton koni eşdeğeri (yaklaşık): <b>${esc(cn.label)}</b><br><span class="hint">Tepe ${nf(cn.peakC)} °C · son 100 °C hızı ${nf(cn.lastRateCph)} °C/sa${cn.rateClamped ? ' (tablo aralığı 60–150 dışında, sınır değer kullanıldı)' : ''}. ${esc(cn.note)}</span>`;
  $('kwh').textContent = nf(s.sessionKwh, 1);
  $('cost').textContent = '≈ ' + nf(s.sessionCost, 2) + ' ' + (s.currency || '') + (s.kwhPerKg != null ? ' · ' + nf(s.kwhPerKg, 2) + ' kWh/kg' : '');
  $('dur').textContent = s.sessionHours != null ? hm(s.sessionHours * 60) : '—';
  $('maxpv').textContent = s.sessionMaxPv ? 'Maks ' + nf(s.sessionMaxPv) + ' °C' : '';

  const z = s.zone, zb = $('zoneBox');
  zb.hidden = !z;
  if (z) {
    const lim = [z.maxRateUpCph ? `ısıtma ≤ ${z.maxRateUpCph}` : '', z.maxRateDownCph ? `soğuma ≤ ${z.maxRateDownCph}` : ''].filter(Boolean).join(', ');
    zb.innerHTML = `<b>⚠ Kritik bölge:</b> ${esc(z.name)} (${z.fromC}–${z.toC} °C)${lim ? ' · önerilen ' + lim + ' °C/sa' : ''}${z.note ? '<br><span class="hint">' + esc(z.note) + '</span>' : ''}`;
  }

  const al = s.alarms || [];
  $('alarms').innerHTML = al.map(a => `<div class="alarm ${a.level}"><span class="ic">${a.level === 'critical' ? '⛔' : a.level === 'warning' ? '⚠' : 'ℹ'}</span><span>${esc(a.text)}</span></div>`).join('');
  const crit = al.filter(a => a.level !== 'info').map(a => a.code).join(',');
  if (crit && crit !== S.lastCrit) notify(al.filter(a => a.level !== 'info'));
  S.lastCrit = crit;

  const t = s.time ? new Date(s.time) : null;
  $('lastUpd').textContent = t ? 'Son okuma: ' + t.toLocaleString('tr-TR') + ` · ${s.okCount} başarılı / ${s.errCount} hatalı okuma` : '';

  // tanı - ham değerler
  const lab = s.labels || {};
  $('rawVals').innerHTML = '<table><tr><th>Anahtar</th><th>Açıklama</th><th>Değer</th></tr>' +
    Object.keys(v).map(k => `<tr><td>${esc(k)}</td><td>${esc(lab[k]?.label || '')}</td><td>${v[k]} ${esc(lab[k]?.unit || '')}</td></tr>`).join('') + '</table>' +
    (s.lastError ? `<p class="hint">Son hata: ${esc(s.lastError)}</p>` : '');

  // grafik son noktayı ekle
  if (v.pv != null && t) {
    const ts = t.getTime();
    if (!S.hist.length || ts > S.hist[S.hist.length - 1][0]) {
      S.hist.push([ts, v.pv, v.sp, v.out]);
      const from = ts - S.rangeMin * 60000;
      while (S.hist.length && S.hist[0][0] < from) S.hist.shift();
      drawCharts();
    }
  }
}
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function notify(list) {
  if (!S.sound || !list.length) return;
  try {
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.6);
  } catch (e) { }
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    new Notification('Fırın alarmı', { body: list.map(a => a.text).join('\n') });
  }
}

/* ------------------------------------------------------------ geçmiş & grafik */
async function loadHistory() {
  try {
    const h = await api('/api/history?minutes=' + S.rangeMin + '&points=600');
    S.hist = h.rows; drawCharts(); renderTable();
  } catch (e) { }
}

function setupCanvas(cv) {
  if (!cv.dataset.h) cv.dataset.h = cv.getAttribute('height'); // CSS yüksekliği sabit kalsın
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = +cv.dataset.h;
  cv.style.height = h + 'px';
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  return { g, w, h };
}
function niceTicks(min, max, n) {
  const span = max - min || 1, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= n) || mag * 10;
  const out = []; for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(v); return out;
}
const fmtT = ms => { const d = new Date(ms); return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0'); };

let geomT = null;
function drawCharts(hoverX) {
  const rows = S.hist; const cv = $('chartT'), co = $('chartO');
  const L = 44, R = 8, T = 8, B = 22;
  {
    const { g, w, h } = setupCanvas(cv);
    if (rows.length < 2) { g.fillStyle = css('--ink-2'); g.font = '13px system-ui'; g.fillText('Veri bekleniyor…', L, h / 2); geomT = null; }
    else {
      const t0 = rows[0][0], t1 = rows[rows.length - 1][0];
      let ymax = 100; rows.forEach(r => { if (r[1] != null) ymax = Math.max(ymax, r[1]); if (r[2] != null) ymax = Math.max(ymax, r[2]); });
      const ticks = niceTicks(0, ymax * 1.05, 5); const y1 = ticks[ticks.length - 1] < ymax ? ymax * 1.05 : ticks[ticks.length - 1];
      const X = t => L + (t - t0) / ((t1 - t0) || 1) * (w - L - R), Y = v => T + (1 - v / y1) * (h - T - B);
      geomT = { X, Y, t0, t1, L, R, w };
      g.strokeStyle = css('--line'); g.lineWidth = 1; g.fillStyle = css('--ink-2'); g.font = '11px system-ui'; g.textAlign = 'right';
      ticks.forEach(v => { const y = Math.round(Y(v)) + .5; g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillText(v, L - 6, y + 4); });
      g.textAlign = 'center';
      niceTimeTicks(t0, t1).forEach(t => g.fillText(fmtT(t), X(t), h - 6));
      // kritik bölgeler (hafif bant)
      (S.zones || []).forEach(z => { g.fillStyle = css('--surface-2'); const ya = Y(Math.min(z.toC, y1)), yb = Y(z.fromC); if (yb > ya) g.fillRect(L, ya, w - L - R, yb - ya); });
      line(g, rows, 2, X, Y, css('--s2'), [6, 4]);
      line(g, rows, 1, X, Y, css('--s1'), []);
      if (hoverX != null) crosshair(g, rows, hoverX, X, Y, h, T, B);
    }
  }
  {
    const { g, w, h } = setupCanvas(co);
    if (rows.length >= 2) {
      const t0 = rows[0][0], t1 = rows[rows.length - 1][0];
      const X = t => L + (t - t0) / ((t1 - t0) || 1) * (w - L - R), Y = v => 4 + (1 - v / 100) * (h - 4 - 14);
      g.strokeStyle = css('--line'); g.fillStyle = css('--ink-2'); g.font = '11px system-ui'; g.textAlign = 'right';
      [0, 50, 100].forEach(v => { const y = Math.round(Y(v)) + .5; g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillText(v, L - 6, y + 4); });
      line(g, rows, 3, X, Y, css('--s1'), []);
    }
  }
}
function niceTimeTicks(t0, t1) {
  const span = t1 - t0, mins = [5, 10, 15, 30, 60, 120, 180, 360, 720].find(m => span / (m * 60000) <= 6) || 1440;
  const st = mins * 60000, off = new Date().getTimezoneOffset() * 60000, out = [];
  for (let t = Math.ceil((t0 - off) / st) * st + off; t <= t1; t += st) out.push(t); return out;
}
function line(g, rows, i, X, Y, color, dash) {
  g.strokeStyle = color; g.lineWidth = 2; g.setLineDash(dash); g.lineJoin = 'round'; g.beginPath();
  let pen = false; rows.forEach(r => { if (r[i] == null) { pen = false; return; } const x = X(r[0]), y = Y(r[i]); pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true; });
  g.stroke(); g.setLineDash([]);
}
function nearest(rows, t) { let best = rows[0]; for (const r of rows) if (Math.abs(r[0] - t) < Math.abs(best[0] - t)) best = r; return best; }
function crosshair(g, rows, hx, X, Y, h, T, B) {
  const gm = geomT; const t = gm.t0 + (hx - gm.L) / (gm.w - gm.L - gm.R) * (gm.t1 - gm.t0);
  const r = nearest(rows, t), x = X(r[0]);
  g.strokeStyle = css('--ink-2'); g.lineWidth = 1; g.beginPath(); g.moveTo(x + .5, T); g.lineTo(x + .5, h - B); g.stroke();
  [[1, '--s1'], [2, '--s2']].forEach(([i, c]) => { if (r[i] == null) return; g.fillStyle = css(c); g.strokeStyle = css('--surface'); g.lineWidth = 2; g.beginPath(); g.arc(x, Y(r[i]), 4.5, 0, 7); g.fill(); g.stroke(); });
  const tip = $('tipT'); tip.hidden = false;
  tip.innerHTML = `<b>${new Date(r[0]).toLocaleString('tr-TR', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}</b><br>PV ${nf(r[1], 1)} °C · SP ${nf(r[2], 0)} °C<br>Çıkış ${nf(r[3], 0)} %`;
  const cw = $('chartT').clientWidth; tip.style.left = Math.min(Math.max(x - tip.offsetWidth / 2, 0), cw - tip.offsetWidth) + 'px';
}
function bindHover() {
  const cv = $('chartT');
  const mv = e => { const p = e.touches ? e.touches[0] : e; const rc = cv.getBoundingClientRect(); const x = p.clientX - rc.left; if (geomT && x >= geomT.L) drawCharts(x); };
  const out = () => { $('tipT').hidden = true; drawCharts(); };
  cv.addEventListener('mousemove', mv); cv.addEventListener('mouseleave', out);
  cv.addEventListener('touchstart', mv, { passive: true }); cv.addEventListener('touchmove', mv, { passive: true }); cv.addEventListener('touchend', () => setTimeout(out, 1500));
}
function renderTable() {
  const rows = S.hist; const step = Math.max(1, Math.floor(rows.length / 40));
  let html = '<table><tr><th>Zaman</th><th>PV °C</th><th>SP °C</th><th>Çıkış %</th></tr>';
  for (let i = rows.length - 1; i >= 0; i -= step) { const r = rows[i]; html += `<tr><td>${fmtT(r[0])}</td><td>${nf(r[1], 1)}</td><td>${nf(r[2])}</td><td>${nf(r[3])}</td></tr>`; }
  $('histTable').innerHTML = html + '</table>';
}

/* ------------------------------------------------------------ kayıtlar */
async function loadLogs() {
  try {
    const ss = await api('/api/sessions');
    $('sessions').innerHTML = ss.length ? '<table><tr><th>Başlangıç</th><th>Süre</th><th>Maks</th><th>kWh</th><th>Maliyet</th></tr>' +
      ss.map(x => `<tr><td>${esc(x.start)}</td><td>${esc(x.hours)} sa</td><td>${esc(x.maxC)} °C</td><td>${esc(x.kwh)}</td><td>${esc(x.cost)}</td></tr>`).join('') + '</table>' : '<p class="hint">Henüz tamamlanmış pişirim yok.</p>';
    const lf = await api('/api/logs');
    const k = S.key ? '&key=' + encodeURIComponent(S.key) : '';
    $('logs').innerHTML = lf.length ? '<table><tr><th>Dosya</th><th>Boyut</th><th>Tarih</th></tr>' +
      lf.map(f => `<tr><td><a href="${S.base}/api/logs/file?name=${encodeURIComponent(f.name)}${k}" download>${esc(f.name)}</a></td><td>${(f.size / 1024).toFixed(0)} KB</td><td>${esc(f.modified)}</td></tr>`).join('') + '</table>' : '<p class="hint">Kayıt yok.</p>';
  } catch (e) { $('sessions').textContent = 'Yüklenemedi: ' + e.message; }
}

/* ------------------------------------------------------------ hesaplayıcı */
function calc() {
  const a = +$('c1a').value, b = +$('c1b').value, r = +$('c1c').value;
  $('c1r').innerHTML = r > 0 ? `Süre: <b>${hm(Math.abs(b - a) / r * 60)}</b> (${nf(Math.abs(b - a) / r, 2)} sa)` : 'Hız 0\'dan büyük olmalı';
  const P = +$('c2p').value, o = +$('c2o').value, t = +$('c2t').value, f = +$('c2f').value, kg = +$('c2k').value;
  const E = P * o / 100 * t;
  $('c2r').innerHTML = `Enerji: <b>${nf(E, 1)} kWh</b> · Maliyet: <b>${nf(E * f, 2)}</b>` + (kg > 0 ? ` · Özgül tüketim: <b>${nf(E / kg, 2)} kWh/kg</b>` : '');
  plan();
}
function planRow(tg = '', rt = '', hd = 0) {
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input type="number" value="${tg}"></td><td><input type="number" value="${rt}"></td><td><input type="number" value="${hd}"></td><td><button class="x">×</button></td>`;
  tr.querySelector('.x').onclick = () => { tr.remove(); plan(); savePlan(); };
  tr.querySelectorAll('input').forEach(i => i.oninput = () => { plan(); savePlan(); });
  $('planTbl').tBodies[0].appendChild(tr);
}
function planData() { return [...$('planTbl').tBodies[0].rows].map(r => [...r.querySelectorAll('input')].map(i => +i.value)); }
function savePlan() { localStorage.setItem('plan', JSON.stringify(planData())); }
function plan() {
  let T = +$('planStart').value, tot = 0, warn = []; const zones = S.zones || [];
  planData().forEach(([tg, rt, hd], i) => {
    if (rt > 0) tot += Math.abs(tg - T) / rt * 60;
    tot += hd;
    zones.forEach(z => {
      const lo = Math.min(T, tg), hi = Math.max(T, tg);
      if (hi > z.fromC && lo < z.toC) {
        const up = tg > T, lim = up ? z.maxRateUpCph : z.maxRateDownCph;
        if (lim && rt > lim) warn.push(`Segment ${i + 1}: ${z.name} bölgesinden ${rt} °C/sa ile ${up ? 'ısıtma' : 'soğuma'} (önerilen ≤ ${lim})`);
      }
    });
    T = tg;
  });
  $('planRes').innerHTML = `Toplam program süresi: <b>${hm(tot)}</b>` + (warn.length ? '<br>' + warn.map(w => '⚠ ' + esc(w)).join('<br>') : '');
}

/* ------------------------------------------------------------ tanı */
async function scan() {
  $('scRes').textContent = 'Okunuyor…';
  try {
    const r = await api(`/api/scan?start=${+$('scStart').value}&count=${+$('scCount').value}&fc=${$('scFc').value}`);
    if (!r.ok) { $('scRes').innerHTML = `<p class="hint">Hata: ${esc(r.error)}</p>`; return; }
    $('scRes').innerHTML = (r.simulated ? '<p class="hint">Simülatör modunda: değerler örnektir.</p>' : '') +
      '<table><tr><th>Adres</th><th>Modicon</th><th>uint16</th><th>int16</th><th>/10</th><th>Hex</th></tr>' +
      r.rows.map(x => `<tr><td>${x.address}</td><td>${$('scFc').value === '1' ? 'bit' : x.modicon}</td><td>${x.uint16}</td><td>${x.int16}</td><td>${(x.int16 / 10).toFixed(1)}</td><td>${x.hex}</td></tr>`).join('') + '</table>';
  } catch (e) { $('scRes').textContent = 'Hata: ' + e.message; }
}
function applyConfig(c) {
  S.zones = c.zones;
  $('cfgInfo').innerHTML = `Mod: <b>${esc(c.mode)}</b>` + (c.link ? ` · Bağlantı ${esc(c.link)} (${esc(c.linkInfo || '')})` : '') +
    ` · Port ${esc(c.serial.port)} ${c.serial.baud} ${esc(c.serial.parity)} · Slave ${c.serial.slaveId} · Fırın gücü ${c.powerKw} kW · ${c.pricePerKwh} ${esc(c.currency)}/kWh`;
  if (!localStorage.getItem('c2p')) { $('c2p').value = c.powerKw; $('c2f').value = c.pricePerKwh; }
  plan(); drawCharts();
}
async function loadConfig() {
  if (S.mode === 'mqtt') return;   // MQTT'de 'config' konusu gelince applyConfig çağrılır
  try { applyConfig(await api('/api/config')); } catch (e) { }
}
function exportCsv() {
  const rows = S.hist; if (!rows.length) return;
  const lines = ['zaman;pv_C;sp_C;cikis_yuzde'].concat(rows.map(r => [new Date(r[0]).toLocaleString('tr-TR'), r[1] ?? '', r[2] ?? '', r[3] ?? ''].join(';').replace(/\./g, ',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
  a.download = 'firin_' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.csv';
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function showModeFields() {
  const m = $('setMode').value;
  $('mqttFields').hidden = m !== 'mqtt'; $('httpFields').hidden = m !== 'http';
}

/* ------------------------------------------------------------ başlat */
function schedule() {
  clearInterval(S.timer); clearInterval(S.histTimer);
  S.timer = setInterval(() => { if (!document.hidden) refresh(); }, Math.max(1, S.poll) * 1000);
  // MQTT'de geçmiş yalnız açılışta/aralık değişince istenir (veri kotası); canlı noktalar durumdan eklenir
  S.histTimer = setInterval(() => { if (!document.hidden && S.mode !== 'mqtt') loadHistory(); }, 60000);
}
function init() {
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'logs') loadLogs();
    if (b.dataset.tab === 'home') drawCharts();
  });
  document.querySelectorAll('#range button').forEach(b => {
    b.classList.toggle('on', +b.dataset.m === S.rangeMin);
    b.onclick = () => { S.rangeMin = +b.dataset.m; localStorage.setItem('range', S.rangeMin); document.querySelectorAll('#range button').forEach(x => x.classList.toggle('on', x === b)); loadHistory(); };
  });
  $('setUrl').value = S.base; $('setKey').value = S.key; $('setPoll').value = S.poll; $('setSound').checked = S.sound;
  $('setMode').value = S.mode; $('setMqttUrl').value = S.mq.url; $('setMqttUser').value = S.mq.user; $('setMqttPass').value = S.mq.pass; $('setDevId').value = S.mq.dev;
  $('setMode').onchange = showModeFields; showModeFields();
  $('csvBtn').onclick = exportCsv;
  $('saveSet').onclick = () => {
    S.base = $('setUrl').value.trim(); S.key = $('setKey').value; S.poll = +$('setPoll').value || 3; S.sound = $('setSound').checked;
    S.mode = $('setMode').value;
    S.mq = { url: $('setMqttUrl').value.trim(), user: $('setMqttUser').value.trim(), pass: $('setMqttPass').value, dev: $('setDevId').value.trim() || 'firin1' };
    localStorage.setItem('gw', S.base); localStorage.setItem('key', S.key); localStorage.setItem('poll', S.poll); localStorage.setItem('sound', S.sound ? '1' : '0');
    localStorage.setItem('mode', S.mode); localStorage.setItem('mqUrl', S.mq.url); localStorage.setItem('mqUser', S.mq.user); localStorage.setItem('mqPass', S.mq.pass); localStorage.setItem('devId', S.mq.dev);
    if (S.sound && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    S.hist = []; M.status = null; M.config = null; M.lastMsg = 0; M.online = null;
    mqttStart(); schedule(); refresh(); loadHistory(); loadConfig();
  };
  $('scGo').onclick = scan;
  ['c1a', 'c1b', 'c1c', 'c2p', 'c2o', 'c2t', 'c2f', 'c2k', 'planStart'].forEach(id => $(id).oninput = calc);
  $('planAdd').onclick = () => { planRow(1000, 100, 0); savePlan(); plan(); };
  const saved = JSON.parse(localStorage.getItem('plan') || 'null') || [[600, 100, 30], [1000, 150, 0], [1280, 60, 20], [25, 150, 0]];
  saved.forEach(r => planRow(...r));
  bindHover();
  window.addEventListener('resize', () => drawCharts());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (S.mode === 'mqtt') { if (!M.c) mqttStart(); } else { refresh(); loadHistory(); }
  });
  calc(); mqttStart(); refresh(); loadHistory(); loadConfig(); schedule();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => { });
}
init();
