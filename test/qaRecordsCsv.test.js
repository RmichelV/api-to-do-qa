// PLAN F7 — the Admin's read-only list and monthly CSV, and the Shadow's
// CSV of the QA they closed (D13, D16, D17, D31, D35, D36).
//
// Real database and real HTTP server. Only TEST_DB_* — never DB_* (L10);
// skips without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../scripts/migrate.js';
import { createApp } from '../src/app.js';
import * as userRepository from '../src/repositories/userRepository.js';
import * as qaRecordRepository from '../src/repositories/qaRecordRepository.js';
import { hash as hashPassword } from '../src/services/passwordService.js';
import { csvCell, toCsv } from '../src/utils/csv.js';

const TEST_REQUIRED = ['TEST_DB_HOST', 'TEST_DB_NAME', 'TEST_DB_USER'];

function testConfig() {
  const missing = TEST_REQUIRED.filter((key) => !process.env[key]);
  if (missing.length > 0) return null;
  return {
    db: {
      host: process.env.TEST_DB_HOST,
      port: Number(process.env.TEST_DB_PORT ?? 3306),
      name: process.env.TEST_DB_NAME,
      user: process.env.TEST_DB_USER,
      password: process.env.TEST_DB_PASSWORD ?? '',
      ssl: false,
      connectionLimit: 3,
    },
  };
}

const skipReason =
  !testConfig() && 'TEST_DB_HOST/NAME/USER not set (never falls back to DB_*)';

const APP_ORIGIN = 'http://localhost:4000';
const PASSWORD = 'csv test password 1';

// D35, exactly and in this order.
// table-updates R1/R4: the nine standard columns, exactly and in this order.
const HEADER = [
  'Name',
  'ID / Task / Case Number',
  'QA Status',
  'QA Comment',
  'QA Completed by',
  'Date QA Completed',
  'QA Fix Comment',
  'Date',
  'CMS Link',
];

async function clean(pool) {
  await pool.execute('DELETE FROM user_sessions');
  await pool.execute('DELETE FROM login_attempts');
  await pool.execute('DELETE FROM qa_record_bugs');
  await pool.execute('DELETE FROM qa_records');
  await pool.execute('DELETE FROM users WHERE created_by IS NOT NULL');
  await pool.execute('DELETE FROM users');
}

async function startApp(t) {
  const config = testConfig();
  await runMigrations(config.db);
  const pool = createPool(config);
  const app = createApp({
    config: { appOrigin: APP_ORIGIN, sessionDays: 7, nodeEnv: 'test' },
    pool,
  });
  const server = app.listen(0);
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    await once(server, 'close');
    await clean(pool);
    await pool.end();
  });
  await clean(pool);
  return { base: `http://127.0.0.1:${server.address().port}`, pool };
}

async function seedUser(pool, { email, fullName, role }) {
  const id = randomUUID();
  await userRepository.create(pool, {
    id,
    email,
    fullName,
    role,
    passwordHash: await hashPassword(PASSWORD),
    mustChangePassword: false,
    isActive: true,
    createdBy: null,
  });
  return id;
}

async function loginAs(base, email) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(response.status, 200);
  return /qa_session=([^;]*)/.exec(response.headers.get('set-cookie') ?? '')[1];
}

function get(base, path, cookie) {
  return fetch(`${base}${path}`, {
    headers: cookie ? { Cookie: `qa_session=${cookie}` } : {},
    redirect: 'manual',
  });
}

async function seedRecord(pool, { taskId, ownerId, createdAt, closedAt = null, closedBy = null, qaStatus = null, qaComment = null, pageUrl = 'https://example.com/landing/' }) {
  const id = randomUUID();
  await qaRecordRepository.insert(pool, {
    id,
    taskId,
    ownerId,
    pageUrl,
    summary: { version: 1, checks: {} },
    reviewerId: closedBy,
    closedAt,
    closedBy,
    qaStatus,
    qaComment,
    now: createdAt,
  });
  return id;
}

// Read the raw bytes (fetch's text() silently drops a BOM), check the UTF-8
// BOM Excel needs, and return the decoded CSV without it.
async function readCsv(response) {
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'the CSV starts with a UTF-8 BOM for Excel');
  return bytes.subarray(3).toString('utf8');
}

function csvLines(text) {
  return text.split('\r\n').filter((line) => line !== '');
}

// Bolivia (UTC-4): 2026-03-01 00:00 local is 2026-03-01T04:00:00Z (D13).
const MARCH_START = new Date('2026-03-01T04:00:00.000Z');

async function seedScenario(pool) {
  const adminId = await seedUser(pool, { email: 'csv-admin@example.com', fullName: 'Csv Admin', role: 'admin' });
  const engineerId = await seedUser(pool, { email: 'nicole@example.com', fullName: 'Nicole Gongora', role: 'qa_engineer' });
  const shadowId = await seedUser(pool, { email: 'edmundo@example.com', fullName: 'Edmundo Morales', role: 'qa_shadow' });
  const otherShadowId = await seedUser(pool, { email: 'other-shadow@example.com', fullName: 'Other Shadow', role: 'qa_shadow' });

  // March, closed by the Shadow on 2026-03-03 (Bolivia).
  await seedRecord(pool, {
    taskId: 'D-180244',
    ownerId: engineerId,
    createdAt: MARCH_START,
    closedAt: new Date('2026-03-03T15:00:00.000Z'),
    closedBy: shadowId,
    qaStatus: 'Opportunity',
    qaComment: 'D/M / Styling / Opportunity / margins',
  });
  // March, still open (nobody closed it).
  await seedRecord(pool, {
    taskId: 'D-180418',
    ownerId: engineerId,
    createdAt: new Date('2026-03-10T12:00:00.000Z'),
  });
  // March, closed by ANOTHER Shadow.
  await seedRecord(pool, {
    taskId: 'D-180733',
    ownerId: engineerId,
    createdAt: new Date('2026-03-11T12:00:00.000Z'),
    closedAt: new Date('2026-03-12T15:00:00.000Z'),
    closedBy: otherShadowId,
    qaStatus: 'Passed',
  });
  // One millisecond before March in Bolivia: belongs to February.
  await seedRecord(pool, {
    taskId: 'D-179000',
    ownerId: engineerId,
    createdAt: new Date(MARCH_START.getTime() - 1),
    closedAt: new Date('2026-03-02T15:00:00.000Z'),
    closedBy: shadowId,
    qaStatus: 'Passed',
  });
  return { adminId, engineerId, shadowId, otherShadowId };
}

test('csvCell escapes commas, quotes and line breaks and neutralizes formulas', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line 1\nline 2'), '"line 1\nline 2"');
  for (const start of ['=', '+', '-', '@']) {
    assert.equal(csvCell(`${start}1+1`), `'${start}1+1`, `a cell starting with ${start} is not a formula`);
  }
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  // Task IDs and URLs are untouched.
  assert.equal(csvCell('D-180244'), 'D-180244');
  assert.equal(toCsv(['A', 'B'], [['1', '2']]), '﻿A,B\r\n1,2\r\n');
});

test('admin CSV: 401 anonymous, 403 for qa_engineer and qa_shadow', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);

  const anonymous = await get(base, '/api/qa-records/admin/export.csv?month=2026-03');
  assert.equal(anonymous.status, 401);

  for (const email of ['nicole@example.com', 'edmundo@example.com']) {
    const cookie = await loginAs(base, email);
    const csv = await get(base, '/api/qa-records/admin/export.csv?month=2026-03', cookie);
    assert.equal(csv.status, 403, `${email} must not download the Admin CSV`);
    const list = await get(base, '/api/qa-records/admin?month=2026-03', cookie);
    assert.equal(list.status, 403, `${email} must not read the Admin list`);
  }
});

test('admin CSV: the standard columns, the QA of the Bolivia month, BOM and attachment', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  await pool.execute("UPDATE qa_records SET qa_fix_comment = 'Fixed the margins' WHERE task_id = 'D-180244'");
  // table-updates R5: a closed QA with errors the owner has not marked yet.
  const [[pending]] = await pool.execute("SELECT id FROM qa_records WHERE task_id = 'D-180733'");
  await qaRecordRepository.insertBugs(pool, pending.id, [
    { bugId: 'FAIL-01', source: 'manual', device: 'D', type: 'Styling', severity: 'Failed', description: 'Cropped images' },
  ]);
  const cookie = await loginAs(base, 'csv-admin@example.com');

  const response = await get(base, '/api/qa-records/admin/export.csv?month=2026-03', cookie);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/csv/);
  assert.match(response.headers.get('content-disposition') ?? '', /attachment; filename="qa-2026-03\.csv"/);

  const lines = csvLines(await readCsv(response));
  assert.equal(lines[0], HEADER.join(','));
  // Saved in March (Bolivia), oldest first; February's record stays out.
  assert.deepEqual(lines.slice(1), [
    'nicole@example.com,D-180244,Opportunity,D/M / Styling / Opportunity / margins,Edmundo Morales,03/03/26,Fixed the margins,03/01/26,https://example.com/landing/',
    'nicole@example.com,D-180418,In progress,,,,,03/10/26,https://example.com/landing/',
    'nicole@example.com,D-180733,Passed,,Other Shadow,03/12/26,Pending,03/11/26,https://example.com/landing/',
  ]);
});

test('admin list: read-only JSON of the same month, 400 for a malformed month', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const cookie = await loginAs(base, 'csv-admin@example.com');

  const response = await get(base, '/api/qa-records/admin?month=2026-03', cookie);
  assert.equal(response.status, 200);
  const { month, records } = await response.json();
  assert.equal(month, '2026-03');
  assert.deepEqual(records.map((record) => record.taskId), ['D-180244', 'D-180418', 'D-180733']);
  const closed = records[0];
  assert.equal(closed.ownerEmail, 'nicole@example.com');
  assert.equal(closed.closedByName, 'Edmundo Morales');
  assert.equal(closed.qaStatus, 'Opportunity');
  // table-updates F4: the QA Comment column of All QA, closed QA only.
  assert.equal(closed.qaComment, 'D/M / Styling / Opportunity / margins');
  assert.equal(records[1].qaComment, null);
  assert.ok(closed.closedAt);
  assert.equal(records[1].closedAt, null);

  for (const bad of ['2026-13', '26-03', 'march', '2026-3']) {
    const invalid = await get(base, `/api/qa-records/admin?month=${bad}`, cookie);
    assert.equal(invalid.status, 400, `month=${bad}`);
    assert.equal((await invalid.json()).error, 'validation_error');
  }
});

test('shadow CSV: only the QA this Shadow closed in the range, never open or foreign ones', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);

  const engineer = await loginAs(base, 'nicole@example.com');
  const denied = await get(base, '/api/qa-records/history/export.csv?from=2026-03-01&to=2026-03-31', engineer);
  assert.equal(denied.status, 403);

  const shadow = await loginAs(base, 'edmundo@example.com');
  const range = await get(base, '/api/qa-records/history/export.csv?from=2026-03-01&to=2026-03-31', shadow);
  assert.equal(range.status, 200);
  assert.match(range.headers.get('content-disposition') ?? '', /filename="qa-shadow-2026-03-01_2026-03-31\.csv"/);
  const lines = csvLines(await readCsv(range));
  assert.equal(lines[0], HEADER.join(','));
  // Closed by this Shadow in March (Bolivia), oldest closure first: the
  // February record closed on 03/02 counts, the open and foreign ones never.
  assert.deepEqual(lines.slice(1).map((line) => line.split(',')[1]), ['D-179000', 'D-180244']);

  // A single day.
  const day = await get(base, '/api/qa-records/history/export.csv?from=2026-03-03&to=2026-03-03', shadow);
  assert.deepEqual(csvLines(await readCsv(day)).slice(1).map((line) => line.split(',')[1]), ['D-180244']);

  for (const query of ['from=2026-03-05&to=2026-03-01', 'from=03-01-2026&to=2026-03-02', 'from=2026-02-30&to=2026-03-02']) {
    const invalid = await get(base, `/api/qa-records/history/export.csv?${query}`, shadow);
    assert.equal(invalid.status, 400, query);
  }
});

test('the CSV neutralizes formulas and escapes the QA comment', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { engineerId, shadowId } = await seedScenario(pool);
  await seedRecord(pool, {
    taskId: 'D-190001',
    ownerId: engineerId,
    createdAt: new Date('2026-03-20T12:00:00.000Z'),
    closedAt: new Date('2026-03-21T12:00:00.000Z'),
    closedBy: shadowId,
    qaStatus: 'Failed',
    qaComment: '=HYPERLINK("http://evil")\nD / Links / Failed / a, b',
  });
  const cookie = await loginAs(base, 'csv-admin@example.com');

  const text = await readCsv(await get(base, '/api/qa-records/admin/export.csv?month=2026-03', cookie));
  assert.ok(
    text.includes(`"'=HYPERLINK(""http://evil"")\nD / Links / Failed / a, b"`),
    'the comment is quoted, its quotes doubled and its leading = neutralized'
  );
});

test('admin-qa.html and its script are admin-only pages', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const admin = await loginAs(base, 'csv-admin@example.com');
  const engineer = await loginAs(base, 'nicole@example.com');
  const shadow = await loginAs(base, 'edmundo@example.com');

  for (const file of ['/admin-qa.html', '/admin-qa.js']) {
    const anonymous = await get(base, file);
    assert.equal(anonymous.status, 302, `${file} anonymous`);
    assert.equal((await get(base, file, engineer)).status, 403, `${file} as qa_engineer`);
    assert.equal((await get(base, file, shadow)).status, 403, `${file} as qa_shadow`);
    assert.equal((await get(base, file, admin)).status, 200, `${file} as admin`);
  }
});

// Admin extras: Task ID search in All QA (any month) and the Admin-only
// correction of the QA Status of a closed QA.
function send(base, method, path, cookie, body, origin = APP_ORIGIN) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      ...(cookie ? { Cookie: `qa_session=${cookie}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function storedStatus(pool, taskId) {
  const [[row]] = await pool.execute('SELECT qa_status, closed_at FROM qa_records WHERE task_id = ?', [taskId]);
  return row;
}

test('admin list: the Task ID search finds the QA in any month', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const cookie = await loginAs(base, 'csv-admin@example.com');

  // D-179000 was saved in February: the month of the picker does not matter.
  for (const query of ['taskId=D-179000', 'taskId=d-179000', 'month=2026-03&taskId=D-179000']) {
    const response = await get(base, `/api/qa-records/admin?${query}`, cookie);
    assert.equal(response.status, 200, query);
    const { records } = await response.json();
    assert.deepEqual(records.map((record) => record.taskId), ['D-179000'], query);
  }

  const none = await (await get(base, '/api/qa-records/admin?taskId=D-999999', cookie)).json();
  assert.deepEqual(none.records, []);

  const invalid = await get(base, '/api/qa-records/admin?taskId=not%20an%20id', cookie);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'validation_error');

  const engineer = await loginAs(base, 'nicole@example.com');
  assert.equal((await get(base, '/api/qa-records/admin?taskId=D-179000', engineer)).status, 403);
});

test('admin status: an Admin corrects the QA Status of a closed QA', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const [[closed]] = await pool.execute("SELECT id FROM qa_records WHERE task_id = 'D-180244'");
  const cookie = await loginAs(base, 'csv-admin@example.com');

  const response = await send(base, 'PATCH', `/api/qa-records/admin/${closed.id}/status`, cookie, { qaStatus: '  Passed  ' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).record.qaStatus, 'Passed');
  assert.equal((await storedStatus(pool, 'D-180244')).qa_status, 'Passed');

  const list = await (await get(base, '/api/qa-records/admin?taskId=D-180244', cookie)).json();
  assert.equal(list.records[0].qaStatus, 'Passed');
  const csv = csvLines(await readCsv(await get(base, '/api/qa-records/admin/export.csv?month=2026-03', cookie)));
  assert.equal(csv[1].split(',')[2], 'Passed');
});

test('admin status: open, unknown and invalid requests change nothing', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const [[closed]] = await pool.execute("SELECT id FROM qa_records WHERE task_id = 'D-180244'");
  const [[open]] = await pool.execute("SELECT id FROM qa_records WHERE task_id = 'D-180418'");
  const cookie = await loginAs(base, 'csv-admin@example.com');

  const openResponse = await send(base, 'PATCH', `/api/qa-records/admin/${open.id}/status`, cookie, { qaStatus: 'Passed' });
  assert.equal(openResponse.status, 409);
  assert.equal((await openResponse.json()).error, 'record_open');
  assert.deepEqual(await storedStatus(pool, 'D-180418'), { qa_status: null, closed_at: null });

  const unknown = await send(base, 'PATCH', `/api/qa-records/admin/${randomUUID()}/status`, cookie, { qaStatus: 'Passed' });
  assert.equal(unknown.status, 404);

  for (const body of [{}, { qaStatus: '' }, { qaStatus: '   ' }, { qaStatus: 42 }, { qaStatus: 'x'.repeat(256) }, { qaStatus: 'Passed', qaComment: 'no' }]) {
    const invalid = await send(base, 'PATCH', `/api/qa-records/admin/${closed.id}/status`, cookie, body);
    assert.equal(invalid.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal((await invalid.json()).error, 'validation_error');
  }
  assert.equal((await storedStatus(pool, 'D-180244')).qa_status, 'Opportunity');
});

test('admin status: only an Admin can change the QA Status', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const [[closed]] = await pool.execute("SELECT id FROM qa_records WHERE task_id = 'D-180244'");
  const path = `/api/qa-records/admin/${closed.id}/status`;

  assert.equal((await send(base, 'PATCH', path, null, { qaStatus: 'Passed' })).status, 401);
  for (const email of ['nicole@example.com', 'edmundo@example.com']) {
    const cookie = await loginAs(base, email);
    assert.equal((await send(base, 'PATCH', path, cookie, { qaStatus: 'Passed' })).status, 403, email);
  }
  const admin = await loginAs(base, 'csv-admin@example.com');
  assert.equal((await send(base, 'PATCH', path, admin, { qaStatus: 'Passed' }, 'https://evil.example')).status, 403);

  assert.equal((await storedStatus(pool, 'D-180244')).qa_status, 'Opportunity');
});
