const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('roles, course access, uploads and downloads', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courses-'));
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')],
    { env: { ...process.env, PORT: '0', DATA_DIR: dir, NODE_ENV: 'test', ADMIN_PASSWORD: '' } });
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = await new Promise(resolve => child.stdout.on('data', d => resolve(String(d).match(/http:\S+/)[0])));

  const call = (url, cookie, method = 'GET', body) => fetch(base + url, {
    method, headers: cookie ? { Cookie: cookie } : {},
    body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
  });
  const login = async (username, password, role) => {
    const res = await call('/api/login', null, 'POST', { username, password, role });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };

  assert.equal((await call('/api/courses')).status, 401);
  assert.equal((await login('student@sandhyadeep.in', 'student123', 'teacher')).status, 401);
  const teacher = (await login('teacher@sandhyadeep.in', 'teacher123', 'teacher')).cookie;
  const student = (await login('student@sandhyadeep.in', 'student123', 'student')).cookie;

  assert.equal((await call('/api/courses', student, 'POST', { name: 'x', date: '2027-01-01' })).status, 403);
  assert.equal((await call('/api/students', student)).status, 403);
  const { id } = await (await call('/api/courses', teacher, 'POST', { name: 'Facials', date: '2027-01-01' })).json();

  const pdf = Buffer.from('%PDF-1.4 test');
  const upload = (name, body) => call(`/api/courses/${id}/resources?name=${name}`, teacher, 'POST', body);
  assert.equal((await upload('a.pdf', pdf)).status, 201);
  assert.equal((await upload('b.pdf', pdf)).status, 201);
  assert.equal((await upload('fake.pdf', Buffer.from('hello'))).status, 400);
  assert.equal((await upload('big.pdf', Buffer.alloc(101 * 1024 * 1024))).status, 413);
  const full = Buffer.alloc(100 * 1024 * 1024);
  full.write('%PDF-');
  assert.equal((await upload('full.pdf', full)).status, 201);
  const { resources } = await (await call(`/api/courses/${id}`, teacher)).json();
  const stored = await call(`/api/resources/${resources.at(-1).id}/download`, teacher);
  assert.ok(full.equals(Buffer.from(await stored.arrayBuffer())));
  assert.equal(fs.readdirSync(path.join(dir, 'uploads')).length, 3); // rejected uploads leave nothing behind
  await call(`/api/resources/${resources.at(-1).id}`, teacher, 'DELETE');
  const [a] = (await (await call(`/api/courses/${id}`, teacher)).json()).resources;
  const download = `/api/resources/${a.id}/download`;

  // Not enrolled: sees nothing, cannot download.
  assert.deepEqual(await (await call('/api/courses', student)).json(), []);
  assert.equal((await call(download, student)).status, 404);

  const [demo] = await (await call('/api/students', teacher)).json();
  await call(`/api/courses/${id}/students`, teacher, 'POST', { studentId: demo.id });
  assert.equal((await (await call('/api/courses', student)).json())[0].resources.length, 2);
  const got = await call(download, student);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), pdf);
  assert.match(got.headers.get('content-disposition'), /^attachment/);

  // A second, newly created student has no access to other courses.
  const other = await (await call('/api/courses', teacher, 'POST', { name: 'Hair', date: '2027-02-01' })).json();
  assert.equal((await call(`/api/courses/${other.id}/students`, teacher, 'POST',
    { name: 'Asha', username: '9000000001', password: 'password123' })).status, 201);
  const asha = (await login('9000000001', 'password123', 'student')).cookie;
  assert.deepEqual((await (await call('/api/courses', asha)).json()).map(c => c.name), ['Hair']);
  assert.equal((await call(download, asha)).status, 404);

  await call(`/api/courses/${id}/students/${demo.id}`, teacher, 'DELETE');
  assert.equal((await call(download, student)).status, 404);
  await call(`/api/courses/${id}`, teacher, 'DELETE');
  assert.equal(fs.readdirSync(path.join(dir, 'uploads')).length, 0);

  // New usernames must be 10 digit mobile numbers.
  const add = body => call(`/api/courses/${other.id}/students`, teacher, 'POST', body);
  assert.equal((await add({ name: 'N', username: 'nisha', password: 'password123' })).status, 400);

  // Bulk add: bad and duplicate lines are skipped, and no password is ever echoed.
  const bulk = await call(`/api/courses/${other.id}/students/bulk`, teacher, 'POST', { lines: [
    'Meena, 9000000002, secret,with,commas', '', 'Dup, 9000000001, hiddenpass1', 'Short, 9000000003, tiny',
    'Swapped, hiddenpass2, 9000000004', 'broken hiddenpass3', 'Meena again, 9000000002, hiddenpass4',
  ].join('\r\n') });
  const report = await bulk.text();
  assert.equal(JSON.parse(report).added, 1);
  assert.deepEqual(JSON.parse(report).skipped.map(s => [s.line, s.username]),
    [[3, '9000000001'], [4, '9000000003'], [5, null], [6, null], [7, '9000000002']]);
  assert.doesNotMatch(report, /hiddenpass|tiny|secret/);
  const meena = (await login('9000000002', 'secret,with,commas', 'student')).cookie;

  // Edit: an old non-mobile username survives, a changed one must be a mobile, a new password signs out.
  const list = async () => (await call('/api/students', teacher)).json();
  const find = async username => (await list()).find(s => s.username === username);
  const m = await find('9000000002');
  assert.deepEqual(m.courses.map(c => [c.name, c.date]), [['Hair', '2027-02-01']]);
  const edit = (sid, body) => call(`/api/students/${sid}`, teacher, 'PATCH', body);
  assert.equal((await edit(demo.id, { name: 'Renamed', username: demo.username, password: '' })).status, 200);
  assert.equal((await login(demo.username, 'student123', 'student')).status, 200);
  assert.equal((await edit(m.id, { name: 'M', username: 'meena' })).status, 400);
  assert.equal((await edit(m.id, { name: 'M', username: '9000000001' })).status, 409);
  assert.equal((await edit(m.id, { name: 'M', username: '9000000005', password: 'short' })).status, 400);
  assert.equal((await call('/api/me', meena)).status, 200);
  assert.equal((await edit(m.id, { name: 'M', username: '9000000005', password: 'newpassword1' })).status, 200);
  assert.equal((await call('/api/me', meena)).status, 401);
  assert.equal((await login('9000000005', 'newpassword1', 'student')).status, 200);

  // Delete: teacher only, students only, ends the session, keeps the course.
  assert.equal((await call(`/api/students/${m.id}`, asha, 'DELETE')).status, 403);
  assert.equal((await call(`/api/students/${m.id}`, null, 'DELETE')).status, 401);
  const teacherId = 1;
  assert.equal((await call(`/api/students/${teacherId}`, teacher, 'DELETE')).status, 404);
  const a2 = await find('9000000001');
  assert.equal((await call(`/api/students/${a2.id}`, teacher, 'DELETE')).status, 200);
  assert.equal((await call('/api/me', asha)).status, 401);
  assert.equal(await find('9000000001'), undefined);
  assert.equal((await call(`/api/courses/${other.id}`, teacher)).status, 200);

  await call('/api/logout', student, 'POST');
  assert.equal((await call('/api/me', student)).status, 401);
});
