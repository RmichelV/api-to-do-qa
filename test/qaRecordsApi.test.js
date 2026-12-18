import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../scripts/migrate.js';
import { createApp } from '../src/app.js';
import * as userRepository from '../src/repositories/userRepository.js';
import * as qaRecordRepository from '../src/repositories/qaRecordRepository.js';
import { toQaRecordShape, toShadowShape } from '../src/services/qaRecordService.js';
import { hash as hashPassword } from '../src/services/passwordService.js';
import { PUBLIC_DIR } from '../src/paths.js';

// Integration tests for POST /api/qa-records (PLAN F2): one record per Task
// ID, owner taken from the session, the D3 summary shape validated by the
// server (16 KB cap), and 409 on a duplicate ("no se puede guardar otro
// encima"). Real database and real HTTP server.
// Only TEST_DB_* — never DB_* (L10); skips without them.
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

test('WOMS/PA task link is exposed only in the QA Shadow shape', () => {
  const record = {
    id: 'record-id',
    task_id: 'D-174735',
    owner_id: 'owner-id',
    page_url: 'https://example.com/inventory/',
    woms_task_link: 'https://woms.example.com/tasks/D-174735',
    summary: summaryFixture(),
  };

  assert.equal(Object.hasOwn(toQaRecordShape(record), 'womsTaskLink'), false);
  assert.equal(toShadowShape(record).womsTaskLink, record.woms_task_link);
});

const APP_ORIGIN = 'http://localhost:4000';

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
    // qa_records.owner_id REFERENCES users (RESTRICT): wipe children first so
    // the next test file starts from an empty table (FK-safe order).
    await pool.execute('DELETE FROM user_sessions');
    await pool.execute('DELETE FROM login_attempts');
    await pool.execute('DELETE FROM qa_records');
    await pool.execute('DELETE FROM users WHERE created_by IS NOT NULL');
    await pool.execute('DELETE FROM users');
    await pool.end();
  });
  await pool.execute('DELETE FROM user_sessions');
  await pool.execute('DELETE FROM login_attempts');
  await pool.execute('DELETE FROM qa_records');
  await pool.execute('DELETE FROM users WHERE created_by IS NOT NULL');
  await pool.execute('DELETE FROM users');
  return { base: `http://127.0.0.1:${server.address().port}`, pool };
}

async function seedUser(pool, { email, password, fullName = 'Seed User', role = 'qa_engineer' } = {}) {
  const id = randomUUID();
  await userRepository.create(pool, {
    id,
    email,
    fullName,
    role,
    passwordHash: await hashPassword(password),
    mustChangePassword: false,
    isActive: true,
    createdBy: null,
  });
  return id;
}

function request(base, method, path, body, headers = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      Origin: APP_ORIGIN,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function sessionCookie(response) {
  const raw = response.headers.get('set-cookie') ?? '';
  const match = /qa_session=([^;]*)/.exec(raw);
  return match ? match[1] : null;
}

function cookieHeader(token) {
  return { Cookie: `qa_session=${token}` };
}

async function loginAs(base, email, password) {
  const response = await request(base, 'POST', '/api/auth/login', { email, password });
  assert.equal(response.status, 200);
  return sessionCookie(response);
}

const ENGINEER_EMAIL = 'engineer@example.com';
const ENGINEER_PASSWORD = 'engineer password 123';

// The D3 summary of PLAN F1, verbatim from the plan.
function summaryFixture() {
  return {
    version: 1,
    ranAt: '2026-11-07T14:03:00Z',
    checks: {
      h1: { status: 'fail', total: 2, failed: 1, items: ['Found 2 H1 tags'] },
      linkStatus: {
        status: 'fail',
        total: 120,
        failed: 2,
        items: [{ url: 'https://example.com/old-page', code: 404 }],
      },
      linksAdded: { status: 'pass', total: 8, failed: 0 },
      textDesktop: { status: 'fail', total: 54, failed: 1, items: ['Missing: "Schedule service…"'] },
      textMobile: { status: 'pass', total: 54, failed: 0 },
      images: { status: 'pass', total: 12, failed: 0 },
      anchors: { status: 'not_run' },
    },
  };
}

function saveBody(overrides = {}) {
  return {
    taskId: 'D-174735',
    pageUrl: 'https://example.com/inventory/',
    womsTaskLink: 'https://woms.example.com/tasks/D-174735',
    note: 'Special spec: keep the CTA above the fold.',
    summary: summaryFixture(),
    ...overrides,
  };
}

async function seedAndLogin(t) {
  const { base, pool } = await startApp(t);
  const ownerId = await seedUser(pool, {
    email: ENGINEER_EMAIL,
    password: ENGINEER_PASSWORD,
    fullName: 'QA Engineer',
  });
  const cookie = await loginAs(base, ENGINEER_EMAIL, ENGINEER_PASSWORD);
  return { base, pool, ownerId, cookie };
}

// A second signed-in user in the same app instance (F3: two engineers must
// never see or edit each other's records).
async function seedExtraUser(base, pool, { email, password, fullName, role = 'qa_engineer' } = {}) {
  const id = await seedUser(pool, { email, password, fullName, role });
  const cookie = await loginAs(base, email, password);
  return { id, cookie };
}

// D13: the month is cut in Bolivia time (America/La_Paz, UTC-4, no DST).
// Mirrors the service: the local month starts at 04:00 UTC on day 1 and the
// window is [from, to).
function boliviaMonthRange(now = new Date()) {
  const local = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  return {
    from: new Date(Date.UTC(year, month, 1, 4)),
    to: new Date(Date.UTC(year, month + 1, 1, 4)),
  };
}

test('POST /api/qa-records requires a session', { skip: skipReason }, async (t) => {
  const { base } = await startApp(t);

  const response = await request(base, 'POST', '/api/qa-records', saveBody());

  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthenticated');
});

test('saving a QA stores one record owned by the session user (D3, D12)', { skip: skipReason }, async (t) => {
  const { base, pool, ownerId, cookie } = await seedAndLogin(t);

  const response = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));

  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.record.taskId, 'D-174735');
  assert.equal(body.record.ownerId, ownerId);
  assert.equal(body.record.pageUrl, 'https://example.com/inventory/');
  assert.equal(Object.hasOwn(body.record, 'womsTaskLink'), false);
  assert.equal(body.record.note, 'Special spec: keep the CTA above the fold.');
  assert.deepEqual(body.record.summary, summaryFixture());

  const stored = await qaRecordRepository.findByTaskId(pool, 'D-174735');
  assert.equal(stored.owner_id, ownerId);
  assert.equal(stored.woms_task_link, 'https://woms.example.com/tasks/D-174735');
  assert.equal(stored.note_for_shadow, 'Special spec: keep the CTA above the fold.');
  assert.deepEqual(stored.summary, summaryFixture());
  // Review fields stay empty until a QA Shadow closes the record (F5).
  assert.equal(stored.reviewer_id, null);
  assert.equal(stored.qa_status, null);
  assert.equal(stored.checklist, null);
  assert.equal(stored.critical_count, 0);
  assert.deepEqual(stored.bugs, []);
});

test('WOMS/PA task link is optional and stored only as an HTTP URL', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const response = await request(
    base,
    'POST',
    '/api/qa-records',
    saveBody({ taskId: 'D-174736', womsTaskLink: '  ' }),
    cookieHeader(cookie)
  );

  assert.equal(response.status, 201);
  assert.equal(Object.hasOwn((await response.json()).record, 'womsTaskLink'), false);
  assert.equal((await qaRecordRepository.findByTaskId(pool, 'D-174736')).woms_task_link, null);

  const invalid = await request(
    base,
    'POST',
    '/api/qa-records',
    saveBody({ taskId: 'D-174737', womsTaskLink: 'javascript:alert(1)' }),
    cookieHeader(cookie)
  );
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'validation_error');
});

test('a second save with the same Task ID answers 409 and leaves the first intact', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);

  const first = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  assert.equal(first.status, 201);

  const second = await request(
    base,
    'POST',
    '/api/qa-records',
    saveBody({ note: 'Overwritten?', summary: { version: 1, checks: {} } }),
    cookieHeader(cookie)
  );
  assert.equal(second.status, 409);
  assert.equal((await second.json()).error, 'task_id_exists');

  const stored = await qaRecordRepository.findByTaskId(pool, 'D-174735');
  assert.equal(stored.note_for_shadow, 'Special spec: keep the CTA above the fold.');
  assert.deepEqual(stored.summary, summaryFixture());
  assert.equal((await qaRecordRepository.list(pool)).length, 1);
});

test('D and MS Task IDs are accepted and normalized to uppercase', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);

  const response = await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'd-174735' }), cookieHeader(cookie));

  assert.equal(response.status, 201);
  assert.equal((await response.json()).record.taskId, 'D-174735');
  assert.equal((await qaRecordRepository.findByTaskId(pool, 'D-174735')).task_id, 'D-174735');

  const msResponse = await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'ms123434543' }), cookieHeader(cookie));
  assert.equal(msResponse.status, 201);
  assert.equal((await msResponse.json()).record.taskId, 'MS123434543');
  assert.equal((await qaRecordRepository.findByTaskId(pool, 'MS123434543')).task_id, 'MS123434543');
});

test('invalid Task IDs are rejected with 400', { skip: skipReason }, async (t) => {
  const { base, cookie } = await seedAndLogin(t);
  const invalid = ['174735', 'D174735', 'D-', '-1', 'D-174735abc', 'D-17.4735', 'DA-174735', 'MS', 'MS-123', 'MS123abc', '   ', 42, null];

  for (const taskId of invalid) {
    const response = await request(base, 'POST', '/api/qa-records', saveBody({ taskId }), cookieHeader(cookie));
    assert.equal(response.status, 400, `taskId ${JSON.stringify(taskId)} must be rejected`);
    assert.equal((await response.json()).error, 'validation_error', `taskId ${JSON.stringify(taskId)}`);
  }
});

test('the server validates the D3 summary shape', { skip: skipReason }, async (t) => {
  const { base, cookie } = await seedAndLogin(t);
  const badSummaries = [
    undefined,
    null,
    'not-an-object',
    { version: 1 },
    { version: 1, checks: [] },
    { version: 1, checks: { h1: { status: 'oops' } } },
    { version: 1, checks: { h1: { status: 'fail', total: -1, failed: 0 } } },
    { version: 1, checks: { h1: { status: 'fail', total: '2', failed: 0 } } },
    { version: 1, checks: { h1: { status: 'fail', total: 2, failed: 1, items: 'Found 2 H1 tags' } } },
    // 20 items per check is the cap (D3).
    { version: 1, checks: { h1: { status: 'fail', total: 21, failed: 21, items: Array(21).fill('x') } } },
    // 200 characters per item is the cap (D3).
    { version: 1, checks: { h1: { status: 'fail', total: 1, failed: 1, items: ['x'.repeat(201)] } } },
    // D32: `result` is one line of at most 200 characters.
    { version: 1, checks: { h1: { status: 'fail', result: 42 } } },
    { version: 1, checks: { h1: { status: 'fail', result: 'x'.repeat(201) } } },
    // D32: `found` follows the same caps as `items`.
    { version: 1, checks: { h1: { status: 'pass', found: 'H1: Home' } } },
    { version: 1, checks: { h1: { status: 'pass', found: Array(21).fill('H1: x') } } },
    { version: 1, checks: { h1: { status: 'pass', found: ['x'.repeat(201)] } } },
  ];

  for (const summary of badSummaries) {
    const response = await request(base, 'POST', '/api/qa-records', saveBody({ summary }), cookieHeader(cookie));
    assert.equal(response.status, 400, `summary ${JSON.stringify(summary)} must be rejected`);
    assert.equal((await response.json()).error, 'validation_error');
  }
});

test('the readable summary keeps each check result, what it found and every finding (D32)', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const summary = {
    version: 1,
    ranAt: '2026-11-10T14:03:00Z',
    checks: {
      h1: {
        status: 'fail',
        result: 'There are 2 visible H1s (expected: 1)',
        total: 2,
        failed: 1,
        found: ['H1: Home', 'H1: Service'],
        items: [
          { bugId: 'FAIL-10', device: 'D', text: 'H1: Home' },
          { bugId: 'FAIL-10', device: 'D', text: 'H1: Service' },
        ],
      },
      linkStatus: {
        status: 'fail',
        result: '1 of 21 links failed (1 not returning 200)',
        total: 21,
        failed: 1,
        items: [{ bugId: 'FAIL-06', device: 'D', text: '404 "Old page" https://dealer.example/old-page' }],
      },
    },
  };

  const response = await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-147856', summary }), cookieHeader(cookie));

  assert.equal(response.status, 201);
  assert.deepEqual((await response.json()).record.summary, summary);
  assert.deepEqual((await qaRecordRepository.findByTaskId(pool, 'D-147856')).summary, summary);
});

test('a summary over 16 KB is rejected with 400 (D3)', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const long = 'x'.repeat(200);
  const checks = {};
  for (const name of ['h1', 'linkStatus', 'linksAdded', 'textDesktop', 'textMobile', 'images', 'anchors']) {
    checks[name] = { status: 'fail', total: 20, failed: 20, items: Array(20).fill(long) };
  }
  const big = { version: 1, ranAt: '2026-11-07T14:03:00Z', checks };
  assert.ok(JSON.stringify(big).length > 16 * 1024, 'fixture must exceed the cap');

  const response = await request(base, 'POST', '/api/qa-records', saveBody({ summary: big }), cookieHeader(cookie));

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'validation_error');
  assert.equal(await qaRecordRepository.findByTaskId(pool, 'D-174735'), null);
});

test('unknown fields and a missing pageUrl are rejected with 400', { skip: skipReason }, async (t) => {
  const { base, cookie } = await seedAndLogin(t);

  const unknown = await request(
    base,
    'POST',
    '/api/qa-records',
    saveBody({ reviewer: 'someone' }),
    cookieHeader(cookie)
  );
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, 'validation_error');

  const noUrl = await request(base, 'POST', '/api/qa-records', saveBody({ pageUrl: '' }), cookieHeader(cookie));
  assert.equal(noUrl.status, 400);
  assert.equal((await noUrl.json()).error, 'validation_error');

  // The URL is rendered as a link (F3 and later the Shadow/Admin views):
  // only http(s) is accepted, so a javascript: URL can never be stored.
  for (const pageUrl of ['javascript:alert(1)', 'data:text/html,x', 'not a url', 'ftp://example.com/']) {
    const bad = await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-200001', pageUrl }), cookieHeader(cookie));
    assert.equal(bad.status, 400, `pageUrl ${pageUrl} must be rejected`);
    assert.equal((await bad.json()).error, 'validation_error');
  }

  // An empty note is allowed and stored as NULL (D12 says it is optional).
  const noNote = await request(
    base,
    'POST',
    '/api/qa-records',
    saveBody({ taskId: 'D-100001', note: '' }),
    cookieHeader(cookie)
  );
  assert.equal(noNote.status, 201);
  assert.equal((await noNote.json()).record.note, null);
});

// F2 acceptance: the record is created only by pressing the button, never by
// running the tool — so index.html must post to the endpoint from exactly
// one place, the save handler behind the "Save QA" button.
test('index.html saves only through the Save QA button', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

  assert.match(html, /id="save-task-id"/);
  assert.match(html, /id="save-qa-note"/);
  assert.match(html, /id="save-woms-task-link"/);
  assert.match(html, /WOMS\/PA Task Link/);
  assert.match(html, /womsTaskLink: womsTaskLinkInput\.value/);
  assert.match(html, /id="save-qa-button"/);
  assert.match(html, /onclick="saveQaRecord\(\)"/);
  assert.match(html, /Save QA/);
  // Nothing to save before an analysis ran: the button ships disabled.
  assert.match(html, /<button[^>]*id="save-qa-button"[^>]*\bdisabled\b/);
  assert.match(html, /function updateSaveButton/);

  const posts = html.match(/fetch\("\/api\/qa-records"/g) ?? [];
  assert.equal(posts.length, 1, 'only saveQaRecord may POST to /api/qa-records');
  assert.match(html, /async function saveQaRecord/);
  assert.match(html, /id="save-qa-links-reminder"/);
  assert.match(html, /Remember to add the links from the Links section in WOMS\/PA before saving this QA\./);
  assert.equal((html.match(/confirmAnalysisStart/g) ?? []).length, 0);
  assert.equal((html.match(/confirmQaLinksBeforeSave/g) ?? []).length, 2);
  const saveHandlerStart = html.indexOf('async function saveQaRecord()');
  const saveHandlerEnd = html.indexOf('function countQaFailureFindings()', saveHandlerStart);
  assert.ok(saveHandlerStart >= 0 && saveHandlerEnd > saveHandlerStart);
  assert.match(html.slice(saveHandlerStart, saveHandlerEnd), /await confirmQaLinksBeforeSave\(\)/);
});

// ---------------------------------------------------------------------
// F3: the QA Engineer's own list ("Mis QA") and the Task ID correction.
// ---------------------------------------------------------------------

test('GET /api/qa-records/mine requires a session', { skip: skipReason }, async (t) => {
  const { base } = await startApp(t);

  const response = await request(base, 'GET', '/api/qa-records/mine');

  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthenticated');
});

test('mine lists only this user\'s records of the current month, cut in Bolivia time (D13)', { skip: skipReason }, async (t) => {
  const { base, pool, ownerId, cookie } = await seedAndLogin(t);

  await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-174735' }), cookieHeader(cookie));
  await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-147856' }), cookieHeader(cookie));

  // Another user's record must never show up.
  const other = await seedExtraUser(base, pool, {
    email: 'other-engineer@example.com',
    password: 'other engineer password 1',
    fullName: 'Other Engineer',
  });
  await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-100001' }), cookieHeader(other.cookie));

  // Month boundaries in Bolivia time: exactly at the first instant of the
  // month (inclusive) and one millisecond before it (previous month).
  const { from } = boliviaMonthRange();
  await qaRecordRepository.insert(pool, {
    id: randomUUID(),
    taskId: 'D-300001',
    ownerId,
    pageUrl: 'https://example.com/on-boundary/',
    summary: { version: 1, checks: {} },
    now: from,
  });
  await qaRecordRepository.insert(pool, {
    id: randomUUID(),
    taskId: 'D-300002',
    ownerId,
    pageUrl: 'https://example.com/previous-month/',
    summary: { version: 1, checks: {} },
    now: new Date(from.getTime() - 1),
  });

  const response = await request(base, 'GET', '/api/qa-records/mine', undefined, cookieHeader(cookie));

  assert.equal(response.status, 200);
  const body = await response.json();
  const taskIds = body.records.map((record) => record.taskId).sort();
  assert.deepEqual(taskIds, ['D-147856', 'D-174735', 'D-300001']);
  assert.ok(!taskIds.includes('D-100001'), 'another user\'s record must not appear');
  assert.ok(!taskIds.includes('D-300002'), 'records from the previous month must not appear');
  for (const record of body.records) {
    assert.equal(record.ownerId, ownerId);
    assert.ok(record.pageUrl);
    assert.ok(record.createdAt);
    assert.ok('closedAt' in record, 'the list must tell whether the QA is closed');
  }
});

test('the owner can correct the Task ID with PATCH (spec step 4)', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const created = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  const { id } = (await created.json()).record;

  const patched = await request(
    base,
    'PATCH',
    `/api/qa-records/${id}`,
    { taskId: 'd-999001' },
    cookieHeader(cookie)
  );

  assert.equal(patched.status, 200);
  const body = await patched.json();
  assert.equal(body.record.taskId, 'D-999001');
  assert.equal(await qaRecordRepository.findByTaskId(pool, 'D-174735'), null);
  const stored = await qaRecordRepository.findByTaskId(pool, 'D-999001');
  assert.equal(stored.id, id);
  // Only the Task ID moves: the note and the summary stay untouched (D12).
  assert.equal(stored.note_for_shadow, 'Special spec: keep the CTA above the fold.');
  assert.deepEqual(stored.summary, summaryFixture());

  // Sending the same value again is a no-op, not a 409 against itself.
  const again = await request(base, 'PATCH', `/api/qa-records/${id}`, { taskId: 'D-999001' }, cookieHeader(cookie));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).record.taskId, 'D-999001');
});

test('PATCH rejects a malformed Task ID and unknown fields with 400', { skip: skipReason }, async (t) => {
  const { base, cookie } = await seedAndLogin(t);
  const created = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  const { id } = (await created.json()).record;

  const invalid = ['174735', 'D174735', 'DA-174735', '   ', 42, null, undefined];
  for (const taskId of invalid) {
    const body = taskId === undefined ? {} : { taskId };
    const response = await request(base, 'PATCH', `/api/qa-records/${id}`, body, cookieHeader(cookie));
    assert.equal(response.status, 400, `taskId ${JSON.stringify(taskId)} must be rejected`);
    assert.equal((await response.json()).error, 'validation_error');
  }

  // Only the Task ID can be edited (D12: the note and the summary are not).
  const unknown = await request(
    base,
    'PATCH',
    `/api/qa-records/${id}`,
    { taskId: 'D-999001', note: 'changed' },
    cookieHeader(cookie)
  );
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, 'validation_error');
});

test('nobody can edit a record that is not theirs (404, unchanged)', { skip: skipReason }, async (t) => {
  const { base, pool, ownerId, cookie } = await seedAndLogin(t);
  const created = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  const { id } = (await created.json()).record;

  const other = await seedExtraUser(base, pool, {
    email: 'other-engineer@example.com',
    password: 'other engineer password 1',
    fullName: 'Other Engineer',
  });
  const response = await request(
    base,
    'PATCH',
    `/api/qa-records/${id}`,
    { taskId: 'D-424242' },
    cookieHeader(other.cookie)
  );

  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'not_found');
  const stored = await qaRecordRepository.findByTaskId(pool, 'D-174735');
  assert.equal(stored.owner_id, ownerId);
  assert.equal(stored.task_id, 'D-174735');

  // An id nobody owns answers the same way (no existence leak).
  const missing = await request(
    base,
    'PATCH',
    `/api/qa-records/${randomUUID()}`,
    { taskId: 'D-424242' },
    cookieHeader(cookie)
  );
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');
});

test('PATCH to a Task ID that already exists answers 409 and changes nothing', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-174735' }), cookieHeader(cookie));
  const taken = await request(base, 'POST', '/api/qa-records', saveBody({ taskId: 'D-147856' }), cookieHeader(cookie));
  const { id } = (await taken.json()).record;

  const response = await request(
    base,
    'PATCH',
    `/api/qa-records/${id}`,
    { taskId: 'D-174735' },
    cookieHeader(cookie)
  );

  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'task_id_exists');
  assert.equal((await qaRecordRepository.findByTaskId(pool, 'D-147856')).task_id, 'D-147856');
  assert.equal((await qaRecordRepository.findByTaskId(pool, 'D-174735')).task_id, 'D-174735');
});

test('a closed record cannot be edited (409, unchanged)', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const created = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  const { id } = (await created.json()).record;

  // F5 closes the record; until then this column is NULL (migration 004).
  await pool.execute('UPDATE qa_records SET closed_at = UTC_TIMESTAMP(3), closed_by = owner_id WHERE id = ?', [id]);

  const response = await request(
    base,
    'PATCH',
    `/api/qa-records/${id}`,
    { taskId: 'D-999001' },
    cookieHeader(cookie)
  );

  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'record_closed');
  const stored = await qaRecordRepository.findByTaskId(pool, 'D-174735');
  assert.equal(stored.task_id, 'D-174735');
  assert.ok(stored.closed_at);
});

// F3 screen: the link from the tool's top bar and the Task ID editor.
test('the Mis QA screen exists, is linked from index.html and edits the Task ID', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'my-qa.html'), 'utf8');

  assert.match(html, /id="mq-error"/);
  assert.match(html, /id="mq-success"/);
  assert.match(html, /id="mq-records"/);
  assert.match(html, /id="mq-empty"/);
  assert.match(html, /src="my-qa\.js"/);
  assert.match(html, /src="auth-bar\.js"/);

  const js = fs.readFileSync(path.join(PUBLIC_DIR, 'my-qa.js'), 'utf8');
  assert.match(js, /fetch\("\/api\/qa-records\/mine"\)/);
  assert.match(js, /method: "PATCH"/);

  const index = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.match(index, /href="\/my-qa\.html"/);
});

// D33: the "Ver" button of "Mis QA" shows the summary the list already
// carries — every section's `result` and its findings as
// `bugId · type · severity · device · text` — plus the note for the Shadow.
// No Shadow review and no PDF here (F6). Everything is rendered with
// textContent, so no data ever reaches innerHTML.
test('the Ver button shows the summary by section and the note, without innerHTML', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'my-qa.html'), 'utf8');
  assert.match(html, /id="mq-view-dialog"/);
  assert.match(html, /id="mq-view-title"/);
  assert.match(html, /id="mq-view-url"/);
  assert.match(html, /id="mq-view-note"/);
  assert.match(html, /id="mq-view-sections"/);

  const js = fs.readFileSync(path.join(PUBLIC_DIR, 'my-qa.js'), 'utf8');
  assert.match(js, /actionButton\('View', 'ver'\)/);
  assert.match(js, /dataset\.action === 'ver'/);
  assert.match(js, /record\.summary/);
  assert.match(js, /record\.note/);
  // Findings are drawn by the shared renderer (qa-view.js), loaded first:
  // chips for bugId, severity and device plus the text (D33).
  assert.match(html, /src="qa-view\.js"[\s\S]*src="my-qa\.js"/);
  assert.match(js, /QaView\.findingContent/);
  const view = fs.readFileSync(path.join(PUBLIC_DIR, 'qa-view.js'), 'utf8');
  for (const field of ['bugId', 'severity', 'device', 'text']) {
    assert.ok(view.includes(`item.${field}`), `qa-view.js must render item.${field}`);
  }
  assert.doesNotMatch(view, /innerHTML|insertAdjacentHTML|outerHTML/);
  // Escaping rule: the data is never injected as HTML.
  assert.doesNotMatch(js, /innerHTML/);
  assert.doesNotMatch(js, /insertAdjacentHTML/);
  assert.doesNotMatch(js, /outerHTML/);
});

// ---------------------------------------------------------------------
// F6: the owner's own detail (GET /:id). The review fields reach the
// owner only once the QA is closed (D2, D10, D33) — never before, even
// when a Shadow already took it and is writing on it.
// ---------------------------------------------------------------------

const SHADOW_EMAIL = 'shadow@example.com';
const SHADOW_PASSWORD = 'shadow password 1';

// The manual checklist of PLAN F0 (D19/D24), mirrored here exactly like in
// qaRecordsShadow.test.js: the tests pin the list the server enforces.
const MANUAL_ITEMS = [
  'OPP-01', 'OPP-02', 'FAIL-01', 'FAIL-11', 'FAIL-12', 'FAIL-13',
  'FAIL-14', 'FAIL-15', 'FAIL-16', 'FAIL-17', 'CRIT-02', 'CRIT-03',
];

function fullChecklist(value = 'passed') {
  return Object.fromEntries(MANUAL_ITEMS.map((id) => [id, value]));
}

async function seedShadow(base, pool) {
  return seedExtraUser(base, pool, {
    email: SHADOW_EMAIL,
    password: SHADOW_PASSWORD,
    fullName: 'QA Shadow',
    role: 'qa_shadow',
  });
}

// The F5 flow exactly as the Shadow screen runs it: take, then act.
async function takeQa(base, id, shadowCookie) {
  const response = await request(base, 'POST', `/api/qa-records/${id}/take`, undefined, cookieHeader(shadowCookie));
  assert.equal(response.status, 200, `take: ${await response.clone().text()}`);
}

// A summary whose only finding carries a BUGS.md id, so the Shadow can
// mark it N/A (D26) when closing.
function closableSummary() {
  return {
    version: 1,
    ranAt: '2026-11-25T14:03:00Z',
    checks: {
      linkStatus: {
        status: 'fail',
        result: '1 of 21 links failed (1 not returning 200)',
        total: 21,
        failed: 1,
        items: [{ bugId: 'FAIL-06', device: 'D', text: '404 https://example.com/old-page' }],
      },
      images: { status: 'pass', total: 12, failed: 0 },
    },
  };
}

test('GET /api/qa-records/:id requires a session', { skip: skipReason }, async (t) => {
  const { base } = await startApp(t);

  const response = await request(base, 'GET', `/api/qa-records/${randomUUID()}`);

  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'unauthenticated');
});

test('GET /api/qa-records/:id answers 404 for a record that is not yours (F6)', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const created = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  const { id } = (await created.json()).record;

  const other = await seedExtraUser(base, pool, {
    email: 'other-engineer@example.com',
    password: 'other engineer password 1',
    fullName: 'Other Engineer',
  });
  const foreign = await request(base, 'GET', `/api/qa-records/${id}`, undefined, cookieHeader(other.cookie));
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).error, 'not_found');

  // An id nobody owns answers the same way (no existence leak).
  const missing = await request(base, 'GET', `/api/qa-records/${randomUUID()}`, undefined, cookieHeader(cookie));
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');
});

test('while the QA is open the owner never sees the review, even taken by a Shadow (D10)', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const created = await request(base, 'POST', '/api/qa-records', saveBody(), cookieHeader(cookie));
  const { id } = (await created.json()).record;
  const shadow = await seedShadow(base, pool);

  // The Shadow takes it and writes a draft: checklist, status and comment
  // are really stored, so the owner's answer is what withholds them.
  await takeQa(base, id, shadow.cookie);
  const progress = await request(
    base,
    'PATCH',
    `/api/qa-records/${id}/review`,
    { checklist: { 'OPP-01': 'passed' }, qaStatus: 'In review', qaComment: 'Looking into it.' },
    cookieHeader(shadow.cookie)
  );
  assert.equal(progress.status, 200, `review: ${await progress.clone().text()}`);

  const [[stored]] = await pool.execute(
    'SELECT checklist, qa_status, qa_comment FROM qa_records WHERE id = ?',
    [id]
  );
  assert.ok(stored.checklist, 'the draft must really be on disk');
  assert.equal(stored.qa_status, 'In review');
  assert.equal(stored.qa_comment, 'Looking into it.');

  const detail = await request(base, 'GET', `/api/qa-records/${id}`, undefined, cookieHeader(cookie));
  assert.equal(detail.status, 200);
  const record = (await detail.json()).record;
  assert.equal(record.taskId, 'D-174735');
  assert.equal(record.closedAt, null);
  assert.ok(!('checklist' in record), 'no checklist while the QA is open');
  assert.ok(!('qaStatus' in record), 'no status while the QA is open');
  assert.ok(!('qaComment' in record), 'no comment while the QA is open');

  // The list stays exactly as F3 built it (no review fields at all).
  const mine = await request(base, 'GET', '/api/qa-records/mine', undefined, cookieHeader(cookie));
  const row = (await mine.json()).records.find((entry) => entry.id === id);
  assert.ok(!('checklist' in row));
  assert.ok(!('qaStatus' in row));
  assert.ok(!('qaComment' in row));
});

test('a closed QA gives the owner the status, the comment, the checklist and the N/A marks', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const created = await request(
    base,
    'POST',
    '/api/qa-records',
    saveBody({ taskId: 'D-555001', summary: closableSummary() }),
    cookieHeader(cookie)
  );
  assert.equal(created.status, 201, `save: ${await created.clone().text()}`);
  const { id } = (await created.json()).record;
  const shadow = await seedShadow(base, pool);

  await takeQa(base, id, shadow.cookie);
  const closed = await request(
    base,
    'POST',
    `/api/qa-records/${id}/close`,
    {
      // D24: the whole manual checklist; FAIL-01 as a bug (D21/D20).
      checklist: { ...fullChecklist(), 'FAIL-01': 'bug' },
      bugDevices: { 'FAIL-01': 'D' },
      // D26: the tool finding is dismissed with an explanation (D27).
      naFindings: { 'linkStatus#0': 'Page was retired before the QA.' },
    },
    cookieHeader(shadow.cookie)
  );
  assert.equal(closed.status, 200, `close: ${await closed.clone().text()}`);

  const detail = await request(base, 'GET', `/api/qa-records/${id}`, undefined, cookieHeader(cookie));
  assert.equal(detail.status, 200);
  const record = (await detail.json()).record;
  assert.ok(record.closedAt, 'the record must read as closed');
  assert.equal(record.qaStatus, 'Failed'); // one bug: its own severity (D21)
  assert.equal(record.qaComment, 'D / Styling / Failed / Cropped images'); // D20
  assert.equal(record.checklist['FAIL-01'], 'bug');
  assert.equal(record.checklist['OPP-02'], 'passed');
  assert.equal(record.checklist._na['linkStatus#0'], 'Page was retired before the QA.');
  // The item names come from the server's BUGS.md catalog (D7).
  assert.equal(record.checklistNames['FAIL-01'], 'Cropped images');
  assert.equal(record.checklistNames['OPP-01'], 'Margins and paddings');

  // table-updates F2: /mine carries the status and the comment of a
  // CLOSED QA for the standard columns, but never the checklist.
  const mine = await request(base, 'GET', '/api/qa-records/mine', undefined, cookieHeader(cookie));
  const row = (await mine.json()).records.find((entry) => entry.id === id);
  assert.ok(!('checklist' in row));
  assert.equal(row.qaStatus, 'Failed');
  assert.equal(row.qaComment, 'D / Styling / Failed / Cropped images');
});

// F6 screen: the "Ver" dialog of "Mis QA" gains the review and the PDF,
// both gated on closedAt, and the PDF is built from the dialog itself.
// Everything the user reads goes through textContent (no innerHTML).
test('the Mis QA dialog carries the closed review and the PDF button (F6)', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'my-qa.html'), 'utf8');
  assert.match(html, /id="mq-view-body"/);
  assert.match(html, /id="mq-view-review"/);
  assert.match(html, /id="mq-view-status"/);
  assert.match(html, /id="mq-view-comment"/);
  assert.match(html, /id="mq-view-checklist"/);
  assert.match(html, /id="mq-view-pdf"/);
  // The same cdnjs html2pdf bundle index.html already loads.
  assert.match(html, /cdnjs\.cloudflare\.com\/ajax\/libs\/html2pdf\.js\/0\.10\.1\/html2pdf\.bundle\.min\.js/);

  const js = fs.readFileSync(path.join(PUBLIC_DIR, 'my-qa.js'), 'utf8');
  // The detail endpoint is where the review comes from (D10): a plain GET
  // of the record the row points at — never a field of the list response.
  assert.match(js, /await fetch\(`\/api\/qa-records\/\$\{id\}`\)/);
  assert.match(js, /closedAt/);
  assert.match(js, /html2pdf/);
  assert.match(js, /cloneNode/);
  // The checklist and the N/A marks come from the shared renderer.
  assert.match(js, /QaView\.checklistList/);
  assert.match(js, /QaView\.naMark/);
  // Navigation is untouched: the same "Ver" action on every row.
  assert.match(js, /actionButton\('View', 'ver'\)/);
  assert.match(js, /dataset\.action === 'ver'/);
  assert.doesNotMatch(js, /innerHTML/);
  assert.doesNotMatch(js, /insertAdjacentHTML/);
  assert.doesNotMatch(js, /outerHTML/);

  const view = fs.readFileSync(path.join(PUBLIC_DIR, 'qa-view.js'), 'utf8');
  assert.match(view, /_na/);
  assert.doesNotMatch(view, /innerHTML|insertAdjacentHTML|outerHTML/);
});

// The tool paints some H1 results orange (only an sr-only H1, or an H1
// that differs from the sr-only one): a warning, not a failure. The summary
// keeps that as `warn` so every view shows it orange, never as Failed.
test('the summary accepts a warn status for checks the tool shows in orange', { skip: skipReason }, async (t) => {
  const { base, pool, cookie } = await seedAndLogin(t);
  const summary = summaryFixture();
  summary.checks.h1 = {
    status: 'warn',
    result: 'No visible H1 found, only sr-only H1 is present',
    items: [{ bugId: null, device: 'D', text: 'Only sr-only H1: New Ford Maverick' }],
  };

  const response = await request(
    base, 'POST', '/api/qa-records',
    saveBody({ taskId: 'D-400001', summary }),
    cookieHeader(cookie)
  );

  assert.equal(response.status, 201);
  const stored = await qaRecordRepository.findByTaskId(pool, 'D-400001');
  assert.equal(stored.summary.checks.h1.status, 'warn');
});
