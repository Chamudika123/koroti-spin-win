// Ko roti – Drone Show Spin & Win
// Express + built-in SQLite (Node 22.13+). Run: npm start
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const QRCode = require('qrcode');
const sms = require('./sms');

const PORT = process.env.PORT || 3000;
// Trim spaces/newlines and stray wrapping quotes that often sneak in when pasting into a hosting dashboard
const cleanSecret = (v) => String(v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
const ADMIN_PASSWORD = cleanSecret(process.env.ADMIN_PASSWORD) || 'koroti-admin';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'koroti.db');

if (!cleanSecret(process.env.ADMIN_PASSWORD)) {
  console.warn('WARNING: ADMIN_PASSWORD not set. Using default "koroti-admin". Set it before going live!');
} else {
  console.log(`ADMIN_PASSWORD is set (${ADMIN_PASSWORD.length} characters).`);
}

// ---------- Database ----------
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS prizes (
    id INTEGER PRIMARY KEY,
    slot INTEGER NOT NULL UNIQUE,          -- 0..5 position on wheel
    label TEXT NOT NULL,
    description TEXT DEFAULT '',
    probability REAL NOT NULL DEFAULT 0,   -- winning % (all active should sum to 100)
    stock INTEGER,                         -- NULL = unlimited
    valid_days INTEGER NOT NULL DEFAULT 30,
    color TEXT NOT NULL DEFAULT '#f59e0b',
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    survey_answers TEXT,                   -- JSON {q1:5,...}
    survey_comment TEXT,
    prize_id INTEGER,
    spun_at TEXT,
    customer_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY,
    name TEXT,
    phone TEXT NOT NULL UNIQUE,
    birthday TEXT NOT NULL,                -- YYYY-MM-DD
    marketing_consent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sms_log (
    id INTEGER PRIMARY KEY,
    phone TEXT NOT NULL,
    message TEXT NOT NULL,
    kind TEXT NOT NULL,                    -- voucher | test
    ok INTEGER NOT NULL,
    provider TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS vouchers (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL,
    prize_id INTEGER NOT NULL,
    prize_label TEXT NOT NULL,
    issued_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    redeemed_at TEXT
  );
`);

// Ko roti brand palette for the wheel (gold, black, cream, latte)
const BRAND_COLORS = ['#c9a73a', '#1b170f', '#f2e8cf', '#9a7b0a', '#b99c74', '#2e2718'];
const OLD_DEFAULT_COLORS = ['#f97316', '#0ea5e9', '#a855f7', '#22c55e', '#ef4444', '#eab308'];
// Seed default prizes and questions on first run
if (db.prepare('SELECT COUNT(*) c FROM prizes').get().c === 0) {
  const seed = [
    ['15% OFF', 'Get 15% off your next Ko roti order', 30, null, BRAND_COLORS[0]],
    ['FREE Drink', 'A free soft drink with any kottu', 25, null, BRAND_COLORS[1]],
    ['20% OFF', 'Get 20% off your next Ko roti order', 20, null, BRAND_COLORS[2]],
    ['Free Egg Topping', 'Add an extra egg on us', 15, null, BRAND_COLORS[3]],
    ['35% OFF', 'Get 35% off your next Ko roti order', 8, 100, BRAND_COLORS[4]],
    ['FREE Kottu', 'One regular kottu on the house', 2, 20, BRAND_COLORS[5]],
  ];
  const ins = db.prepare('INSERT INTO prizes (slot,label,description,probability,stock,color) VALUES (?,?,?,?,?,?)');
  seed.forEach((p, i) => ins.run(i, ...p));
}
const DEFAULT_QUESTIONS = [
  'I enjoy the taste of Ko roti kottu.',
  'Ko roti offers good value for money.',
  'The service at Ko roti is fast and friendly.',
  'I would recommend Ko roti to my friends and family.',
  'I am excited about the Ko roti Drone Show.',
];
const getSetting = (k, d) => {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k);
  return r ? JSON.parse(r.value) : d;
};
const setSetting = (k, v) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v));
if (getSetting('questions') === undefined) setSetting('questions', DEFAULT_QUESTIONS);
if (getSetting('campaign_open') === undefined) setSetting('campaign_open', true);
const DEFAULT_SMS_TEMPLATE =
  'Congrats {name}! You won {gift} at the Ko roti Drone Show. Voucher: {code} (valid until {expires}). Show it at any Ko roti outlet: {link}';
if (getSetting('sms_template') === undefined) setSetting('sms_template', DEFAULT_SMS_TEMPLATE);
if (getSetting('sms_on_claim') === undefined) setSetting('sms_on_claim', true);

const DEFAULT_PARTNER = {
  name: 'Great Wall Restaurant',
  phone: '+94 112 767 767',
  email: 'contact@greatwall.lk',
  web: 'www.greatwall.lk',
  // One branch per line: Name | Address | Phone
  branches: [
    'Colombo 7 | 117/1 Dharmapala Mawatha, Colombo 7 | 0112 441 162',
    'Kalubowila | Dehiwala-Mount Lavinia | 0112 764 081',
    'Pelawatte | Battaramulla | 0112 785 510',
  ].join('\n'),
  ubereats: 'Ordering on Uber Eats? Order from Great Wall Restaurant and enter the promo code at checkout.',
};
// v2: Colombo 7 main branch + other branches + Uber Eats (replaces the first, wrong address)
if (!getSetting('partner_v2', false)) {
  setSetting('partner', DEFAULT_PARTNER);
  setSetting('partner_v2', true);
}
try { db.exec('ALTER TABLE vouchers ADD COLUMN redeemed_via TEXT'); } catch (e) { /* already there */ }
try { db.exec('ALTER TABLE prizes ADD COLUMN ubereats_code TEXT'); } catch (e) { /* already there */ }
// v3: Uber Eats redemption is by promo code (set per gift in Admin → Gifts)
if (!getSetting('partner_v3', false)) {
  const p = getSetting('partner', DEFAULT_PARTNER);
  p.ubereats = DEFAULT_PARTNER.ubereats;
  setSetting('partner', p);
  setSetting('partner_v3', true);
}

// Wipe all customer/test data (keeps gifts, questions and settings). Backs up the DB file first.
function resetCustomerData(reason) {
  try {
    const backup = DB_FILE.replace(/\.db$/, '') + `-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    console.log(`Backup saved to ${backup}`);
  } catch (e) { console.warn('Backup before reset failed:', e.message); }
  db.exec('BEGIN');
  // Put claimed stock back so limited gifts start full again
  db.exec(`UPDATE prizes SET stock = stock + (SELECT COUNT(*) FROM vouchers v WHERE v.prize_id = prizes.id) WHERE stock IS NOT NULL`);
  db.exec('DELETE FROM vouchers; DELETE FROM customers; DELETE FROM sessions; DELETE FROM sms_log;');
  db.exec('COMMIT');
  console.log(`Customer data reset (${reason})`);
}
// One-time reset requested by the campaign owner on 2026-12-18 (clears pre-launch test data)
if (!getSetting('reset_2026_12_18', false)) {
  resetCustomerData('one-time pre-launch reset');
  setSetting('reset_2026_12_18', true);
}

// One-time move from the first colour set to the Ko roti brand colours (only slots still on the old defaults)
if (!getSetting('brand_colors_v2', false)) {
  const up = db.prepare('UPDATE prizes SET color=? WHERE slot=? AND lower(color)=?');
  OLD_DEFAULT_COLORS.forEach((c, i) => up.run(BRAND_COLORS[i], i, c));
  setSetting('brand_colors_v2', true);
}

// ---------- Helpers ----------
const app = express();
app.use(express.json({ limit: '50kb' }));
app.disable('x-powered-by');

function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((c) => {
    const i = c.indexOf('=');
    if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}
function normalizePhone(raw) {
  let p = String(raw || '').replace(/[\s\-()]/g, '');
  if (/^0\d{9}$/.test(p)) p = '+94' + p.slice(1);          // Sri Lankan local 07XXXXXXXX
  else if (/^94\d{9}$/.test(p)) p = '+' + p;
  else if (/^\d{9}$/.test(p) && p.startsWith('7')) p = '+94' + p;
  return /^\+\d{9,15}$/.test(p) ? p : null;
}
function validBirthday(b) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b || '')) return false;
  const d = new Date(b + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== b) return false;
  const age = (Date.now() - d) / (365.25 * 864e5);
  return age >= 5 && age <= 110;
}
function voucherCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = 'KR-';
  for (let i = 0; i < 6; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}
function availablePrizes() {
  return db.prepare('SELECT * FROM prizes WHERE active=1 AND (stock IS NULL OR stock>0) AND probability>0 ORDER BY slot').all();
}
function pickPrize() {
  const list = availablePrizes();
  const total = list.reduce((s, p) => s + p.probability, 0);
  if (!list.length || total <= 0) return null;
  let r = (crypto.randomInt(1_000_000) / 1_000_000) * total;
  for (const p of list) {
    if ((r -= p.probability) < 0) return p;
  }
  return list[list.length - 1];
}
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}
async function sendAndLog(phone, message, kind) {
  const r = await sms.send(phone, message);
  db.prepare('INSERT INTO sms_log(phone,message,kind,ok,provider,detail) VALUES(?,?,?,?,?,?)')
    .run(phone, message, kind, r.ok ? 1 : 0, r.provider, r.detail || '');
  if (!r.ok) console.warn(`SMS (${kind}) to ${phone} failed: ${r.detail}`);
  return r;
}
function voucherSms(template, v, link) {
  return template
    .replace(/\{name\}/g, v.name || 'there')
    .replace(/\{gift\}/g, v.prize_label)
    .replace(/\{code\}/g, v.code)
    .replace(/\{expires\}/g, v.expires_at)
    .replace(/\{link\}/g, link)
    .slice(0, 600);
}
const getSession = (req) => {
  const t = cookies(req).kr_session;
  return t ? db.prepare('SELECT * FROM sessions WHERE token=?').get(t) : null;
};

// ---------- Public API ----------
app.get('/api/config', (req, res) => {
  const prizes = db.prepare('SELECT slot,label,description,color FROM prizes ORDER BY slot').all();
  const s = getSession(req);
  res.json({
    campaignOpen: getSetting('campaign_open', true),
    questions: getSetting('questions', DEFAULT_QUESTIONS),
    prizes,
    // Flow: spin -> survey -> claim
    state: !s ? 'new' : s.customer_id ? 'claimed' : s.prize_id && s.survey_answers ? 'surveyed' : s.prize_id ? 'spun' : 'new',
  });
});

app.post('/api/survey', (req, res) => {
  if (!getSetting('campaign_open', true)) return res.status(403).json({ error: 'The campaign is closed right now.' });
  const qs = getSetting('questions', DEFAULT_QUESTIONS);
  const answers = {};
  for (let i = 0; i < qs.length; i++) {
    const v = Number((req.body.answers || {})['q' + (i + 1)]);
    if (!Number.isInteger(v) || v < 1 || v > 5) return res.status(400).json({ error: 'Please answer every question.' });
    answers['q' + (i + 1)] = v;
  }
  const comment = String(req.body.comment || '').slice(0, 500);
  const s = getSession(req);
  if (!s || !s.prize_id) return res.status(400).json({ error: 'Please spin the wheel first.' });
  if (s.customer_id) return res.json({ ok: true }); // already claimed
  db.prepare('UPDATE sessions SET survey_answers=?, survey_comment=? WHERE token=?')
    .run(JSON.stringify({ questions: qs, answers }), comment, s.token);
  res.json({ ok: true });
});

app.post('/api/spin', (req, res) => {
  let s = getSession(req);
  if (s && s.prize_id) {
    // One spin per visitor: return the prize they already won
    const p = db.prepare('SELECT slot,label,description FROM prizes WHERE id=?').get(s.prize_id);
    return res.json({ prize: p, repeat: true, claimed: !!s.customer_id });
  }
  if (!getSetting('campaign_open', true)) return res.status(403).json({ error: 'The campaign is closed right now.' });
  const p = pickPrize();
  if (!p) return res.status(503).json({ error: 'All gifts have been given away. Thank you!' });
  const token = s ? s.token : crypto.randomBytes(24).toString('hex');
  db.prepare(`INSERT INTO sessions(token,prize_id,spun_at) VALUES(?,?,datetime('now'))
              ON CONFLICT(token) DO UPDATE SET prize_id=excluded.prize_id, spun_at=excluded.spun_at`).run(token, p.id);
  setCookie(res, 'kr_session', token, 60 * 60 * 24 * 30);
  res.json({ prize: { slot: p.slot, label: p.label, description: p.description } });
});

app.post('/api/claim', (req, res) => {
  const s = getSession(req);
  if (!s || !s.prize_id) return res.status(400).json({ error: 'Spin the wheel first.' });
  if (!s.customer_id && !s.survey_answers) return res.status(400).json({ error: 'Please answer the questions first.' });
  if (s.customer_id) {
    const v = db.prepare('SELECT code FROM vouchers WHERE customer_id=? ORDER BY id DESC').get(s.customer_id);
    return res.json({ code: v && v.code });
  }
  const phone = normalizePhone(req.body.phone);
  const birthday = String(req.body.birthday || '');
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (!phone) return res.status(400).json({ error: 'Please enter a valid mobile number (e.g. 0771234567).' });
  if (!validBirthday(birthday)) return res.status(400).json({ error: 'Please enter a valid birthday.' });
  if (!req.body.consent) return res.status(400).json({ error: 'Please agree to the terms to claim your gift.' });
  if (db.prepare('SELECT 1 FROM customers WHERE phone=?').get(phone)) {
    return res.status(409).json({ error: 'This mobile number has already claimed a gift. One gift per person.' });
  }
  const prize = db.prepare('SELECT * FROM prizes WHERE id=?').get(s.prize_id);
  if (prize.stock !== null && prize.stock <= 0) {
    return res.status(410).json({ error: 'Sorry, this gift just ran out. Please see our staff.' });
  }
  let code;
  db.exec('BEGIN');
  try {
    const c = db.prepare('INSERT INTO customers(name,phone,birthday,marketing_consent) VALUES(?,?,?,?)')
      .run(name || null, phone, birthday, req.body.marketing ? 1 : 0);
    const cid = Number(c.lastInsertRowid);
    do { code = voucherCode(); } while (db.prepare('SELECT 1 FROM vouchers WHERE code=?').get(code));
    db.prepare(`INSERT INTO vouchers(code,customer_id,prize_id,prize_label,expires_at)
                VALUES(?,?,?,?,date('now', ?))`).run(code, cid, prize.id, prize.label, `+${prize.valid_days} days`);
    if (prize.stock !== null) db.prepare('UPDATE prizes SET stock=stock-1 WHERE id=?').run(prize.id);
    db.prepare('UPDATE sessions SET customer_id=? WHERE token=?').run(cid, s.token);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error(e);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
  res.json({ code });
  // Send the voucher by SMS in the background (doesn't slow down the customer)
  if (getSetting('sms_on_claim', true)) {
    const v = db.prepare('SELECT v.code, v.prize_label, v.expires_at, c.name, c.phone FROM vouchers v JOIN customers c ON c.id=v.customer_id WHERE v.code=?').get(code);
    sendAndLog(v.phone, voucherSms(getSetting('sms_template', DEFAULT_SMS_TEMPLATE), v, `${baseUrl(req)}/voucher/${code}`), 'voucher')
      .catch((e) => console.error('SMS error', e));
  }
});

// QR code on the voucher: staff scan it to open the redeem screen with the code filled in
app.get('/api/voucher/:code/qr.svg', async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  if (!db.prepare('SELECT 1 FROM vouchers WHERE code=?').get(code)) return res.status(404).end();
  const svg = await QRCode.toString(`${baseUrl(req)}/admin?redeem=${encodeURIComponent(code)}`, {
    type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1b170f', light: '#ffffff' },
  });
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(svg);
});

app.get('/api/voucher/:code', (req, res) => {
  const v = db.prepare(`SELECT v.code, v.prize_label, v.issued_at, v.expires_at, v.redeemed_at, p.description, p.ubereats_code, c.name
                        FROM vouchers v JOIN prizes p ON p.id=v.prize_id JOIN customers c ON c.id=v.customer_id
                        WHERE v.code=?`).get(String(req.params.code).toUpperCase());
  if (!v) return res.status(404).json({ error: 'Voucher not found' });
  res.json({ ...v, partner: getSetting('partner', DEFAULT_PARTNER) });
});

// ---------- Admin API ----------
const adminTokens = new Map(); // token -> expiry
function requireAdmin(req, res, next) {
  const t = cookies(req).kr_admin;
  const exp = t && adminTokens.get(t);
  if (!exp || exp < Date.now()) return res.status(401).json({ error: 'Please log in' });
  next();
}
app.post('/api/admin/login', (req, res) => {
  const a = Buffer.from(String(req.body.password || '').trim());
  const b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    console.warn(`Admin login failed at ${new Date().toISOString()}`);
    return res.status(401).json({ error: 'Wrong password' });
  }
  const t = crypto.randomBytes(24).toString('hex');
  adminTokens.set(t, Date.now() + 12 * 3600e3);
  setCookie(res, 'kr_admin', t, 12 * 3600);
  res.json({ ok: true });
});
app.post('/api/admin/logout', (req, res) => {
  adminTokens.delete(cookies(req).kr_admin);
  setCookie(res, 'kr_admin', '', 0);
  res.json({ ok: true });
});

app.get('/api/admin/prizes', requireAdmin, (req, res) => {
  const prizes = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM vouchers v WHERE v.prize_id=p.id) issued,
                             (SELECT COUNT(*) FROM vouchers v WHERE v.prize_id=p.id AND v.redeemed_at IS NOT NULL) redeemed
                             FROM prizes p ORDER BY slot`).all();
  res.json({ prizes, campaignOpen: getSetting('campaign_open', true), questions: getSetting('questions', DEFAULT_QUESTIONS) });
});

app.put('/api/admin/prizes', requireAdmin, (req, res) => {
  const list = req.body.prizes;
  if (!Array.isArray(list) || list.length !== 6) return res.status(400).json({ error: 'Exactly 6 gifts are required.' });
  let total = 0;
  for (const p of list) {
    if (!p.label || String(p.label).trim().length === 0) return res.status(400).json({ error: 'Every gift needs a name.' });
    const prob = Number(p.probability);
    if (!(prob >= 0 && prob <= 100)) return res.status(400).json({ error: 'Winning % must be between 0 and 100.' });
    if (p.active) total += prob;
  }
  if (Math.abs(total - 100) > 0.01) return res.status(400).json({ error: `Winning % of active gifts must add up to 100 (now ${total}).` });
  const up = db.prepare('UPDATE prizes SET label=?,description=?,probability=?,stock=?,valid_days=?,color=?,active=?,ubereats_code=? WHERE slot=?');
  db.exec('BEGIN');
  list.forEach((p, i) => {
    const stock = p.stock === '' || p.stock === null || p.stock === undefined ? null : Math.max(0, parseInt(p.stock, 10) || 0);
    up.run(String(p.label).trim().slice(0, 24), String(p.description || '').slice(0, 140), Number(p.probability), stock,
      Math.max(1, parseInt(p.valid_days, 10) || 30), /^#[0-9a-fA-F]{6}$/.test(p.color) ? p.color : '#f59e0b', p.active ? 1 : 0,
      String(p.ubereats_code || '').trim().toUpperCase().slice(0, 30) || null, i);
  });
  db.exec('COMMIT');
  res.json({ ok: true });
});

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  if (typeof req.body.campaignOpen === 'boolean') setSetting('campaign_open', req.body.campaignOpen);
  if (Array.isArray(req.body.questions)) {
    const qs = req.body.questions.map((q) => String(q).trim()).filter(Boolean).slice(0, 15);
    if (!qs.length) return res.status(400).json({ error: 'Add at least one question.' });
    setSetting('questions', qs);
  }
  res.json({ ok: true });
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const one = (sql) => db.prepare(sql).get().c;
  const surveyRows = db.prepare('SELECT survey_answers FROM sessions WHERE survey_answers IS NOT NULL').all();
  const qs = getSetting('questions', DEFAULT_QUESTIONS);
  const agg = qs.map((q) => ({ question: q, sum: 0, n: 0, dist: [0, 0, 0, 0, 0] }));
  for (const r of surveyRows) {
    const { questions, answers } = JSON.parse(r.survey_answers);
    questions.forEach((q, i) => {
      const a = agg.find((x) => x.question === q);
      const v = answers['q' + (i + 1)];
      if (a && v) { a.sum += v; a.n++; a.dist[v - 1]++; }
    });
  }
  const month = new Date().toISOString().slice(5, 7);
  const gifts = db.prepare(`SELECT p.slot, p.label, p.color, p.probability, p.stock, p.active,
      (SELECT COUNT(*) FROM vouchers v WHERE v.prize_id=p.id) issued,
      (SELECT COUNT(*) FROM vouchers v WHERE v.prize_id=p.id AND v.redeemed_at IS NOT NULL) redeemed,
      (SELECT COUNT(*) FROM sessions s WHERE s.prize_id=p.id) won
      FROM prizes p ORDER BY slot`).all();
  const comments = db.prepare(`SELECT survey_comment c, created_at FROM sessions
      WHERE survey_comment IS NOT NULL AND trim(survey_comment) <> '' ORDER BY created_at DESC LIMIT 50`).all();
  res.json({
    gifts,
    comments,
    surveys: surveyRows.length,
    spins: one('SELECT COUNT(*) c FROM sessions WHERE prize_id IS NOT NULL'),
    customers: one('SELECT COUNT(*) c FROM customers'),
    redeemed: one('SELECT COUNT(*) c FROM vouchers WHERE redeemed_at IS NOT NULL'),
    birthdaysThisMonth: db.prepare("SELECT COUNT(*) c FROM customers WHERE substr(birthday,6,2)=?").get(month).c,
    survey: agg.map((a) => ({ question: a.question, avg: a.n ? +(a.sum / a.n).toFixed(2) : null, n: a.n, dist: a.dist })),
  });
});

const customerQuery = `SELECT c.id, c.name, c.phone, c.birthday, c.marketing_consent, c.created_at,
                       v.code, v.prize_label, v.expires_at, v.redeemed_at, v.redeemed_via
                       FROM customers c LEFT JOIN vouchers v ON v.customer_id=c.id`;
app.get('/api/admin/customers', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim();
  const month = String(req.query.birthMonth || '');
  let sql = customerQuery + ' WHERE 1=1';
  const args = [];
  if (q) { sql += ' AND (c.phone LIKE ? OR c.name LIKE ? OR v.code LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q.toUpperCase()}%`); }
  if (/^\d{2}$/.test(month)) { sql += ' AND substr(c.birthday,6,2)=?'; args.push(month); }
  sql += ' ORDER BY c.id DESC LIMIT 500';
  res.json(db.prepare(sql).all(...args));
});

app.get('/api/admin/customers.csv', requireAdmin, (req, res) => {
  const rows = db.prepare(customerQuery + ' ORDER BY c.id').all();
  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s) && !/^\+\d+$/.test(s)) s = "'" + s; // guard against spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Name', 'Phone', 'Birthday', 'Marketing consent', 'Signed up', 'Voucher', 'Gift', 'Expires', 'Collected', 'Collected via'];
  const lines = rows.map((r) => [r.name, r.phone, r.birthday, r.marketing_consent ? 'yes' : 'no', r.created_at, r.code, r.prize_label, r.expires_at, r.redeemed_at, r.redeemed_via].map(esc).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="koroti-customers.csv"');
  res.send('\uFEFF' + [head.join(','), ...lines].join('\n'));
});

app.post('/api/admin/redeem', requireAdmin, (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const v = db.prepare('SELECT * FROM vouchers WHERE code=?').get(code);
  if (!v) return res.status(404).json({ error: 'Voucher not found' });
  if (v.redeemed_at) return res.status(409).json({ error: `Already redeemed on ${v.redeemed_at}` });
  if (v.expires_at < new Date().toISOString().slice(0, 10)) return res.status(410).json({ error: `Expired on ${v.expires_at}` });
  const via = req.body.via === 'ubereats' ? 'ubereats' : 'outlet';
  db.prepare("UPDATE vouchers SET redeemed_at=datetime('now'), redeemed_via=? WHERE id=?").run(via, v.id);
  res.json({ ok: true, prize: v.prize_label });
});

app.get('/api/admin/partner', requireAdmin, (req, res) => res.json(getSetting('partner', DEFAULT_PARTNER)));
app.put('/api/admin/partner', requireAdmin, (req, res) => {
  const p = {};
  for (const k of Object.keys(DEFAULT_PARTNER)) p[k] = String(req.body[k] || '').trim().slice(0, k === 'branches' ? 1000 : 300);
  setSetting('partner', p);
  res.json({ ok: true });
});
app.post('/api/admin/reset', requireAdmin, (req, res) => {
  if (req.body.confirm !== 'DELETE') return res.status(400).json({ error: 'Type DELETE to confirm.' });
  resetCustomerData('admin button');
  res.json({ ok: true });
});
app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));

app.get('/api/admin/voucher/:code', requireAdmin, (req, res) => {
  const v = db.prepare(`SELECT v.code, v.prize_label, v.issued_at, v.expires_at, v.redeemed_at, v.redeemed_via, c.name, c.phone
                        FROM vouchers v JOIN customers c ON c.id=v.customer_id WHERE v.code=?`).get(String(req.params.code).trim().toUpperCase());
  if (!v) return res.status(404).json({ error: 'Voucher not found' });
  res.json(v);
});

app.get('/api/admin/survey.csv', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT created_at, survey_answers, survey_comment FROM sessions WHERE survey_answers IS NOT NULL ORDER BY created_at').all();
  const qs = getSetting('questions', DEFAULT_QUESTIONS);
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = rows.map((r) => {
    const { questions, answers } = JSON.parse(r.survey_answers);
    return [r.created_at, ...qs.map((q) => { const i = questions.indexOf(q); return i >= 0 ? answers['q' + (i + 1)] : ''; }), r.survey_comment].map(esc).join(',');
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="koroti-survey.csv"');
  res.send('\uFEFF' + [['Date', ...qs, 'Comment'].map(esc).join(','), ...lines].join('\n'));
});

app.get('/api/admin/sms', requireAdmin, (req, res) => {
  res.json({
    status: sms.providerStatus(),
    template: getSetting('sms_template', DEFAULT_SMS_TEMPLATE),
    onClaim: getSetting('sms_on_claim', true),
    sent: db.prepare('SELECT COUNT(*) c FROM sms_log WHERE ok=1').get().c,
    failed: db.prepare('SELECT COUNT(*) c FROM sms_log WHERE ok=0').get().c,
    log: db.prepare('SELECT * FROM sms_log ORDER BY id DESC LIMIT 100').all(),
  });
});
app.put('/api/admin/sms', requireAdmin, (req, res) => {
  if (typeof req.body.onClaim === 'boolean') setSetting('sms_on_claim', req.body.onClaim);
  if (typeof req.body.template === 'string') {
    const t = req.body.template.trim();
    if (!t.includes('{code}')) return res.status(400).json({ error: 'The message must include {code}.' });
    setSetting('sms_template', t.slice(0, 600));
  }
  res.json({ ok: true });
});
app.post('/api/admin/sms/test', requireAdmin, async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Enter a valid mobile number.' });
  const sample = { name: 'Nimal', prize_label: '15% OFF', code: 'KR-TEST01', expires_at: '2027-01-31' };
  const message = String(req.body.message || '').trim() || voucherSms(getSetting('sms_template', DEFAULT_SMS_TEMPLATE), sample, `${baseUrl(req)}/voucher/KR-TEST01`);
  const r = await sendAndLog(phone, message.slice(0, 600), 'test');
  res.status(r.ok ? 200 : 502).json({ ...r, message, error: r.ok ? undefined : r.detail });
});

// ---------- Pages ----------
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/spin', (req, res) => res.redirect(302, '/')); // old link: wheel is now the first page
app.get('/voucher/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'voucher.html')));

app.listen(PORT, () => {
  console.log(`Ko roti Spin & Win running on http://localhost:${PORT}`);
  const st = sms.providerStatus();
  console.log(`SMS provider: ${st.provider}${st.ready ? '' : ' (not ready: ' + (st.error || 'missing ' + st.missing.join(', ')) + ')'}`);
});
