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
// ===================== CONTAS + RANQUEADO =====================
const crypto = require('crypto'), https = require('https');
const DATA_DIR = process.env.DATA_DIR || __dirname, DATA_FILE = path.join(DATA_DIR, 'data.json');
const GOOGLE_ID = process.env.GOOGLE_CLIENT_ID || '';
const TIERS = [[0, 'BRONZE'], [200, 'PRATA'], [400, 'OURO'], [600, 'PLATINA'], [900, 'DIAMANTE']];
const PR_START = 100, LEAVE_PEN = 25;
let DB = { acc: {}, nextAcc: 1 };
try { DB = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (_) { }
const byName = new Map(), byTok = new Map(), byGid = new Map();
for (const a of Object.values(DB.acc)) { byName.set(a.name.toLowerCase(), a); (a.tks || []).forEach(t => byTok.set(t, a)); if (a.gid) byGid.set(a.gid, a); }
let saveT = null;
function save() { if (saveT) return; saveT = setTimeout(() => { saveT = null; try { fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(DB)); fs.renameSync(DATA_FILE + '.tmp', DATA_FILE); } catch (e) { console.error('save', e.message); } }, 1500); }
const seasonId = () => { const d = new Date(); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); };
const seasonDays = () => { const d = new Date(); return Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - d.getTime()) / 864e5); };
const tierOf = pr => { let t = 0; TIERS.forEach((x, i) => { if (pr >= x[0]) t = i; }); return t; };
function roll(a) { const s = seasonId(); if (a.season !== s) { if (a.season) { (a.hist = a.hist || []).push({ s: a.season, pr: a.pr, t: tierOf(a.pr) }); a.hist = a.hist.slice(-12); a.pr = Math.floor(a.pr / 2); } a.season = s; a.sw = 0; a.sl = 0; save(); } return a; }
function newAcc(name, extra) {
  const a = Object.assign({ id: DB.nextAcc++, name, pr: PR_START, w: 0, l: 0, k: 0, d: 0, sw: 0, sl: 0, season: seasonId(), tks: [], hist: [], created: Date.now() }, extra);
  DB.acc[a.id] = a; byName.set(name.toLowerCase(), a); if (a.gid) byGid.set(a.gid, a); save(); return a;
}
function newTok(a) { const t = crypto.randomBytes(24).toString('hex'); a.tks.push(t); if (a.tks.length > 5) byTok.delete(a.tks.shift()); byTok.set(t, a); save(); return t; }
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const cleanName = n => String(n || '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 14);
const profOf = a => { roll(a); const t = tierOf(a.pr), nx = TIERS[t + 1]; return { name: a.name, pr: a.pr, tier: t, tn: TIERS[t][1], lo: TIERS[t][0], nx: nx ? nx[0] : null, w: a.w, l: a.l, k: a.k, d: a.d, sw: a.sw, sl: a.sl, season: a.season, days: seasonDays(), hist: a.hist || [], google: !!a.gid }; };
function leaderboard() {
  const s = seasonId();
  return Object.values(DB.acc).map(roll).filter(a => a.sw + a.sl > 0).sort((a, b) => b.pr - a.pr || b.sw - a.sw).slice(0, 10).map(a => ({ name: a.name, pr: a.pr, tier: tierOf(a.pr), w: a.sw, l: a.sl }));
}
function verifyGoogle(cred) {
  return new Promise(res => {
    if (!GOOGLE_ID || typeof cred !== 'string' || cred.length > 3000) return res(null);
    const rq = https.get('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred), r => {
      let b = ''; r.on('data', d => { b += d; if (b.length > 8000) r.destroy(); });
      r.on('end', () => { try { const j = JSON.parse(b); if (j.aud === GOOGLE_ID && j.sub && +j.exp * 1000 > Date.now()) return res(j); } catch (_) { } res(null); });
    });
    rq.on('error', () => res(null)); rq.setTimeout(6000, () => { rq.destroy(); res(null); });
  });
}
async function authMsg(ws, m) {
  const out = o => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  ws.authN = (ws.authN || 0) + 1; if (ws.authN > 12) { ws.close(); return; }
  if (m.t === 'cfg') return out({ t: 'cfg', gid: GOOGLE_ID, season: seasonId(), days: seasonDays() });
  if (m.t === 'lb') return out({ t: 'lb', list: leaderboard(), season: seasonId(), days: seasonDays() });
  if (m.t === 'tok') { const a = byTok.get(String(m.tok || '')); return out(a ? { t: 'auth', ok: 1, tok: m.tok, prof: profOf(a) } : { t: 'auth', ok: 0 }); }
  if (m.t === 'reg') {
    const name = cleanName(m.name), pw = String(m.pw || '');
    if (name.length < 3) return out({ t: 'autherr', m: 'Nome precisa de 3 a 14 caracteres' });
    if (pw.length < 4 || pw.length > 40) return out({ t: 'autherr', m: 'Senha precisa de 4 a 40 caracteres' });
    if (byName.has(name.toLowerCase())) return out({ t: 'autherr', m: 'Esse nome já existe' });
    const salt = crypto.randomBytes(12).toString('hex'), a = newAcc(name, { salt, ph: hashPw(pw, salt) });
    return out({ t: 'auth', ok: 1, tok: newTok(a), prof: profOf(a) });
  }
  if (m.t === 'login') {
    const a = byName.get(cleanName(m.name).toLowerCase());
    if (!a || !a.ph || hashPw(String(m.pw || ''), a.salt) !== a.ph) return out({ t: 'autherr', m: 'Nome ou senha incorretos' });
    return out({ t: 'auth', ok: 1, tok: newTok(a), prof: profOf(a) });
  }
  if (m.t === 'glogin') {
    const j = await verifyGoogle(m.cred);
    if (!j) return out({ t: 'autherr', m: 'Falha no login com Google' });
    let a = byGid.get(j.sub);
    if (!a) {
      let base = cleanName(j.given_name || j.name || 'Jogador') || 'Jogador', nm = base, i = 1;
      while (byName.has(nm.toLowerCase())) { nm = base.slice(0, 11) + (++i); }
      a = newAcc(nm, { gid: j.sub });
    }
    return out({ t: 'auth', ok: 1, tok: newTok(a), prof: profOf(a) });
  }
  if (m.t === 'prof') { const a = byTok.get(String(m.tok || '')); return out(a ? { t: 'prof', prof: profOf(a) } : { t: 'autherr', m: 'Entre na sua conta' }); }
}
// ---- fila ranqueada
const queue = [];
function qOut(ws, o) { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }
function qJoin(ws, m) {
  const a = byTok.get(String(m.tok || '')); if (!a) return qOut(ws, { t: 'autherr', m: 'Entre na sua conta' });
  if (queue.some(q => q.acct.id === a.id)) { const i = queue.findIndex(q => q.acct.id === a.id); try { queue[i].ws.close(); } catch (_) { } queue.splice(i, 1); }
  roll(a); queue.push({ ws, acct: a, t0: Date.now() }); ws.inQ = true; qBroadcast();
}
function qLeave(ws) { const i = queue.findIndex(q => q.ws === ws); if (i >= 0) { queue.splice(i, 1); qBroadcast(); } }
function qBroadcast() { queue.forEach(q => qOut(q.ws, { t: 'q', n: queue.length })); }
setInterval(() => {
  queue.forEach((q, i) => { if (q.ws.readyState !== 1) queue.splice(i, 1); });
  if (queue.length < 2) return;
  const o = queue.reduce((x, y) => x.t0 < y.t0 ? x : y), wait = (Date.now() - o.t0) / 1000, rng = 200 + wait * 15;
  const cand = queue.filter(q => Math.abs(q.acct.pr - o.acct.pr) <= rng).sort((a, b) => Math.abs(a.acct.pr - o.acct.pr) - Math.abs(b.acct.pr - o.acct.pr)).slice(0, MAX_PER_TEAM * 2);
  if (cand.length < MAX_PER_TEAM * 2 && !(wait >= 60 && cand.length >= 2)) return;
  let code; do { code = 'R' + String(1000 + Math.floor(Math.random() * 9000)); } while (rooms.has(code));
  const r = new Room(code); r.ranked = true; r.exp = new Set(cand.map(c => c.acct.id)); r.arrived = new Set(); rooms.set(code, r);
  r.expT = setTimeout(() => { r.expT = null; if (r.phase === 'lobby') r.begin(); if (!r.players.size) { rooms.delete(code); } }, 25000);
  for (const c of cand) { const i = queue.indexOf(c); if (i >= 0) queue.splice(i, 1); qOut(c.ws, { t: 'match', room: code }); }
  qBroadcast();
}, 1000);
function applyRanked(r, winTeam) {
  const ps = r.list().filter(p => p.acct && p.in);
  const avg = t => { const x = ps.filter(p => p.team === t); return x.length ? x.reduce((s, p) => s + p.acct.pr, 0) / x.length : PR_START; };
  const av = [avg(0), avg(1)];
  for (const p of ps) {
    const a = p.acct, own = av[p.team], opp = av[1 - p.team], E = 1 / (1 + Math.pow(10, (opp - own) / 400)), won = p.team === winTeam;
    let d = won ? Math.max(12, Math.min(38, Math.round(40 * (1 - E)))) : -Math.max(8, Math.min(30, Math.round(32 * E)));
    if (a.pr + d < 0) d = -a.pr;
    roll(a); a.pr += d; if (won) { a.w++; a.sw++; } else { a.l++; a.sl++; } a.k += p.k; a.d += p.d;
    r.send(p, { t: 'rank', won, d, prof: profOf(a) });
  }
  save();
}
function leavePenalty(r, p) {
  if (!r.ranked || !p.acct || !p.in || r.closed || (r.phase !== 'live' && r.phase !== 'between')) return;
  const a = p.acct; roll(a); const d = Math.min(LEAVE_PEN, a.pr); a.pr -= d; a.l++; a.sl++; a.k += p.k; a.d += p.d; p.in = false; p.acct = null; save();
}
// ==============================================================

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
  join(ws, name, acct) {
    const pl = this.list();
    if (pl.length >= MAX_PER_TEAM * 2) return null;
    const c = [0, 0]; pl.forEach(p => c[p.team]++);
    const team = c[0] <= c[1] ? 0 : 1;
    if (c[team] >= MAX_PER_TEAM) return null;
    const used = new Set(pl.filter(p => p.team === team).map(p => p.slot));
    let slot = 0; while (used.has(slot)) slot++;
    const p = { id: nextId++, ws, name, team, slot, w: 'm4', ready: false, in: false, alive: false, hp: 100, ar: 50, k: 0, d: 0, rollUntil: 0, rollCd: 0, x: 0, y: 0, z: 0, yw: 0, pt: 0, kn: 0, lastT: Date.now(), lastHit: 0, lastFire: 0, bucket: 60, bt: Date.now(), room: this };
    p.acct = acct || null;
    this.players.set(p.id, p);
    if (this.ranked && acct) { this.arrived.add(acct.id); if (this.arrived.size >= this.exp.size) setTimeout(() => this.begin(), 1500); }
    if (!this.host) this.host = p.id;
    this.send(p, { t: 'welcome', id: p.id, team, code: this.code, phase: this.phase, host: this.host, players: this.roster() });
    this.sendRoster();
    return p;
  }
  leave(p) {
    leavePenalty(this, p);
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
    if (this.phase !== 'lobby' || this.closed) return;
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
      if (this.ranked && !this.closed) { this.closed = true; applyRanked(this, this.sc[0] >= WINS ? 0 : 1); }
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
      if (['cfg', 'lb', 'tok', 'reg', 'login', 'glogin', 'prof'].includes(m.t)) { authMsg(ws, m); return; }
      if (m.t === 'queue') { qJoin(ws, m); return; }
      if (m.t === 'unq') { qLeave(ws); return; }
      if (m.t === 'rooms') {
        const list = [...rooms.values()].filter(r => r.players.size && !r.ranked).map(r => ({ code: r.code, n: r.players.size, ph: r.phase === 'lobby' ? 0 : 1, sc: r.sc })).sort((a, b) => b.n - a.n).slice(0, 12);
        if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'rooms', list })); return;
      }
      if (m.t !== 'join') return;
      const name = String(m.name || 'Jogador').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 14) || 'Jogador';
      const code = String(m.room || 'GERAL').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'GERAL';
      const acct = byTok.get(String(m.tok || '')) || null;
      let r = rooms.get(code);
      if (r && r.ranked && !(acct && r.exp.has(acct.id))) { ws.send(JSON.stringify({ t: 'err', m: 'Sala ranqueada: só para jogadores da fila' })); ws.close(); return; }
      if (!r && /^R\d{4}$/.test(code)) { ws.send(JSON.stringify({ t: 'err', m: 'Código reservado para o ranqueado' })); ws.close(); return; }
      if (!r) { r = new Room(code); rooms.set(code, r); }
      pl = r.join(ws, acct ? acct.name : name, acct);
      if (!pl) { ws.send(JSON.stringify({ t: 'err', m: 'Sala cheia (máximo 5 contra 5)' })); ws.close(); if (!r.players.size) rooms.delete(code); }
      return;
    }
    const now = Date.now(); pl.bucket = Math.min(80, pl.bucket + (now - pl.bt) * .08); pl.bt = now;
    if (pl.bucket < 1) return; pl.bucket--;
    pl.room.onMsg(pl, m);
  });
  ws.on('close', () => { qLeave(ws); if (pl) pl.room.leave(pl); });
  ws.on('error', () => {});
});

setInterval(() => { wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); }); }, 15000);

server.listen(PORT, () => console.log('Arena PVP online na porta ' + PORT));
