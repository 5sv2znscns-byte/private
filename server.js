// Servidor de reservas. Sin dependencias: solo Node 22.13 o superior.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const ADMIN = process.env.ADMIN_PASSWORD || '';
const TZ = process.env.TIMEZONE || 'America/Argentina/Buenos_Aires';
const HORAS = (process.env.HORAS || '09:00,10:00,11:00,12:00,15:00,16:00,17:00,18:00').split(',');
const MOTIVOS = ['Revisión general', 'Limpieza dental', 'Dolor o urgencia', 'Ortodoncia', 'Blanqueamiento', 'Otro motivo'];
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'citas.db');
const PUB = path.join(__dirname, 'public');
if (ADMIN.length < 8) { console.error('Define ADMIN_PASSWORD con al menos 8 caracteres.'); process.exit(1); }

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS citas(
  id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT NOT NULL, hora TEXT NOT NULL,
  nombre TEXT NOT NULL, telefono TEXT NOT NULL, motivo TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'Pendiente', token TEXT NOT NULL UNIQUE, creada INTEGER NOT NULL,
  UNIQUE(fecha, hora));
CREATE TABLE IF NOT EXISTS bloqueos(fecha TEXT NOT NULL, hora TEXT NOT NULL, PRIMARY KEY(fecha, hora));`);

const err = (status, message) => Object.assign(new Error(message), { status });

// ---- Fechas (en la zona horaria del consultorio) ----
function ahora() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: +p.hour };
}
// 7 días de trabajo desde hoy, sin domingos. Cada día que pasa se suma uno nuevo.
function diasLaborables() {
  const out = []; let t = Date.parse(ahora().fecha + 'T12:00:00Z');
  while (out.length < 7) { const d = new Date(t); if (d.getUTCDay() !== 0) out.push(d.toISOString().slice(0, 10)); t += 864e5; }
  return out;
}
const pasada = (f, h) => { const a = ahora(); return f === a.fecha && parseInt(h, 10) <= a.hora; };

// ---- Límite de intentos por IP ----
const hits = new Map();
function limite(key, max, ms) {
  const n = Date.now(), arr = (hits.get(key) || []).filter(t => n - t < ms);
  arr.push(n); hits.set(key, arr);
  if (arr.length > max) throw err(429, 'Demasiados intentos. Espera un rato e inténtalo otra vez.');
}
setInterval(() => hits.clear(), 3600e3).unref();

// ---- Lógica ----
function ocupados() {
  const d = diasLaborables(), q = t => db.prepare(`SELECT fecha,hora FROM ${t} WHERE fecha BETWEEN ? AND ?`).all(d[0], d[6]);
  return new Set([...q('citas'), ...q('bloqueos')].map(r => r.fecha + ' ' + r.hora));
}
const disponibilidad = () => { const o = ocupados(); return { dias: diasLaborables().map(f => ({ fecha: f, horas: HORAS.filter(h => !pasada(f, h) && !o.has(f + ' ' + h)) })) }; };

function reservar(b) {
  const nombre = String(b.nombre || '').trim().slice(0, 80);
  const tel = String(b.telefono || '').replace(/[^\d+]/g, '').slice(0, 20);
  if (nombre.length < 2) throw err(400, 'Escribe tu nombre.');
  if (tel.replace(/\D/g, '').length < 7) throw err(400, 'Escribe un teléfono válido.');
  if (!MOTIVOS.includes(b.motivo)) throw err(400, 'Motivo no válido.');
  if (!diasLaborables().includes(b.fecha) || !HORAS.includes(b.hora) || pasada(b.fecha, b.hora)) throw err(409, 'Esa hora no está disponible.');
  const token = crypto.randomBytes(16).toString('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT 1 FROM bloqueos WHERE fecha=? AND hora=?').get(b.fecha, b.hora)) throw err(409, 'Esa hora no está disponible.');
    if (db.prepare('SELECT COUNT(*) n FROM citas WHERE telefono=? AND fecha>=?').get(tel, ahora().fecha).n >= 2) throw err(409, 'Ya tienes 2 citas reservadas. Cancela una para reservar otra.');
    db.prepare('INSERT INTO citas(fecha,hora,nombre,telefono,motivo,token,creada) VALUES(?,?,?,?,?,?,?)').run(b.fecha, b.hora, nombre, tel, b.motivo, token, Date.now());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    if (!e.status && /UNIQUE/.test(e.message)) throw err(409, 'Esa hora se acaba de ocupar. Elige otra.');
    throw e;
  }
  return { token, fecha: b.fecha, hora: b.hora, nombre, motivo: b.motivo, estado: 'Pendiente' };
}
const miCita = t => db.prepare('SELECT fecha,hora,nombre,motivo,estado FROM citas WHERE token=? AND fecha>=?').get(String(t || ''), ahora().fecha) || null;

function agenda() {
  const d = diasLaborables();
  const cs = db.prepare('SELECT id,fecha,hora,nombre,telefono,motivo,estado FROM citas WHERE fecha BETWEEN ? AND ?').all(d[0], d[6]);
  const bs = db.prepare('SELECT fecha,hora FROM bloqueos WHERE fecha BETWEEN ? AND ?').all(d[0], d[6]);
  return { dias: d.map(f => ({ fecha: f, slots: HORAS.filter(h => !pasada(f, h)).map(h => {
    const c = cs.find(x => x.fecha === f && x.hora === h);
    if (c) return { hora: h, tipo: 'cita', cita: c };
    return { hora: h, tipo: bs.some(x => x.fecha === f && x.hora === h) ? 'bloqueada' : 'libre' };
  }) })) };
}

// ---- HTTP ----
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const ip = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function body(req) {
  return new Promise((ok, ko) => { let s = ''; req.on('data', c => { s += c; if (s.length > 10000) { req.destroy(); ko(err(413, 'Solicitud demasiado grande.')); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { ko(err(400, 'JSON no válido.')); } }); });
}
function esAdmin(req) {
  const a = Buffer.from(String(req.headers['x-admin'] || '')), b = Buffer.from(ADMIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function api(req, res, u, p) {
  const m = req.method;
  if (m === 'GET' && p === '/api/disponibilidad') return json(res, 200, disponibilidad());
  if (m === 'POST' && p === '/api/reservar') { limite('r' + ip(req), 10, 3600e3); return json(res, 201, reservar(await body(req))); }
  if (m === 'GET' && p === '/api/mi-cita') return json(res, 200, { cita: miCita(u.searchParams.get('token')) });
  let x; if (m === 'DELETE' && (x = p.match(/^\/api\/cita\/([a-f0-9]{32})$/))) { db.prepare('DELETE FROM citas WHERE token=?').run(x[1]); return json(res, 200, { ok: true }); }
  if (p.startsWith('/api/admin/')) {
    if (!esAdmin(req)) { limite('a' + ip(req), 20, 600e3); throw err(401, 'Contraseña incorrecta.'); }
    if (m === 'GET' && p === '/api/admin/agenda') return json(res, 200, agenda());
    const b = m === 'GET' ? {} : await body(req);
    if (m === 'POST' && p === '/api/admin/confirmar') { db.prepare("UPDATE citas SET estado='Confirmada' WHERE id=?").run(+b.id); return json(res, 200, { ok: true }); }
    if (m === 'POST' && p === '/api/admin/cancelar') { db.prepare('DELETE FROM citas WHERE id=?').run(+b.id); return json(res, 200, { ok: true }); }
    if (m === 'POST' && p === '/api/admin/bloquear') {
      if (!diasLaborables().includes(b.fecha) || !HORAS.includes(b.hora)) throw err(400, 'Hora no válida.');
      if (db.prepare('SELECT 1 FROM citas WHERE fecha=? AND hora=?').get(b.fecha, b.hora)) throw err(409, 'Esa hora tiene una cita.');
      db.prepare('INSERT OR IGNORE INTO bloqueos(fecha,hora) VALUES(?,?)').run(b.fecha, b.hora); return json(res, 200, { ok: true });
    }
    if (m === 'POST' && p === '/api/admin/liberar') { db.prepare('DELETE FROM bloqueos WHERE fecha=? AND hora=?').run(b.fecha, b.hora); return json(res, 200, { ok: true }); }
  }
  throw err(404, 'No encontrado.');
}
const TIPOS = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    if (p.startsWith('/api/')) return await api(req, res, u, p);
    const f = path.join(PUB, path.normalize(p === '/' ? '/index.html' : p === '/agenda' ? '/agenda.html' : p));
    if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) throw err(404, 'No encontrado.');
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    if (!e.status) console.error(e);
    json(res, e.status || 500, { error: e.status ? e.message : 'Error del servidor.' });
  }
}).listen(PORT, () => console.log(`Reservas en http://localhost:${PORT}  (agenda: /agenda)`));
