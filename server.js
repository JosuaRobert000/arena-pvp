// Arena PVP - servidor online (Node.js + WebSocket)
// O servidor controla vida, colete, kills, placar, rodadas e tempo.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const FLAT = !fs.existsSync(path.join(__dirname, 'public'));
const PUB = FLAT ? __dirname : path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

const WP = { m4: { dmg: 21, hd: 33, rate: .09 }, g3: { dmg: 30, hd: 50, rate: .13 }, fal: { dmg: 34, hd: 56, rate: .15 }, deagle: { dmg: 55, hd: 100, rate: .4 }, knife: { dmg: 35, hd: 35, rate: .45 } };
const ROUND_TIME = 120, WINS = 5, BETWEEN = 3500, OVER_WAIT = 10000, MAX_PER_TEAM = 5;

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.end('ok'); return; }
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  if (FLAT && p !== '/index.html') { res.writeHead(404); res.end('404'); return; }
  const f = path.join(PUB, path.normalize(p));
  if (!f.startsWith(PUB)) { res.writeHead(403); res.end(); return; }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(d);
  });
});
const wss = new WebSocketServer({ server, maxPayload: 4096 });

const rooms = new Map();
let nextId = 1;
const num = (v, lo, hi, d = 0) => (typeof v === 'number' && isFinite(v)) ? Math.max(lo, Math.min(hi, v)) : d;
const vec = (a, lim) => Array.isArray(a) && a.length === 3 ? a.map(v => num(v, -lim, lim)) : null;

class Room {
  constructor(code) {
    this.code = code; this.players = new Map(); this.phase = 'lobby'; this.host = null;
    this.sc = [0, 0]; this.tm = ROUND_TIME; this.rn = 0; this.timer = null; this.startT = null; this.pickT = null;
  }
  send(p, o) { if (p.ws.readyState === 1) p.ws.send(JSON.stringify(o)); }
  all(o, except) { const s = JSON.stringify(o); for (const p of this.players.values()) if (p !== except && p.ws.readyState === 1) p.ws.send(s); }
  list() { return [...this.players.values()]; }
  roster() { return this.list().map(p => ({ id: p.id, name: p.name, team: p.team, w: p.w, ready: p.ready, k: p.k, d: p.d })); }
  sendRoster() { this.all({ t: 'roster', players: this.roster(), host: this.host, phase: this.phase }); }
  join(ws, name) {
    const pl = this.list();
    if (pl.length >= MAX_PER_TEAM * 2) return null;
    const c = [0, 0]; pl.forEach(p => c[p.team]++);
    const team = c[0] <= c[1] ? 0 : 1;
    if (c[team] >= MAX_PER_TEAM) return null;
    const used = new Set(pl.filter(p => p.team === team).map(p => p.slot));
    let slot = 0; while (used.has(slot)) slot++;
    const p = { id: nextId++, ws, name, team, slot, w: 'm4', ready: false, in: false, alive: false, hp: 100, ar: 50, k: 0, d: 0, rollUntil: 0, rollCd: 0, x: 0, y: 0, z: 0, yw: 0, pt: 0, kn: 0, lastT: Date.now(), lastHit: 0, lastFire: 0, bucket: 60, bt: Date.now(), room: this };
    this.players.set(p.id, p);
    if (!this.host) this.host = p.id;
    this.send(p, { t: 'welcome', id: p.id, team, code: this.code, phase: this.phase, host: this.host, players: this.roster() });
    this.sendRoster();
    return p;
  }
  leave(p) {
    this.players.delete(p.id);
    if (!this.players.size) { this.stop(); rooms.delete(this.code); return; }
    if (this.host === p.id) this.host = this.list()[0].id;
    this.sendRoster();
    const c = [0, 0]; this.list().forEach(q => c[q.team]++);
    if (this.phase !== 'lobby' && (!c[0] || !c[1])) { this.resetToLobby('Aguardando adversários'); return; }
    if (this.phase === 'live') { p.alive = false; this.check(); }
    if (this.phase === 'pick') this.tryStart();
  }
  stop() { clearTimeout(this.timer); clearTimeout(this.startT); clearTimeout(this.pickT); }
  tryStart() {
    if (this.phase !== 'pick') return;
    clearTimeout(this.startT); this.startT = null;
    const pl = this.list();
    if (pl.length && pl.every(p => p.ready)) this.startT = setTimeout(() => this.startMatch(), 800);
  }
  begin() {
    if (this.phase !== 'lobby') return;
    const c = [0, 0]; this.list().forEach(p => c[p.team]++);
    if (!c[0] || !c[1]) { const h = this.players.get(this.host); if (h) this.send(h, { t: 'wait', msg: 'Precisa de ao menos 1 jogador em cada equipe' }); return; }
    this.phase = 'pick';
    this.list().forEach(p => { p.ready = false; });
    this.all({ t: 'pickstart' });
    this.sendRoster();
    clearTimeout(this.pickT);
    this.pickT = setTimeout(() => { this.pickT = null; if (this.phase === 'pick') this.startMatch(); }, 12000);
  }
  startMatch() {
    clearTimeout(this.pickT); this.pickT = null;
    const rd = this.list().filter(p => p.ready), c = [0, 0]; rd.forEach(p => c[p.team]++);
    if (!c[0] || !c[1]) { this.resetToLobby('Aguardando adversários'); return; }
    this.sc = [0, 0]; this.rn = 0;
    this.list().forEach(p => { p.k = 0; p.d = 0; });
    this.all({ t: 'start', players: this.roster() });
    this.startRound();
  }
  startRound() {
    this.rn++; this.phase = 'live'; this.tm = ROUND_TIME;
    const sp = {};
    for (const p of this.players.values()) {
      p.in = p.ready;
      if (!p.in) continue;
      p.alive = true; p.hp = 100; p.ar = 50; p.kn = 0; p.lastT = Date.now();
      p.x = p.team ? 43 : -43; p.z = -16 + p.slot * 8; p.y = 0; p.yw = p.team ? -Math.PI / 2 : Math.PI / 2; p.pt = .1;
      sp[p.id] = { x: p.x, z: p.z, yw: p.yw };
    }
    this.all({ t: 'round', n: this.rn, sc: this.sc, tm: this.tm, sp });
    this.sendRoster();
  }
  check() {
    if (this.phase !== 'live') return;
    const a = [0, 0], t = [0, 0];
    for (const p of this.players.values()) if (p.in) { t[p.team]++; if (p.alive) a[p.team]++; }
    if (!t[0] || !t[1]) { this.resetToLobby('Aguardando adversários'); return; }
    if (!a[0] || !a[1]) this.endRound(a[0] ? 0 : a[1] ? 1 : -1);
  }
  endRound(w) {
    if (this.phase !== 'live') return;
    this.phase = 'between';
    if (w >= 0) this.sc[w]++;
    this.all({ t: 'rend', w, sc: this.sc });
    if (this.sc[0] >= WINS || this.sc[1] >= WINS) {
      this.phase = 'over';
      this.timer = setTimeout(() => this.resetToLobby(), OVER_WAIT);
    } else this.timer = setTimeout(() => this.startRound(), BETWEEN);
  }
  resetToLobby(msg) {
    this.stop(); this.phase = 'lobby'; this.sc = [0, 0];
    this.list().forEach(p => { p.ready = false; p.in = false; p.alive = false; p.k = 0; p.d = 0; });
    this.all({ t: 'lobby', msg: msg || '' });
    this.sendRoster();
  }
  tick(dt) {
    if (this.phase !== 'live') return;
    this.tm -= dt;
    if (this.tm <= 0) {
      const a = [0, 0]; for (const p of this.players.values()) if (p.in && p.alive) a[p.team]++;
      this.endRound(a[0] > a[1] ? 0 : a[1] > a[0] ? 1 : -1); return;
    }
    const arr = [];
    for (const p of this.players.values()) if (p.in && p.alive) arr.push([p.id, +p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), +p.yw.toFixed(3), +p.pt.toFixed(3), p.kn, p.cr | 0]);
    this.all({ t: 'snap', p: arr, tm: Math.ceil(this.tm) });
  }
  onMsg(p, m) {
    switch (m.t) {
      case 'team': {
        const nt = m.team === 1 ? 1 : 0;
        if (p.in || p.team === nt) break;
        if (this.phase === 'pick' || (this.phase !== 'lobby' && p.ready)) break;
        const mates = this.list().filter(q => q.team === nt);
        if (mates.length >= MAX_PER_TEAM) { this.send(p, { t: 'wait', msg: 'Equipe cheia (máximo 5)' }); break; }
        const used = new Set(mates.map(q => q.slot)); let slot = 0; while (used.has(slot)) slot++;
        p.team = nt; p.slot = slot; this.sendRoster();
        break;
      }
      case 'begin': { if (p.id === this.host) this.begin(); break; }
      case 'stab': {
        if (this.phase !== 'live' || !p.in || !p.alive || !p.kn) break;
        const now = Date.now(); if (now - (p.lastStab || 0) < 250) break;
        p.lastStab = now; this.all({ t: 'stab', id: p.id }, p);
        break;
      }
      case 'roll': {
        if (this.phase !== 'live' || !p.in || !p.alive) break;
        const now = Date.now(); if (now < p.rollCd) break;
        p.rollCd = now + 1000; p.rollUntil = now + 650;
        this.all({ t: 'roll', id: p.id, rh: num(m.rh, -10, 10) }, p);
        break;
      }
      case 'ready': {
        if (this.phase !== 'lobby') {
          p.w = WP[m.w] && m.w !== 'knife' ? m.w : 'm4'; p.ready = true; this.sendRoster();
          if (this.phase === 'pick') this.tryStart();
          else this.send(p, { t: 'wait', msg: 'Aguardando a próxima rodada' });
        }
        break;
      }
      case 'st': {
        if (this.phase !== 'live' || !p.in || !p.alive) break;
        const now = Date.now(), dt = Math.max(.02, Math.min(.25, (now - p.lastT) / 1000)); p.lastT = now;
        let x = num(m.x, -70, 70, p.x), z = num(m.z, -50, 50, p.z);
        const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz), mx = 14 * dt + .6;
        if (d > mx) { x = p.x + dx / d * mx; z = p.z + dz / d * mx; }
        p.x = x; p.z = z; p.y = num(m.y, 0, 6, 0); p.yw = num(m.yaw, -10, 10); p.pt = num(m.pt, -1.6, 1.6); p.kn = m.kn ? 1 : 0; p.cr = (m.cr | 0) & 7;
        break;
      }
      case 'gren': {
        if (this.phase !== 'live' || !p.in || !p.alive) break;
        const now = Date.now();
        if (now - (p.lastGren || 0) < 800) break;
        p.lastGren = now;
        const o = vec(m.o, 90), v = vec(m.v, 40);
        if (o && v) this.all({ t: 'gren', id: p.id, o, v }, p);
        break;
      }
      case 'fire': {
        if (this.phase !== 'live' || !p.in || !p.alive || p.kn) break;
        const now = Date.now(), wp = WP[p.w];
        if (now - p.lastFire < wp.rate * 600) break;
        p.lastFire = now;
        const o = vec(m.o, 90), d = vec(m.d, 1.5);
        if (o && d) this.all({ t: 'fire', id: p.id, o, d }, p);
        break;
      }
      case 'hit': {
        if (this.phase !== 'live' || !p.in || !p.alive) break;
        const v = this.players.get(m.tid);
        if (!v || !v.in || !v.alive || v.team === p.team) break;
        const knife = m.kn && p.kn, wp = knife ? WP.knife : WP[p.w], now = Date.now();
        if (now - p.lastHit < wp.rate * 600) break;
        const dist = Math.hypot(v.x - p.x, v.z - p.z);
        if (dist > (knife ? 5 : 140)) break;
        p.lastHit = now;
        let amt = knife ? wp.dmg : (m.hd ? wp.hd : wp.dmg);
        if (now < v.rollUntil) amt *= .3;
        const raw = amt;
        if (v.ar > 0) { const a = Math.min(v.ar, amt * .5); v.ar -= a; amt -= a; }
        v.hp -= amt;
        const out = { t: 'dmg', v: v.id, k: p.id, amt: raw, hp: Math.max(0, Math.round(v.hp * 10) / 10), ar: Math.round(v.ar * 10) / 10, kn: knife ? 1 : 0 };
        if (v.hp <= 0) { v.hp = 0; v.alive = false; v.d++; p.k++; p.ar = Math.min(100, p.ar + 12); out.hp = 0; out.kar = p.ar; }
        this.all(out);
        if (!v.alive) { this.sendRoster(); this.check(); }
        break;
      }
      case 'ping': this.send(p, { t: 'pong', ts: m.ts }); break;
    }
  }
}

setInterval(() => { for (const r of rooms.values()) r.tick(.05); }, 50);

wss.on('connection', ws => {
  ws.isAlive = true; let pl = null;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (_) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (!pl) {
      if (m.t !== 'join') return;
      const name = String(m.name || 'Jogador').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 14) || 'Jogador';
      const code = String(m.room || 'GERAL').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'GERAL';
      let r = rooms.get(code); if (!r) { r = new Room(code); rooms.set(code, r); }
      pl = r.join(ws, name);
      if (!pl) { ws.send(JSON.stringify({ t: 'err', m: 'Sala cheia (máximo 5 contra 5)' })); ws.close(); if (!r.players.size) rooms.delete(code); }
      return;
    }
    const now = Date.now(); pl.bucket = Math.min(80, pl.bucket + (now - pl.bt) * .08); pl.bt = now;
    if (pl.bucket < 1) return; pl.bucket--;
    pl.room.onMsg(pl, m);
  });
  ws.on('close', () => { if (pl) pl.room.leave(pl); });
  ws.on('error', () => {});
});

setInterval(() => { wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); }); }, 15000);

server.listen(PORT, () => console.log('Arena PVP online na porta ' + PORT));
