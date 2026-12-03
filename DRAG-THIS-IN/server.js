// Balakins School Server: accounts, classes, gifts, homework, saves and live brawls.
// Run: node server.js        (needs Node 18+ and `npm install` for the ws package)
'use strict';
process.env.TZ = process.env.TZ || 'Australia/Hobart'; // days, homework and terms follow Tasmanian time
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { YEARS, curriculumNow } = require('./maths.js');

const DIR = __dirname, CONFIG = path.join(DIR, 'config.json'), DATA = path.join(DIR, 'data.json');
// ---------- config (password hashes live only on the server) ----------
function hashPw(pw, salt = crypto.randomBytes(16).toString('hex')) { return { salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') }; }
function checkPw(pw, rec) { const h = crypto.scryptSync(pw, rec.salt, 32); return crypto.timingSafeEqual(h, Buffer.from(rec.hash, 'hex')); }
let config;
if (fs.existsSync(CONFIG)) config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
else {
  config = { port: Number(process.env.PORT) || 8080, schools: [
    { id: 'main', name: 'My School', ...hashPw('lps.mango.23') },
    { id: 'test', name: 'Test School', ...hashPw('testschoolecount23') }] };
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
  console.log('Created config.json with the starting teacher passwords.');
}
if (!config.admin) { config.admin = hashPw('maxrulesandis67'); try { fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2)); } catch (e) { } }
// CLI: node server.js set-password <schoolId> <newPassword>   |   node server.js add-school <id> "<name>" <password>
if (process.argv[2] === 'set-password' || process.argv[2] === 'add-school') {
  const [cmd, id] = process.argv.slice(2);
  if (cmd === 'set-password') { const s = config.schools.find(x => x.id === id); if (!s) { console.log('No school', id); process.exit(1); } Object.assign(s, hashPw(process.argv[4])); }
  else config.schools.push({ id, name: process.argv[4], ...hashPw(process.argv[5]) });
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2)); console.log('Saved.'); process.exit(0);
}
// ---------- data ----------
let data = fs.existsSync(DATA) ? JSON.parse(fs.readFileSync(DATA, 'utf8')) : { schools: {}, sessions: {} };
for (const s of config.schools) if (!data.schools[s.id]) data.schools[s.id] = { id: s.id, name: s.name, teacherName: null, tutorialDone: false, students: {}, homework: null };
for (const sc of Object.values(data.schools)) { sc.market = sc.market || []; sc.trades = sc.trades || []; }
let saveT = null;
global.__flushNow = () => { clearTimeout(saveT); const j = JSON.stringify(data); fs.writeFileSync(DATA, j); };
function persist() { clearTimeout(saveT); saveT = setTimeout(() => { const j = JSON.stringify(data), tmp = DATA + '.tmp'; fs.writeFileSync(tmp, j); fs.renameSync(tmp, DATA); if (global.__dbSave) global.__dbSave(j); }, global.__dbSave ? 1500 : 600); }
persist();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const uid = (n = 9) => crypto.randomBytes(n).toString('base64url');
// ---------- sessions & rate limits ----------
function newSession(o) { const t = uid(24); data.sessions[t] = { ...o, exp: Date.now() + 30 * 864e5 }; persist(); return t; }
function session(req) { const t = (req.headers.authorization || '').replace('Bearer ', '') || new URL(req.url, 'http://x').searchParams.get('token'); const s = t && data.sessions[t]; if (!s || s.exp < Date.now()) return null; return { ...s, token: t }; }
const tries = new Map();
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function limited(ip) { const now = Date.now(), r = (tries.get(ip) || []).filter(t => now - t < 10 * 60e3); r.push(now); tries.set(ip, r); return r.length > 25; }
// ---------- passcodes ----------
const OBJECTS = ['axolotl', 'book', 'mango', 'rocket', 'pencil', 'comet', 'banana', 'tiger', 'panda', 'cactus', 'donut', 'robot', 'planet', 'kite', 'river', 'apple', 'cookie', 'dragon', 'guitar', 'lemon', 'maple', 'ocean', 'pizza', 'quokka', 'rainbow', 'sunflower', 'tractor', 'violin', 'waffle', 'yoyo', 'zebra', 'koala', 'wombat', 'pebble', 'cloud', 'star', 'button', 'noodle', 'muffin', 'puffin'];
function allCodes() { const s = new Set(); for (const sc of Object.values(data.schools)) for (const st of Object.values(sc.students)) s.add(st.passcode); return s; }
function makeCode(name) {
  const base = (name.split(/\s+/)[0] || 'kid').toLowerCase().replace(/[^a-z]/g, '').slice(0, 12) || 'kid', used = allCodes();
  for (;;) { const c = `${base}.${OBJECTS[crypto.randomInt(OBJECTS.length)]}.${crypto.randomInt(10, 100)}`; if (!used.has(c)) return c; }
}
function findByCode(code) { code = String(code || '').trim().toLowerCase(); for (const sc of Object.values(data.schools)) for (const st of Object.values(sc.students)) if (st.passcode === code) return { sc, st }; return null; }
function findByName(sc, name) { name = String(name || '').trim().toLowerCase(); return Object.values(sc.students).find(s => s.name.toLowerCase() === name) || Object.values(sc.students).find(s => s.name.toLowerCase().split(' ')[0] === name); }
// ---------- homework ----------
function seeded(seed) { let s = seed >>> 0 || 1; return () => (s = (Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) / 4294967296; }
const liveEvent = sc => sc.event && sc.event.ends > Date.now() ? sc.event : null;
const TOPICS = {}; for (const y of YEARS) for (const t of y.topics) TOPICS[t.id] = { n: t.n, year: y.name };
function progressOf(st) {
  const s = st.save || {}, stats = s.stats || {}, days = stats.days || {}, today = dayKey(new Date());
  const ws = sockets.get(st.sid), online = !!ws && ws.readyState === 1;
  const week = []; for (let i = 6; i >= 0; i--) { const k = dayKey(new Date(Date.now() - i * 864e5)); week.push({ day: k, q: (days[k] || [0, 0])[0], right: (days[k] || [0, 0])[1] }); }
  const tot = Object.values(days).reduce((a, d) => [a[0] + d[0], a[1] + d[1]], [0, 0]);
  const topics = Object.entries(s.mastery || {}).map(([id, m]) => { const h = String(m.h || ''); const acc = h.length ? [...h].filter(c => c === '1').length / h.length : null; return { id, name: (TOPICS[id] || {}).n || id, year: (TOPICS[id] || {}).year || '', tries: h.length, acc }; }).filter(t => t.tries).sort((a, b) => (a.acc ?? 1) - (b.acc ?? 1));
  return { online, answered: stats.answered || 0, correct: stats.correct || 0, accuracy: tot[0] ? Math.round(tot[1] / tot[0] * 100) : null, today: (days[today] || [0, 0])[0], week, topics, streak: (s.streak || {}).n || 0, xp: s.xp || 0, rounds: stats.rounds || 0, hwDoneCount: Object.keys(st.hwDone || {}).length };
}
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const YEAR_IDS = YEARS.map(y => y.id);
const validYear = y => YEAR_IDS.includes(String(y)) ? String(y) : null;
function todayHomework(sc, st) {
  const hw = sc.homework; if (!hw) return null;
  if (hw.mode === 'curriculum') {
    const yid = hw.year === 'own' ? (st && st.year) || '3' : hw.year, yr = YEARS.find(y => y.id === yid) || YEARS[3];
    const cn = curriculumNow(yr.id), r = seeded(Number(today().replace(/-/g, '')) + yr.id.charCodeAt(0));
    const review = cn.review.slice(); const pickR = []; while (review.length && pickR.length < 2) pickR.push(review.splice(Math.floor(r() * review.length), 1)[0]);
    const topics = [cn.current, ...pickR], weights = [pickR.length ? 7 : 10, ...pickR.map(() => 3 / pickR.length)];
    const when = cn.holiday ? (cn.holiday === 'summer' && cn.term === 1 ? 'Holiday warm-up' : 'Holiday revision') : `Term ${cn.term} Week ${cn.week}`;
    return { key: hw.id + ':' + today() + ':' + yr.id, title: `${yr.name} · ${when}: ${cn.name}${pickR.length ? ' + a little revision' : ''}`, year: yr.id, topics, weights, questions: 10, needCorrect: 7, daily: true, unit: cn.name, term: cn.term, week: cn.week };
  }
  return { key: hw.id, title: hw.title || 'Homework from your teacher', year: hw.year, topics: hw.topics, questions: hw.questions, needCorrect: hw.needCorrect, daily: false };
}
function studentView(sc, st) {
  const hw = todayHomework(sc, st), save = st.save || {};
  return { sid: st.sid, name: st.name, passcode: st.passcode, year: st.year || null, coins: (save.coins || 0) + st.pending.reduce((a, p) => a + p.amount, 0), level: save.lvl || 1, pets: (save.pets || []).length,
    hwDone: hw ? !!st.hwDone[hw.key] : null, hwScore: hw && st.hwDone[hw.key] ? st.hwDone[hw.key] : null, lastSeen: st.lastSeen || null, ...progressOf(st) };
}
// ---------- http helpers ----------
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function body(req) { return new Promise((ok, bad) => { let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } }); }); }
const clean = s => String(s || '').replace(/[<>]/g, '').trim();
const HTML = fs.existsSync(path.join(DIR, 'public', 'index.html')) ? path.join(DIR, 'public', 'index.html') : path.join(DIR, 'index.html');
// ---------- routes ----------
const routes = {
  'GET /api/health': async () => ({ ok: true, database: global.__dbStatus || 'not using a database (DATABASE_URL not set!)', students: Object.values(data.schools).reduce((n, sc) => n + Object.keys(sc.students).length, 0), upSince: new Date(Date.now() - process.uptime() * 1000).toISOString() }),
  'GET /api/ping': async () => ({ ok: true, school: true }),
  // ---- admin: start or stop events for a school ----
  'POST /api/admin/login': async (req, b) => {
    if (limited(ipOf(req))) return [429, { error: 'Too many tries. Wait a few minutes.' }];
    let ok = false; try { ok = checkPw(String(b.password || ''), config.admin); } catch (e) { }
    if (!ok) return [401, { error: 'That admin password is not right.' }];
    return { token: newSession({ role: 'admin' }) };
  },
  'GET /api/admin/schools': async () => ({ schools: Object.values(data.schools).map(sc => ({ id: sc.id, name: sc.name, students: Object.keys(sc.students).length, event: liveEvent(sc) })) }),
  'POST /api/admin/event': async (req, b) => {
    const sc = data.schools[b.school]; if (!sc) return [404, { error: 'No school' }];
    if (b.on) sc.event = { id: uid(6), kind: 'angeldemon', name: 'Angels & Demons', start: Date.now(), ends: Date.now() + 7 * 864e5 };
    else sc.event = null;
    persist(); for (const st of Object.values(sc.students)) pushTo(st.sid, { t: 'refresh' });
    return { ok: true, event: liveEvent(sc) };
  },
  'POST /api/teacher/login': async (req, b) => {
    if (limited(ipOf(req))) return [429, { error: 'Too many tries. Wait a few minutes.' }];
    const cfg = config.schools.find(s => { try { return checkPw(String(b.password || ''), s); } catch (e) { return false; } });
    if (!cfg) return [401, { error: 'That password is not right.' }];
    const sc = data.schools[cfg.id];
    return { token: newSession({ role: 'teacher', school: cfg.id }), school: sc.name, teacherName: sc.teacherName, tutorialDone: sc.tutorialDone };
  },
  'POST /api/student/login': async (req, b) => {
    if (limited(ipOf(req))) return [429, { error: 'Too many tries. Wait a few minutes.' }];
    const f = findByCode(b.passcode); if (!f) return [401, { error: "That login didn't work. Check it with your teacher." }];
    f.st.lastSeen = Date.now(); persist();
    return { token: newSession({ role: 'student', school: f.sc.id, sid: f.st.sid }), name: f.st.name, school: f.sc.name };
  },
  // ---- teacher ----
  'POST /api/teacher/name': async (req, b, s) => { const sc = data.schools[s.school]; sc.teacherName = clean(b.name).slice(0, 30) || 'Teacher'; persist(); return { teacherName: sc.teacherName }; },
  'POST /api/teacher/tutorial': async (req, b, s) => { data.schools[s.school].tutorialDone = !!b.done; persist(); return { ok: true }; },
  'GET /api/teacher/class': async (req, b, s) => { const sc = data.schools[s.school]; return { school: sc.name, teacherName: sc.teacherName, tutorialDone: sc.tutorialDone, homework: sc.homework, today: todayHomework(sc, null), units: YEARS.map(y => { const c = curriculumNow(y.id); return { year: y.id, name: y.name, unit: c.name, term: c.term, week: c.week, holiday: c.holiday }; }), students: Object.values(sc.students).map(st => studentView(sc, st)).sort((a, b) => a.name.localeCompare(b.name)) }; },
  'POST /api/teacher/students': async (req, b, s) => {
    const sc = data.schools[s.school], names = String(b.names || '').split(/[\n,;\t]+/).map(clean).filter(n => n && n.length <= 40).slice(0, 400), added = [];
    for (const n of names) { if (findByName(sc, n) && findByName(sc, n).name.toLowerCase() === n.toLowerCase()) continue; const st = { sid: uid(6), name: n, passcode: makeCode(n), save: null, pending: [], hwDone: {}, created: Date.now() }; sc.students[st.sid] = st; added.push(st.name); }
    persist(); return { added };
  },
  'POST /api/teacher/setyear': async (req, b, s) => {
    const sc = data.schools[s.school], y = b.year === '' || b.year === null ? null : validYear(b.year);
    if (b.year && !y) return [400, { error: 'Pick a year level' }];
    const sids = (Array.isArray(b.sids) ? b.sids : []).filter(id => sc.students[id]); if (!sids.length) return [400, { error: 'Tick some students first' }];
    for (const id of sids) { sc.students[id].year = y; pushTo(id, { t: 'refresh' }); }
    persist(); return { ok: true, n: sids.length };
  },
  'POST /api/teacher/remove': async (req, b, s) => { const sc = data.schools[s.school]; delete sc.students[b.sid]; for (const [t, ss] of Object.entries(data.sessions)) if (ss.sid === b.sid) delete data.sessions[t]; persist(); return { ok: true }; },
  'POST /api/teacher/newcode': async (req, b, s) => { const st = data.schools[s.school].students[b.sid]; if (!st) return [404, { error: 'No such student' }]; st.passcode = makeCode(st.name); persist(); return { passcode: st.passcode }; },
  'POST /api/teacher/gift': async (req, b, s) => {
    const sc = data.schools[s.school], st = b.sid ? sc.students[b.sid] : findByName(sc, b.name);
    if (!st) return [404, { error: `No student called "${clean(b.name)}" in your class.` }];
    const amount = Math.max(10, Math.min(500, Math.round(Number(b.amount) || 0)));
    st.pending.push({ id: uid(6), amount, msg: `${sc.teacherName || 'Your teacher'} gifted you ${amount} coins${b.reason ? ' for ' + clean(b.reason).slice(0, 60) : ''}!`, at: Date.now() });
    persist(); pushTo(st.sid, { t: 'refresh' }); return { ok: true, name: st.name, amount };
  },
  'POST /api/teacher/homework': async (req, b, s) => {
    const sc = data.schools[s.school];
    if (b.mode === 'none') sc.homework = null;
    else if (b.mode === 'curriculum') sc.homework = { id: uid(5), mode: 'curriculum', year: b.year === 'own' ? 'own' : validYear(b.year) || '3', setAt: Date.now() };
    else {
      const yr = YEARS.find(y => y.id === String(b.year)); if (!yr) return [400, { error: 'Pick a year level' }];
      const topics = (b.topics || []).filter(t => yr.topics.some(x => x.id === t)); if (!topics.length) return [400, { error: 'Tick at least one topic' }];
      const q = Math.max(3, Math.min(30, Number(b.questions) || 10)), need = Math.max(1, Math.min(q, Number(b.needCorrect) || Math.ceil(q * .7)));
      sc.homework = { id: uid(5), mode: 'custom', year: yr.id, topics, questions: q, needCorrect: need, title: clean(b.title).slice(0, 60) || 'Homework: ' + topics.map(id => yr.topics.find(t => t.id === id).n).join(', '), setAt: Date.now() };
    }
    persist(); for (const st of Object.values(sc.students)) pushTo(st.sid, { t: 'refresh' });
    return { homework: sc.homework, today: todayHomework(sc, null) };
  },
  // ---- student ----
  'GET /api/student/state': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid]; if (!st) return [401, { error: 'gone' }];
    st.lastSeen = Date.now(); persist();
    const hw = todayHomework(sc, st);
    return { sid: st.sid, name: st.name, year: st.year || null, event: liveEvent(sc), school: sc.name, teacherName: sc.teacherName, save: st.save, pending: st.pending, homework: hw && !st.hwDone[hw.key] ? hw : null, homeworkDone: hw ? !!st.hwDone[hw.key] : false };
  },
  'PUT /api/student/save': async (req, b, s) => {
    const st = data.schools[s.school].students[s.sid]; if (!st) return [401, { error: 'gone' }];
    if (b.save && typeof b.save === 'object' && JSON.stringify(b.save).length < 1.5e6) st.save = b.save;
    if (Array.isArray(b.ack)) st.pending = st.pending.filter(p => !b.ack.includes(p.id));
    st.lastSeen = Date.now(); persist(); return { ok: true };
  },
  'POST /api/student/homework': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], hw = todayHomework(sc, st);
    if (!st || !hw || hw.key !== b.key) return [400, { error: 'No homework to hand in' }];
    const correct = Number(b.correct) || 0, total = Number(b.total) || 0, passed = correct >= hw.needCorrect;
    if (passed) { st.hwDone[hw.key] = { correct, total, at: Date.now() }; persist(); }
    return { passed, needCorrect: hw.needCorrect };
  }
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), key = `${req.method} ${url.pathname}`;
  if (url.pathname.startsWith('/api/')) {
    const fn = routes[key]; if (!fn) return send(res, 404, { error: 'Not found' });
    const s = session(req);
    if (key.includes('/teacher/') && !key.endsWith('/login') && (!s || s.role !== 'teacher')) return send(res, 401, { error: 'Please log in as a teacher' });
    if (key.includes('/student/') && !key.endsWith('/login') && (!s || s.role !== 'student')) return send(res, 401, { error: 'Please log in' });
    if (key.includes('/admin/') && !key.endsWith('/login') && (!s || s.role !== 'admin')) return send(res, 401, { error: 'Please log in as admin' });
    try { const b = req.method === 'GET' ? {} : await body(req); const out = await fn(req, b, s); return Array.isArray(out) ? send(res, out[0], out[1]) : send(res, 200, out); }
    catch (e) { console.error(e); return send(res, 500, { error: 'Server error' }); }
  }
  // help search engines find the site
  if (url.pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: https://' + req.headers.host + '/sitemap.xml\n'); }
  if (url.pathname === '/sitemap.xml') { res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://' + req.headers.host + '/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url></urlset>'); }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const html = fs.readFileSync(HTML, 'utf8').replace('<head>', '<head><script>window.SCHOOL_MODE=1;document.documentElement.classList.add("sm")</script>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(html);
  }
  res.writeHead(404); res.end('Not found');
});
// =====================================================================
// Live brawl: lobby every 30 s, 3+ classmates, 10 coin entry
// =====================================================================
const wss = new WebSocketServer({ server, path: '/ws' });
const sockets = new Map();               // sid -> ws
const lobbies = new Map();               // schoolId -> Map(sid -> {sid, name, sp})
const matches = new Map();               // matchId -> match
const playerMatch = new Map();           // sid -> matchId (survives reconnects)
function pushTo(sid, msg) { const ws = sockets.get(sid); if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
const FEE = 10, ROUND = 30000, MIN_PLAYERS = 3, MAX_PLAYERS = 12;
const W = 1800, H = 1100, PR = 34;
function arena() {
  const walls = [[420, 260, 60, 240], [1320, 600, 60, 240], [780, 160, 240, 60], [780, 880, 240, 60], [260, 760, 200, 60], [1340, 280, 200, 60]];
  const bushes = [[150, 120, 220, 150], [1430, 830, 220, 150], [840, 470, 120, 160], [560, 620, 200, 120], [1040, 330, 200, 120], [120, 880, 180, 120], [1500, 110, 180, 120]];
  return { W, H, walls, bushes };
}
const ARENA = arena();
const inRect = (x, y, r, pad = 0) => x > r[0] - pad && x < r[0] + r[2] + pad && y > r[1] - pad && y < r[1] + r[3] + pad;
const bushAt = (x, y) => ARENA.bushes.findIndex(b => inRect(x, y, b));
function lobbyBroadcast(schoolId) {
  const lob = lobbies.get(schoolId) || new Map(), names = [...lob.values()].map(p => p.name), players = [...lob.values()].map(p => ({ sid: p.sid, name: p.name })), nextAt = Math.ceil(Date.now() / ROUND) * ROUND;
  for (const p of lob.values()) pushTo(p.sid, { t: 'lobby', waiting: lob.size, names, players, need: MIN_PLAYERS, nextAt, fee: FEE });
}
function coinsOf(sc, st) { return ((st.save && st.save.coins) || 0) + st.pending.reduce((a, p) => a + p.amount, 0); }
function credit(sc, st, amount, msg) { st.pending.push({ id: uid(6), amount, msg, at: Date.now() }); persist(); pushTo(st.sid, { t: 'refresh' }); }
let lastMark = Math.floor(Date.now() / ROUND);
setInterval(() => { // brawls start on every 30 s mark when 3+ classmates are waiting
  const mark = Math.floor(Date.now() / ROUND), onMark = mark !== lastMark; lastMark = mark;
  for (const [schoolId, lob] of lobbies) {
    const sc = data.schools[schoolId];
    for (const p of [...lob.values()]) { const st = sc.students[p.sid]; if (!st || Date.now() - (p.seen || 0) > 7000) lob.delete(p.sid); }
    if (onMark && lob.size >= MIN_PLAYERS) for (const p of [...lob.values()]) { const st = sc.students[p.sid]; if (coinsOf(sc, st) < FEE) { lob.delete(p.sid); pushTo(p.sid, { t: 'kicked', why: 'You need 10 coins to join a brawl.' }); } }
    if (onMark && lob.size >= MIN_PLAYERS) { const players = [...lob.values()].slice(0, MAX_PLAYERS); players.forEach(p => lob.delete(p.sid)); try { startMatch(schoolId, players); } catch (e) { console.error('startMatch failed', e); players.forEach(p => { lob.set(p.sid, p); }); } }
    lobbyBroadcast(schoolId);
  }
}, 1000);
function startMatch(schoolId, players) {
  const sc = data.schools[schoolId], id = uid(6), n = players.length, ps = new Map();
  players.forEach((p, i) => {
    const a = i / n * Math.PI * 2, st = sc.students[p.sid];
    credit(sc, st, -FEE, 'Brawl entry: 10 coins');
    ps.set(p.sid, { sid: p.sid, name: p.name, sp: p.sp, x: W / 2 + Math.cos(a) * 640, y: H / 2 + Math.sin(a) * 400, mx: 0, my: 0, hp: 100, alive: true, cd: 0, charged: false, quiz: null, kills: 0, face: 1, hitT: 0 });
  });
  const m = { id, schoolId, ps, bullets: [], t0: Date.now(), tick: 0, zone: { x: W / 2, y: H / 2, r: 1150 }, over: false, pot: FEE * n, ev: [] };
  matches.set(id, m);
  for (const p of ps.values()) { playerMatch.set(p.sid, id); const ws = sockets.get(p.sid); if (ws) ws.matchId = id; pushTo(p.sid, { t: 'start', you: p.sid, arena: ARENA, players: [...ps.values()].map(q => ({ id: q.sid, name: q.name, sp: q.sp })), pot: m.pot }); }
}
function genQuiz(sc, st) {
  const yr = YEARS.find(y => y.id === String(st.year || (st.save && st.save.year) || '3')) || YEARS[3], qs = [];
  for (let i = 0; i < 5; i++) { const t = yr.topics[Math.floor(Math.random() * yr.topics.length)], q = t.g(); qs.push({ q: q.q, ch: q.ch.map(String), a: String(q.a), vis: q.vis || '' }); }
  return qs;
}
function endMatch(m, reason) {
  if (m.over) return; m.over = true;
  const sc = data.schools[m.schoolId], alive = [...m.ps.values()].filter(p => p.alive).sort((a, b) => b.hp - a.hp);
  const winner = alive[0] || null;
  if (winner) credit(sc, sc.students[winner.sid] || { pending: [] }, m.pot, `You won the brawl! +${m.pot} coins`);
  for (const p of m.ps.values()) { if (p.kills && sc.students[p.sid]) credit(sc, sc.students[p.sid], p.kills * 5, `${p.kills} knockout${p.kills > 1 ? 's' : ''} in the brawl: +${p.kills * 5} coins`); pushTo(p.sid, { t: 'end', winner: winner && { id: winner.sid, name: winner.name, sp: winner.sp }, pot: m.pot, kills: p.kills, reason }); playerMatch.delete(p.sid); const ws = sockets.get(p.sid); if (ws) ws.matchId = null; }
  setTimeout(() => matches.delete(m.id), 5000);
}
const DT = 1 / 30;
setInterval(() => {
  for (const m of matches.values()) {
    if (m.over) continue; m.tick++;
    const el = (Date.now() - m.t0) / 1000;
    // shrinking zone from 25 s to 110 s
    const k = Math.min(1, Math.max(0, (el - 25) / 85)); m.zone.r = 1150 - k * 1000;
    for (const p of m.ps.values()) {
      if (!p.alive) continue;
      const len = Math.hypot(p.mx, p.my) || 1, sp = p.quiz ? 0 : 260 * Math.min(1, Math.hypot(p.mx, p.my));
      let nx = p.x + p.mx / len * sp * DT, ny = p.y + p.my / len * sp * DT;
      nx = Math.max(PR, Math.min(W - PR, nx)); ny = Math.max(PR, Math.min(H - PR, ny));
      for (const w of ARENA.walls) { if (inRect(nx, p.y, w, PR)) nx = p.x; if (inRect(p.x, ny, w, PR)) ny = p.y; }
      if (Math.abs(nx - p.x) > .5) p.face = nx > p.x ? 1 : -1;
      p.x = nx; p.y = ny; p.cd = Math.max(0, p.cd - DT);
      if (Math.hypot(p.x - m.zone.x, p.y - m.zone.y) > m.zone.r) { p.hp -= 9 * DT; p.hitT = m.tick; }
      if (p.hp <= 0 && p.alive) { p.alive = false; m.ev.push({ k: 'out', who: p.name, by: 'the storm' }); }
    }
    // bullets & homing blasts
    for (const b of m.bullets) {
      if (b.kind === 'blast') {
        const tgt = m.ps.get(b.target);
        if (tgt && tgt.alive) { const want = Math.atan2(tgt.y - b.y, tgt.x - b.x); let d = want - b.ang; d = Math.atan2(Math.sin(d), Math.cos(d)); b.ang += Math.max(-5 * DT, Math.min(5 * DT, d)); }
        b.vx = Math.cos(b.ang) * 640; b.vy = Math.sin(b.ang) * 640;
      }
      b.x += b.vx * DT; b.y += b.vy * DT; b.life -= DT;
      if (b.kind === 'shot' && ARENA.walls.some(w => inRect(b.x, b.y, w))) b.life = 0;
      for (const p of m.ps.values()) {
        if (!p.alive || p.sid === b.owner || b.life <= 0) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < PR + (b.kind === 'blast' ? 14 : 8)) {
          p.hp -= b.dmg; p.hitT = m.tick; b.life = 0;
          if (p.hp <= 0) { p.alive = false; const o = m.ps.get(b.owner); if (o) o.kills++; m.ev.push({ k: 'out', who: p.name, by: o ? o.name : '?' }); }
        }
      }
    }
    m.bullets = m.bullets.filter(b => b.life > 0);
    const alive = [...m.ps.values()].filter(p => p.alive);
    if (alive.length <= 1 || el > 150) { endMatch(m, alive.length <= 1 ? 'last one standing' : 'time'); continue; }
    if (m.tick % 2 === 0) { // ~15 snapshots a second, hiding players who are in bushes
      for (const viewer of m.ps.values()) {
        const vb = bushAt(viewer.x, viewer.y);
        const pl = [...m.ps.values()].map(p => {
          const bi = bushAt(p.x, p.y), hidden = p.alive && bi >= 0 && p.sid !== viewer.sid && viewer.alive && !(vb === bi) && Math.hypot(p.x - viewer.x, p.y - viewer.y) > 170 && m.tick - p.hitT > 20;
          return hidden ? [p.sid, null] : [p.sid, Math.round(p.x), Math.round(p.y), Math.round(p.hp), p.alive ? 1 : 0, bi >= 0 ? 1 : 0, p.face, p.charged ? 1 : 0, m.tick - p.hitT < 6 ? 1 : 0];
        });
        pushTo(viewer.sid, { t: 's', el: Math.round(el), zone: { x: m.zone.x, y: m.zone.y, r: Math.round(m.zone.r) }, p: pl, b: m.bullets.map(b => [Math.round(b.x), Math.round(b.y), b.kind === 'blast' ? 1 : 0, Math.round(b.ang * 100) / 100]), ev: m.ev, alive: alive.length });
      }
      m.ev = [];
    }
  }
}, 1000 / 30);
wss.on('connection', (ws, req) => {
  const s = session(req); if (!s || s.role !== 'student') { ws.close(); return; }
  const sc = data.schools[s.school], st = sc.students[s.sid]; if (!st) { ws.close(); return; }
  const old = sockets.get(s.sid); if (old && old !== ws) try { old.replaced = true; old.close(4000, 'opened somewhere else'); } catch (e) { }
  sockets.set(s.sid, ws); ws.sid = s.sid;
  { const mid = playerMatch.get(s.sid), mm = mid && matches.get(mid); if (mm && !mm.over) ws.matchId = mid; }   // reconnect: back into your brawl
  for (const d of duels.values()) if (!d.over && d.ids.includes(s.sid)) ws.duelId = d.id;                       // ...or your duel
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!sc.students[s.sid]) return;
    if (duelMsg(ws, s, sc, st, msg)) return;
    const lob = lobbies.get(s.school) || lobbies.set(s.school, new Map()).get(s.school);
    if (msg.t === 'join') {
      if (ws.matchId || ws.duelId) return;
      if (coinsOf(sc, st) < FEE) return ws.send(JSON.stringify({ t: 'kicked', why: 'You need 10 coins to join a brawl.' }));
      const had = lob.has(s.sid); lob.set(s.sid, { sid: s.sid, name: st.name, sp: Number(msg.sp) || 0, seen: Date.now() }); if (!had) lobbyBroadcast(s.school); else ws.send(JSON.stringify({ t: 'lobbyOk' }));
    } else if (msg.t === 'leave') { lob.delete(s.sid); lobbyBroadcast(s.school); ws.send(JSON.stringify({ t: 'left' })); }
    const m = ws.matchId && matches.get(ws.matchId), p = m && m.ps.get(s.sid);
    if (msg.t === 'quizAns' && (!p || !p.alive || m.over || !p.quiz)) return ws.send(JSON.stringify({ t: 'charged', ok: false, score: 0, answers: [], gone: true }));
    if (!p || !p.alive || m.over) return;
    if (msg.t === 'in') { p.mx = Math.max(-1, Math.min(1, Number(msg.mx) || 0)); p.my = Math.max(-1, Math.min(1, Number(msg.my) || 0)); }
    else if (msg.t === 'shoot' && p.cd <= 0 && !p.quiz) {
      const l = Math.hypot(msg.ax, msg.ay) || 1, dx = msg.ax / l, dy = msg.ay / l; p.cd = .42; if (Math.abs(dx) > .1) p.face = dx > 0 ? 1 : -1;
      m.bullets.push({ kind: 'shot', owner: p.sid, x: p.x + dx * 40, y: p.y + dy * 40, vx: dx * 900, vy: dy * 900, life: .58, dmg: 14 });
    } else if (msg.t === 'charge' && !p.charged && !p.quiz) { p.quiz = genQuiz(sc, st); ws.send(JSON.stringify({ t: 'quiz', qs: p.quiz.map(q => ({ q: q.q, ch: q.ch, vis: q.vis })) })); }
    else if (msg.t === 'quizAns' && p.quiz) {
      const ans = Array.isArray(msg.ans) ? msg.ans : [], score = p.quiz.filter((q, i) => String(ans[i]) === q.a).length;
      const answers = p.quiz.map(q => q.a); p.quiz = null; p.charged = score >= 4;
      ws.send(JSON.stringify({ t: 'charged', ok: p.charged, score, answers }));
    } else if (msg.t === 'blast' && p.charged) {
      let best = null, bd = 1e9; for (const q of m.ps.values()) { if (q === p || !q.alive) continue; const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = q; } }
      if (!best) return; p.charged = false;
      m.bullets.push({ kind: 'blast', owner: p.sid, target: best.sid, x: p.x, y: p.y - 20, ang: Math.atan2(best.y - p.y, best.x - p.x), vx: 0, vy: 0, life: 3.2, dmg: 45 });
    }
  });
  ws.on('close', () => { if (sockets.get(s.sid) !== ws) return; /* a newer connection for this player took over: keep them in the lobby/match */ sockets.delete(s.sid); duelDisconnect(s.sid);  const m = ws.matchId && matches.get(ws.matchId); if (m) { const p = m.ps.get(s.sid); if (p && p.alive) { p.alive = false; p.hp = 0; m.ev.push({ k: 'out', who: p.name, by: 'leaving' }); } } });
});
// =====================================================================
// Pet market, trades and 1v1 maths duels
// =====================================================================
const MAX_LISTINGS = 6, PRICE_MIN = 10, PRICE_MAX = 5000;
const cleanPet = p => ({ uid: String(p.uid || uid(6)).slice(0, 30), sp: Math.max(0, Math.min(199, Math.round(Number(p.sp) || 0))), name: clean(p.name).slice(0, 16) || 'Balakin', immortal: !!p.immortal });
function savePet(st, petUid) { return st.save && Array.isArray(st.save.pets) ? st.save.pets.find(p => p.uid === petUid) : null; }
function takePet(st, petUid) { const p = savePet(st, petUid); if (p) st.save.pets = st.save.pets.filter(x => x.uid !== petUid); return p; }
function givePet(sc, st, pet, msg) { st.pending.push({ id: uid(6), amount: 0, pet: cleanPet(pet), msg, at: Date.now() }); persist(); pushTo(st.sid, { t: 'refresh' }); }
function socialPing(sc) { for (const st of Object.values(sc.students)) pushTo(st.sid, { t: 'social' }); }
Object.assign(routes, {
  'GET /api/student/social': async (req, b, s) => {
    const sc = data.schools[s.school], me = sc.students[s.sid]; if (!me) return [401, { error: 'gone' }];
    const name = id => (sc.students[id] || {}).name || 'Someone';
    return {
      me: s.sid, coins: coinsOf(sc, me),
      market: sc.market.map(l => ({ id: l.id, seller: l.seller, sellerName: name(l.seller), pet: l.pet, price: l.price, mine: l.seller === s.sid })),
      tradesIn: sc.trades.filter(t => t.to === s.sid).map(t => ({ id: t.id, fromName: name(t.from), give: t.give, coins: t.coins, want: t.want })),
      tradesOut: sc.trades.filter(t => t.from === s.sid).map(t => ({ id: t.id, toName: name(t.to), give: t.give, coins: t.coins, want: t.want })),
      classmates: Object.values(sc.students).filter(st => st.sid !== s.sid).sort((a, c) => a.name.localeCompare(c.name)).map(st => ({ sid: st.sid, name: st.name, online: !!sockets.get(st.sid), pets: ((st.save && st.save.pets) || []).map(p => ({ uid: p.uid, sp: p.sp, name: p.name })) }))
    };
  },
  'POST /api/student/sell': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], price = Math.round(Number(b.price) || 0);
    if (price < PRICE_MIN || price > PRICE_MAX) return [400, { error: `Price must be ${PRICE_MIN} to ${PRICE_MAX} coins` }];
    if (sc.market.filter(l => l.seller === s.sid).length >= MAX_LISTINGS) return [400, { error: `You can only sell ${MAX_LISTINGS} pets at a time` }];
    const p = takePet(st, String(b.uid)); if (!p) return [400, { error: "That pet isn't in your pen" }];
    sc.market.push({ id: uid(6), seller: s.sid, pet: cleanPet(p), price, at: Date.now() }); persist(); socialPing(sc);
    return { ok: true, removeUid: p.uid };
  },
  'POST /api/student/unsell': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], l = sc.market.find(x => x.id === b.id && x.seller === s.sid);
    if (!l) return [404, { error: 'That listing is gone' }];
    sc.market = sc.market.filter(x => x !== l); givePet(sc, st, l.pet, `${l.pet.name} came back from the market.`); socialPing(sc); return { ok: true };
  },
  'POST /api/student/buy': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], l = sc.market.find(x => x.id === b.id);
    if (!l) return [404, { error: 'Someone else bought it first!' }];
    if (l.seller === s.sid) return [400, { error: "That's your own pet" }];
    if (coinsOf(sc, st) < l.price) return [400, { error: `You need ${l.price} coins` }];
    const seller = sc.students[l.seller]; sc.market = sc.market.filter(x => x !== l);
    st.pending.push({ id: uid(6), amount: -l.price, pet: l.pet, msg: `You bought ${l.pet.name} for ${l.price} coins!`, at: Date.now() });
    if (seller) credit(sc, seller, l.price, `${st.name} bought your ${l.pet.name}! +${l.price} coins`);
    persist(); pushTo(s.sid, { t: 'refresh' }); socialPing(sc); return { ok: true };
  },
  'POST /api/student/trade': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], to = sc.students[b.to], coins = Math.max(0, Math.min(PRICE_MAX, Math.round(Number(b.coins) || 0)));
    if (!to || to.sid === s.sid) return [400, { error: 'Pick a classmate' }];
    if (sc.trades.filter(t => t.from === s.sid).length >= 5) return [400, { error: 'You already have 5 trade offers waiting' }];
    const want = savePet(to, String(b.want)); if (!want) return [400, { error: `${to.name} doesn't have that pet any more` }];
    if (!b.give && !coins) return [400, { error: 'Offer a pet or some coins' }];
    if (coins && coinsOf(sc, st) < coins) return [400, { error: `You don't have ${coins} coins` }];
    let give = null; if (b.give) { const p = takePet(st, String(b.give)); if (!p) return [400, { error: "That pet isn't in your pen" }]; give = cleanPet(p); }
    if (coins) st.pending.push({ id: uid(6), amount: -coins, msg: `${coins} coins are held for your trade offer to ${to.name}.`, at: Date.now() });
    sc.trades.push({ id: uid(6), from: s.sid, to: to.sid, give, coins, want: cleanPet(want), at: Date.now() });
    persist(); pushTo(to.sid, { t: 'trade', from: st.name }); socialPing(sc); pushTo(s.sid, { t: 'refresh' });
    return { ok: true, removeUid: give && give.uid };
  },
  'POST /api/student/tradeReply': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], t = sc.trades.find(x => x.id === b.id && x.to === s.sid);
    if (!t) return [404, { error: 'That offer is gone' }];
    const from = sc.students[t.from]; sc.trades = sc.trades.filter(x => x !== t);
    if (!b.accept || !from) {
      if (from) { if (t.give) givePet(sc, from, t.give, `${st.name} said no thanks, so ${t.give.name} came back.`); if (t.coins) credit(sc, from, t.coins, `${st.name} said no thanks: your ${t.coins} coins came back.`); }
      persist(); socialPing(sc); return { ok: true, accepted: false };
    }
    const mine = takePet(st, t.want.uid); if (!mine) { if (t.give) givePet(sc, from, t.give, 'The trade fell through, so your pet came back.'); if (t.coins) credit(sc, from, t.coins, 'The trade fell through: your coins came back.'); persist(); socialPing(sc); return [400, { error: `You don't have ${t.want.name} any more` }]; }
    givePet(sc, from, mine, `Trade done! ${st.name} gave you ${mine.name}!`);
    if (t.give) givePet(sc, st, t.give, `Trade done! You got ${t.give.name} from ${from.name}!`);
    if (t.coins) credit(sc, st, t.coins, `Trade done! +${t.coins} coins from ${from.name}`);
    persist(); socialPing(sc); return { ok: true, accepted: true, removeUid: mine.uid };
  },
  'POST /api/student/tradeCancel': async (req, b, s) => {
    const sc = data.schools[s.school], st = sc.students[s.sid], t = sc.trades.find(x => x.id === b.id && x.from === s.sid);
    if (!t) return [404, { error: 'That offer is gone' }];
    sc.trades = sc.trades.filter(x => x !== t);
    if (t.give) givePet(sc, st, t.give, `You cancelled the trade, so ${t.give.name} came back.`); if (t.coins) credit(sc, st, t.coins, `Trade cancelled: your ${t.coins} coins came back.`);
    persist(); socialPing(sc); return { ok: true };
  }
});
// ---------- duels: answer right and fast to make your Balakin hit theirs ----------
const invites = new Map(), duels = new Map(), WAGERS = [10, 20, 50, 100, 200];
const DQ_MS = 10000, DUEL_MAX_Q = 16;
const busy = sid => { const ws = sockets.get(sid); return !!(ws && (ws.matchId || ws.duelId)); };
function onlineList(sc, me) { return Object.values(sc.students).filter(st => st.sid !== me && sockets.get(st.sid)).map(st => ({ sid: st.sid, name: st.name, sp: (sockets.get(st.sid) || {}).sp || 0, busy: busy(st.sid) })); }
function duelQuestion(st) {
  const yr = YEARS.find(y => y.id === String(st.year || (st.save && st.save.year) || '3')) || YEARS[3], t = yr.topics[Math.floor(Math.random() * yr.topics.length)], q = t.g();
  return { q: q.q, ch: q.ch.map(String), a: String(q.a), vis: q.vis || '', topic: t.n };
}
function duelSend(d, msg) { for (const id of d.ids) pushTo(id, msg); }
function duelNext(d) {
  if (d.over) return; d.n++;
  if (d.n > DUEL_MAX_Q) return duelEnd(d, 'time');
  const sc = data.schools[d.school]; d.t0 = Date.now(); d.ans = {};
  for (const id of d.ids) { const q = duelQuestion(sc.students[id] || {}); d.q[id] = q; pushTo(id, { t: 'dq', n: d.n, q: q.q, ch: q.ch, vis: q.vis, topic: q.topic, ms: DQ_MS }); }
  clearTimeout(d.timer); d.timer = setTimeout(() => duelRoundEnd(d), DQ_MS + 300);
}
function duelRoundEnd(d) {
  if (d.over) return; clearTimeout(d.timer);
  duelSend(d, { t: 'dround', n: d.n, answers: Object.fromEntries(d.ids.map(id => [id, d.q[id] && d.q[id].a])) });
  d.timer = setTimeout(() => duelNext(d), 1500);
}
function duelEnd(d, why, loserLeft) {
  if (d.over) return; d.over = true; clearTimeout(d.timer);
  const sc = data.schools[d.school], [a, b] = d.ids;
  let winner = loserLeft ? d.ids.find(x => x !== loserLeft) : d.hp[a] === d.hp[b] ? null : (d.hp[a] > d.hp[b] ? a : b);
  if (winner) { const w = sc.students[winner]; if (w) credit(sc, w, d.wager * 2, `You won the duel against ${d.names[d.ids.find(x => x !== winner)]}! +${d.wager * 2} coins`); }
  else for (const id of d.ids) if (sc.students[id]) credit(sc, sc.students[id], d.wager, 'The duel was a draw, so you got your coins back.');
  duelSend(d, { t: 'dend', winner, names: d.names, hp: d.hp, wager: d.wager, why });
  for (const id of d.ids) { const ws = sockets.get(id); if (ws) ws.duelId = null; }
  setTimeout(() => duels.delete(d.id), 5000);
}
function duelMsg(ws, s, sc, st, msg) {
  if (msg.t === 'hello') { ws.sp = Math.max(0, Math.min(199, Number(msg.sp) || 0)); st.lastSeen = Date.now(); return true; }
  if (msg.t === 'who') { ws.send(JSON.stringify({ t: 'who', list: onlineList(sc, s.sid), wagers: WAGERS })); return true; }
  if (msg.t === 'challenge') {
    const to = sc.students[msg.to], wager = WAGERS.includes(Number(msg.wager)) ? Number(msg.wager) : 100;
    const no = why => ws.send(JSON.stringify({ t: 'chFail', why }));
    if (!to || to.sid === s.sid) return no('Pick a classmate'), true;
    if (!sockets.get(to.sid)) return no(`${to.name} isn't playing right now`), true;
    if (busy(to.sid) || busy(s.sid)) return no(`${to.name} is busy in a game`), true;
    if (coinsOf(sc, st) < wager) return no(`You need ${wager} coins for that duel`), true;
    if (coinsOf(sc, to) < wager) return no(`${to.name} doesn't have ${wager} coins`), true;
    const inv = { id: uid(6), school: s.school, from: s.sid, to: to.sid, wager, exp: Date.now() + 30000 };
    invites.set(inv.id, inv);
    pushTo(to.sid, { t: 'challenged', id: inv.id, from: st.name, sp: ws.sp || 0, wager, exp: inv.exp });
    ws.send(JSON.stringify({ t: 'chSent', id: inv.id, to: to.name, wager }));
    setTimeout(() => { if (invites.get(inv.id) === inv) { invites.delete(inv.id); pushTo(inv.from, { t: 'chDeclined', name: to.name, why: 'timeout' }); pushTo(inv.to, { t: 'chGone', id: inv.id }); } }, 30500);
    return true;
  }
  if (msg.t === 'chCancel') { for (const inv of invites.values()) if (inv.from === s.sid) { invites.delete(inv.id); pushTo(inv.to, { t: 'chGone', id: inv.id }); } return true; }
  if (msg.t === 'chReply') {
    const inv = invites.get(msg.id); if (!inv || inv.to !== s.sid) { ws.send(JSON.stringify({ t: 'chFail', why: 'That challenge has gone' })); return true; }
    invites.delete(inv.id);
    const from = sc.students[inv.from];
    if (!msg.accept) { pushTo(inv.from, { t: 'chDeclined', name: st.name }); return true; }
    if (!from || !sockets.get(from.sid) || busy(from.sid) || busy(s.sid)) { ws.send(JSON.stringify({ t: 'chFail', why: 'They are not free any more' })); return true; }
    if (coinsOf(sc, st) < inv.wager || coinsOf(sc, from) < inv.wager) { const w = `Not enough coins for a ${inv.wager} coin duel`; ws.send(JSON.stringify({ t: 'chFail', why: w })); pushTo(from.sid, { t: 'chFail', why: w }); return true; }
    credit(sc, from, -inv.wager, `Duel with ${st.name}: ${inv.wager} coins in the pot`); credit(sc, st, -inv.wager, `Duel with ${from.name}: ${inv.wager} coins in the pot`);
    const d = { id: uid(6), school: s.school, ids: [from.sid, st.sid], names: { [from.sid]: from.name, [st.sid]: st.name }, sps: { [from.sid]: (sockets.get(from.sid) || {}).sp || 0, [st.sid]: ws.sp || 0 }, hp: { [from.sid]: 100, [st.sid]: 100 }, wager: inv.wager, n: 0, q: {}, ans: {}, over: false };
    duels.set(d.id, d); for (const id of d.ids) { const w = sockets.get(id); if (w) w.duelId = d.id; }
    duelSend(d, { t: 'dstart', id: d.id, ids: d.ids, names: d.names, sps: d.sps, hp: d.hp, wager: d.wager });
    d.timer = setTimeout(() => duelNext(d), 3200); // 3-2-1 countdown on the clients
    return true;
  }
  if (msg.t === 'dans') {
    const d = ws.duelId && duels.get(ws.duelId); if (!d || d.over || Number(msg.n) !== d.n || d.ans[s.sid]) return true;
    const q = d.q[s.sid], ms = Date.now() - d.t0, ok = q && String(msg.a) === q.a, foe = d.ids.find(x => x !== s.sid);
    d.ans[s.sid] = { ok, ms };
    if (ok) {
      const speed = Math.max(0, 1 - ms / DQ_MS), dmg = Math.round(8 + 17 * speed); // fast = up to 25, slow = 8
      d.hp[foe] = Math.max(0, d.hp[foe] - dmg);
      duelSend(d, { t: 'dhit', by: s.sid, dmg, ms, hp: d.hp, crit: speed > .7 });
    } else {
      d.hp[s.sid] = Math.max(0, d.hp[s.sid] - 5);
      duelSend(d, { t: 'dmiss', by: s.sid, hp: d.hp, answer: q && q.a });
    }
    if (d.hp[foe] <= 0 || d.hp[s.sid] <= 0) { clearTimeout(d.timer); setTimeout(() => duelEnd(d, 'ko'), 1100); return true; }
    if (d.ids.every(id => d.ans[id])) duelRoundEnd(d);
    return true;
  }
  if (msg.t === 'dquit') { const d = ws.duelId && duels.get(ws.duelId); if (d && !d.over) duelEnd(d, 'left', s.sid); return true; }
  return false;
}
function duelDisconnect(sid) {
  for (const inv of [...invites.values()]) if (inv.from === sid || inv.to === sid) { invites.delete(inv.id); pushTo(inv.from === sid ? inv.to : inv.from, inv.from === sid ? { t: 'chGone', id: inv.id } : { t: 'chDeclined', name: 'They', why: 'left' }); }
  for (const d of duels.values()) if (!d.over && d.ids.includes(sid)) duelEnd(d, 'left', sid);
}
const PORT = Number(process.env.PORT) || config.port;
server.listen(PORT, () => console.log(`Balakins school server on http://localhost:${PORT}`));
module.exports = { server };
