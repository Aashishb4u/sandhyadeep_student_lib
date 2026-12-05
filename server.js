const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT ?? 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PROD = process.env.NODE_ENV === 'production';
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const MAX_PDF = 100 * 1024 * 1024;
const SESSION_MS = 8 * 60 * 60 * 1000;

fs.mkdirSync(UPLOADS, { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'app.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('teacher','student')));
  CREATE TABLE IF NOT EXISTS courses (id INTEGER PRIMARY KEY, name TEXT NOT NULL, date TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS resources (id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    name TEXT NOT NULL, file TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS enrollments (
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (course_id, user_id));
`);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(password, salt, 32).toString('hex')}`;
}
function checkPassword(password, stored) {
  return crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(hashPassword(password, stored.split(':')[0])));
}
const addUser = (name, username, password, role) =>
  run('INSERT INTO users (name, username, hash, role) VALUES (?,?,?,?)', name, username, hashPassword(password), role);

// First run: create the teacher account (plus a demo student outside production).
if (!get("SELECT 1 FROM users WHERE role = 'teacher'")) {
  const password = process.env.ADMIN_PASSWORD || (PROD ? null : 'teacher123');
  if (!password) throw new Error('Set ADMIN_PASSWORD before the first production start.');
  addUser('Teacher', 'teacher@sandhyadeep.in', password, 'teacher');
  if (!PROD) addUser('Demo Student', 'student@sandhyadeep.in', 'student123', 'student');
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// shortcut: sessions and login throttle live in memory; move to the DB if run as more than one process.
const sessions = new Map();
const failures = new Map();

const token = req => /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
function currentUser(req) {
  const s = sessions.get(token(req));
  if (!s || s.expires < Date.now()) return null;
  return get('SELECT id, name, username, role FROM users WHERE id = ?', s.userId) || null;
}
const cookie = (value, maxAge) =>
  `sid=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${PROD ? '; Secure' : ''}`;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk); // keep draining so the client receives the error
  }
  if (size > limit) fail(413, 'File or request is too large.');
  return Buffer.concat(chunks);
}
// Writes the request body to disk chunk by chunk, so large PDFs are never held in memory.
async function saveUpload(req, target) {
  const out = await fs.promises.open(target, 'w');
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= MAX_PDF) await out.writeFile(chunk); // keep draining so the client receives the error
    }
  } finally {
    await out.close();
  }
  if (size > MAX_PDF) fail(413, 'File or request is too large.');
}
function isPdf(file) {
  const head = Buffer.alloc(5);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, head, 0, 5, 0);
  fs.closeSync(fd);
  return head.toString() === '%PDF-';
}
async function readJson(req, limit = 10_000) {
  try {
    const body = JSON.parse(await readBody(req, limit));
    if (body && typeof body === 'object') return body;
  } catch (e) { if (e instanceof HttpError) throw e; }
  fail(400, 'Invalid request.');
}
function text(value, label) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v || v.length > 120) fail(400, `${label} is required (max 120 characters).`);
  return v;
}

// Applies to new or changed student usernames only; older ones (e.g. names) stay valid.
const isMobile = v => /^\d{10}$/.test(v);
const usernameTaken = (username, exceptId = 0) => get('SELECT 1 FROM users WHERE username = ? AND id <> ?', username, exceptId);
function newStudent(body) {
  const name = text(body.name, 'Student name');
  const username = text(body.username, 'Username');
  const password = String(body.password || '');
  if (!isMobile(username)) fail(400, 'Username must be a 10 digit mobile number.');
  if (password.length < 8) fail(400, 'Password needs at least 8 characters.');
  if (usernameTaken(username)) fail(409, 'Username already taken.');
  return Number(addUser(name, username, password, 'student').lastInsertRowid);
}
const enroll = (courseId, userId) => run('INSERT OR IGNORE INTO enrollments (course_id, user_id) VALUES (?,?)', courseId, userId);
const student = id => get("SELECT id, username FROM users WHERE id = ? AND role = 'student'", id) || fail(404, 'Student not found.');
// Needed on delete too: SQLite can reuse a deleted id, which an old session would then point at.
const signOut = userId => sessions.forEach((s, sid) => { if (s.userId === userId) sessions.delete(sid); });

const resourcesOf = courseId => all('SELECT id, name FROM resources WHERE course_id = ? ORDER BY id', courseId);
const course = id => get('SELECT * FROM courses WHERE id = ?', id) || fail(404, 'Course not found.');
const removeFile = file => fs.rmSync(path.join(UPLOADS, file), { force: true });

// [method, path, role (null = public, 'any' = signed in), handler]
const routes = [
  ['POST', /^\/api\/login$/, null, async ({ req, res }) => {
    const { username, password, role } = await readJson(req);
    const key = `${req.socket.remoteAddress}|${String(username).toLowerCase()}`;
    const f = failures.get(key);
    // Lockout is production-only so local testing is never blocked.
    if (PROD && f && f.count >= 5 && f.until > Date.now()) fail(429, 'Too many attempts. Try again in a few minutes.');
    const user = get('SELECT * FROM users WHERE username = ?', String(username || '').trim());
    if (!user || user.role !== role || !checkPassword(String(password || ''), user.hash)) {
      failures.set(key, { count: (f && f.until > Date.now() ? f.count : 0) + 1, until: Date.now() + 5 * 60 * 1000 });
      fail(401, 'Wrong username, password or role.');
    }
    failures.delete(key);
    const sid = crypto.randomBytes(32).toString('hex');
    sessions.set(sid, { userId: user.id, expires: Date.now() + SESSION_MS });
    send(res, 200, { name: user.name, role: user.role }, { 'Set-Cookie': cookie(sid, SESSION_MS / 1000) });
  }],
  ['POST', /^\/api\/logout$/, null, ({ req, res }) => {
    sessions.delete(token(req));
    send(res, 200, {}, { 'Set-Cookie': cookie('', 0) });
  }],
  ['GET', /^\/api\/me$/, 'any', ({ res, user }) => send(res, 200, user)],

  ['GET', /^\/api\/courses$/, 'any', ({ res, user }) => {
    const courses = user.role === 'teacher'
      ? all('SELECT * FROM courses ORDER BY date DESC, id DESC')
      : all(`SELECT c.* FROM courses c JOIN enrollments e ON e.course_id = c.id
             WHERE e.user_id = ? ORDER BY c.date DESC, c.id DESC`, user.id);
    send(res, 200, courses.map(c => ({ ...c, resources: resourcesOf(c.id) })));
  }],
  ['POST', /^\/api\/courses$/, 'teacher', async ({ req, res }) => {
    const body = await readJson(req);
    const name = text(body.name, 'Course name');
    const date = String(body.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) fail(400, 'Course date is required.');
    const { lastInsertRowid } = run('INSERT INTO courses (name, date) VALUES (?,?)', name, date);
    send(res, 201, { id: Number(lastInsertRowid) });
  }],
  ['GET', /^\/api\/courses\/(\d+)$/, 'teacher', ({ res, id }) => {
    send(res, 200, {
      ...course(id),
      resources: resourcesOf(id),
      students: all(`SELECT u.id, u.name, u.username FROM users u JOIN enrollments e ON e.user_id = u.id
                     WHERE e.course_id = ? ORDER BY u.name`, id),
    });
  }],
  ['DELETE', /^\/api\/courses\/(\d+)$/, 'teacher', ({ res, id }) => {
    course(id);
    const files = all('SELECT file FROM resources WHERE course_id = ?', id);
    run('DELETE FROM courses WHERE id = ?', id);
    files.forEach(r => removeFile(r.file));
    send(res, 200, {});
  }],

  // One PDF per request, raw body; the browser sends several in sequence.
  ['POST', /^\/api\/courses\/(\d+)\/resources$/, 'teacher', async ({ req, res, id, url }) => {
    const file = `${crypto.randomUUID()}.pdf`;
    const target = path.join(UPLOADS, file);
    try {
      await saveUpload(req, target);
      course(id);
      const name = text(url.searchParams.get('name'), 'File name');
      if (!/\.pdf$/i.test(name) || !isPdf(target)) fail(400, `${name} is not a PDF.`);
      run('INSERT INTO resources (course_id, name, file) VALUES (?,?,?)', id, name, file);
    } catch (e) {
      removeFile(file);
      throw e;
    }
    send(res, 201, {});
  }],
  ['DELETE', /^\/api\/resources\/(\d+)$/, 'teacher', ({ res, id }) => {
    const r = get('SELECT file FROM resources WHERE id = ?', id) || fail(404, 'File not found.');
    run('DELETE FROM resources WHERE id = ?', id);
    removeFile(r.file);
    send(res, 200, {});
  }],
  ['GET', /^\/api\/resources\/(\d+)\/download$/, 'any', ({ res, id, user }) => {
    // Same 404 for "missing" and "not yours", so ids cannot be probed.
    const r = get(`SELECT name, file FROM resources r WHERE id = ? AND (? = 'teacher' OR EXISTS
      (SELECT 1 FROM enrollments e WHERE e.course_id = r.course_id AND e.user_id = ?))`, id, user.role, user.id)
      || fail(404, 'File not found.');
    const source = path.join(UPLOADS, r.file);
    const { size } = fs.statSync(source);
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': size,
      'Content-Disposition': `attachment; filename="resource.pdf"; filename*=UTF-8''${encodeURIComponent(r.name)}`,
      'Cache-Control': 'no-store',
    });
    pipeline(fs.createReadStream(source), res, () => {}); // an aborted download is not an error
  }],

  ['GET', /^\/api\/students$/, 'teacher', ({ res }) =>
    send(res, 200, all("SELECT id, name, username FROM users WHERE role = 'student' ORDER BY name").map(s => ({
      ...s,
      courses: all(`SELECT c.id, c.name, c.date FROM courses c JOIN enrollments e ON e.course_id = c.id
                    WHERE e.user_id = ? ORDER BY c.date DESC, c.id DESC`, s.id),
    })))],
  // A blank password keeps the current one.
  ['PATCH', /^\/api\/students\/(\d+)$/, 'teacher', async ({ req, res, id }) => {
    const body = await readJson(req);
    const current = student(id);
    const name = text(body.name, 'Student name');
    const username = text(body.username, 'Username');
    const password = String(body.password || '');
    if (username !== current.username && !isMobile(username)) fail(400, 'Username must be a 10 digit mobile number.');
    if (password && password.length < 8) fail(400, 'Password needs at least 8 characters.');
    if (usernameTaken(username, id)) fail(409, 'Username already taken.');
    run('UPDATE users SET name = ?, username = ? WHERE id = ?', name, username, id);
    if (password) {
      run('UPDATE users SET hash = ? WHERE id = ?', hashPassword(password), id);
      signOut(id);
    }
    send(res, 200, {});
  }],
  ['DELETE', /^\/api\/students\/(\d+)$/, 'teacher', ({ res, id }) => {
    student(id);
    run('DELETE FROM users WHERE id = ?', id); // enrollments cascade; courses and PDFs stay
    signOut(id);
    send(res, 200, {});
  }],
  // Adds an existing student ({ studentId }) or creates a new one ({ name, username, password }).
  ['POST', /^\/api\/courses\/(\d+)\/students$/, 'teacher', async ({ req, res, id }) => {
    const body = await readJson(req);
    course(id);
    const studentId = body.studentId === undefined ? newStudent(body) : student(Number(body.studentId)).id;
    enroll(id, studentId);
    send(res, 201, {});
  }],
  // One "name, mobile, password" per line; commas after the second belong to the password.
  // Responses must never echo a password, so a line is reported by number and (valid) mobile only.
  ['POST', /^\/api\/courses\/(\d+)\/students\/bulk$/, 'teacher', async ({ req, res, id }) => {
    const body = await readJson(req, 100_000);
    course(id);
    const lines = String(body.lines || '').split('\n').map((value, i) => ({ value: value.trim(), line: i + 1 })).filter(l => l.value);
    if (!lines.length) fail(400, 'Paste at least one line.');
    // shortcut: password hashing blocks the process, so the batch is capped; hash asynchronously if bigger batches are needed.
    if (lines.length > 200) fail(400, 'Add at most 200 students at a time.');
    let added = 0;
    const skipped = [];
    for (const { value, line } of lines) {
      const [name, username = '', ...rest] = value.split(',');
      const mobile = username.trim();
      try {
        if (!rest.length) fail(400, 'Use: name, mobile number, password.');
        enroll(id, newStudent({ name, username: mobile, password: rest.join(',').trim() }));
        added++;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        skipped.push({ line, username: rest.length && isMobile(mobile) ? mobile : null, reason: e.message });
      }
    }
    send(res, 200, { added, skipped });
  }],
  ['DELETE', /^\/api\/courses\/(\d+)\/students\/(\d+)$/, 'teacher', ({ res, id, id2 }) => {
    run('DELETE FROM enrollments WHERE course_id = ? AND user_id = ?', id, id2);
    send(res, 200, {});
  }],
];

const pages = {
  '/': ['index.html', 'text/html'], '/student': ['index.html', 'text/html'], '/teacher': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
};

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && Object.hasOwn(pages, url.pathname)) {
      const [file, type] = pages[url.pathname];
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
    }
    for (const [method, pattern, role, handler] of routes) {
      const match = method === req.method && pattern.exec(url.pathname);
      if (!match) continue;
      const user = role && currentUser(req);
      if (role && !user) fail(401, 'Please sign in.');
      if (role && role !== 'any' && user.role !== role) fail(403, 'Not allowed.');
      return await handler({ req, res, url, user, id: Number(match[1]), id2: Number(match[2]) });
    }
    fail(404, 'Not found.');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong.' });
  }
});

// Node's default of 5 minutes would cut off a 100 MB upload on a slow connection.
server.requestTimeout = 30 * 60 * 1000;

server.listen(PORT, HOST, () => console.log(`Sandhyadeep Courses on http://localhost:${server.address().port}`));
