// table-updates F1/R5 — QA Fix Comment. Only the owner of a QA writes it,
// only after the QA Shadow closed the QA, by marking each stored error FIXED
// or N/A; they may edit it again while it stays closed. Shadow and Admin read it (read-only) in their lists.
//
// Real database and real HTTP server. Only TEST_DB_* — never DB_*; skips
// without them.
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
import { currentBoliviaMonth } from '../src/services/qaExportService.js';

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
const PASSWORD = 'fix comment test password 1';

async function clean(pool) {
  await pool.execute('DELETE FROM qa_purge_log');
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

function call(base, method, path, cookie, body, origin = APP_ORIGIN) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: `qa_session=${cookie}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function seedRecord(pool, { taskId, ownerId, closedBy = null, bugs = [] }) {
  const id = randomUUID();
  await qaRecordRepository.insert(pool, {
    id,
    taskId,
    ownerId,
    pageUrl: 'https://example.com/landing/',
    summary: { version: 1, checks: {} },
  });
  if (closedBy) {
    await qaRecordRepository.takeRecord(pool, { id, reviewerId: closedBy });
    await qaRecordRepository.closeRecord(pool, {
      id,
      reviewerId: closedBy,
      checklist: {},
      qaStatus: bugs.length > 0 ? 'Critical (1), Failed (1)' : 'Passed',
      qaComment: 'Looks good',
      criticalCount: 0,
      failedCount: 0,
      opportunityCount: 0,
    });
    if (bugs.length > 0) await qaRecordRepository.insertBugs(pool, id, bugs);
  }
  return id;
}

async function storedFixComment(pool, id) {
  const [[row]] = await pool.execute('SELECT qa_fix_comment, updated_at FROM qa_records WHERE id = ?', [id]);
  return row;
}

// The qa_record_bugs row ids of a record, in their stored order.
async function bugRowIds(pool, recordId) {
  const [rows] = await pool.execute('SELECT id FROM qa_record_bugs WHERE record_id = ? ORDER BY id', [recordId]);
  return rows.map((row) => Number(row.id));
}

const CLOSED_BUGS = [
  { bugId: 'FAIL-01', source: 'manual', device: 'D', type: 'Styling', severity: 'Failed', description: 'Cropped images' },
  { bugId: 'CRIT-02', source: 'manual', device: 'M', type: 'Copy', severity: 'Critical', description: 'Wrong copy' },
];

async function seedScenario(pool) {
  const ownerId = await seedUser(pool, { email: 'fix-owner@example.com', fullName: 'Fix Owner', role: 'qa_engineer' });
  await seedUser(pool, { email: 'fix-other@example.com', fullName: 'Fix Other', role: 'qa_engineer' });
  const shadowId = await seedUser(pool, { email: 'fix-shadow@example.com', fullName: 'Fix Shadow', role: 'qa_shadow' });
  await seedUser(pool, { email: 'fix-admin@example.com', fullName: 'Fix Admin', role: 'admin' });
  const closedId = await seedRecord(pool, { taskId: 'FIX-CLOSED', ownerId, closedBy: shadowId, bugs: CLOSED_BUGS });
  const passedId = await seedRecord(pool, { taskId: 'FIX-PASSED', ownerId, closedBy: shadowId });
  const openId = await seedRecord(pool, { taskId: 'FIX-OPEN', ownerId });
  const [fail01, crit02] = await bugRowIds(pool, closedId);
  return { ownerId, shadowId, closedId, passedId, openId, fail01, crit02 };
}

function patchFix(base, id, cookie, body, origin) {
  return call(base, 'PATCH', `/api/qa-records/${id}/fix-comment`, cookie, body, origin);
}

// table-updates R5: the errors come from the QA's stored bugs, one item per bug.
test('a closed QA lists its errors to fix; an open one does not', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId, openId, passedId, fail01, crit02 } = await seedScenario(pool);
  const owner = await loginAs(base, 'fix-owner@example.com');

  const detail = await (await call(base, 'GET', `/api/qa-records/${closedId}`, owner)).json();
  assert.deepEqual(detail.record.fixItems, [
    { id: fail01, bugId: 'FAIL-01', device: 'D', description: 'Cropped images', status: null, reason: null },
    { id: crit02, bugId: 'CRIT-02', device: 'M', description: 'Wrong copy', status: null, reason: null },
  ]);

  const passed = await (await call(base, 'GET', `/api/qa-records/${passedId}`, owner)).json();
  assert.deepEqual(passed.record.fixItems, []);

  const open = await (await call(base, 'GET', `/api/qa-records/${openId}`, owner)).json();
  assert.ok(!('fixItems' in open.record), 'no errors while the QA is open (D10)');
});

test('the owner marks every error FIXED or N/A and the server writes the text', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId, fail01, crit02 } = await seedScenario(pool);
  const owner = await loginAs(base, 'fix-owner@example.com');

  const first = await patchFix(base, closedId, owner, {
    items: [
      { id: fail01, status: 'na', reason: '  Link   retired by the dealer  ' },
      { id: crit02, status: 'fixed' },
    ],
  });
  assert.equal(first.status, 200, await first.clone().text());
  const expected = 'N/A - FAIL-01: Link retired by the dealer\nFIXED - CRIT-02';
  assert.equal((await first.json()).record.qaFixComment, expected);
  assert.equal((await storedFixComment(pool, closedId)).qa_fix_comment, expected);

  // Reopening shows what was marked.
  const detail = await (await call(base, 'GET', `/api/qa-records/${closedId}`, owner)).json();
  assert.deepEqual(
    detail.record.fixItems.map(({ status, reason }) => ({ status, reason })),
    [{ status: 'na', reason: 'Link retired by the dealer' }, { status: 'fixed', reason: null }]
  );
  const mine = await (await call(base, 'GET', '/api/qa-records/mine', owner)).json();
  assert.equal(mine.records.find((r) => r.id === closedId).qaFixComment, expected);

  // Editable again while the QA stays closed.
  const second = await patchFix(base, closedId, owner, {
    items: [{ id: fail01, status: 'fixed' }, { id: crit02, status: 'fixed' }],
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).record.qaFixComment, 'FIXED - FAIL-01\nFIXED - CRIT-02');
});

test('an open QA or a QA without errors refuses the QA Fix Comment with 409', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { openId, passedId } = await seedScenario(pool);
  const owner = await loginAs(base, 'fix-owner@example.com');

  const open = await patchFix(base, openId, owner, { items: [] });
  assert.equal(open.status, 409);
  assert.equal((await open.json()).error, 'record_open');

  const passed = await patchFix(base, passedId, owner, { items: [] });
  assert.equal(passed.status, 409);
  assert.equal((await passed.json()).error, 'no_issues');

  assert.equal((await storedFixComment(pool, openId)).qa_fix_comment, null);
  assert.equal((await storedFixComment(pool, passedId)).qa_fix_comment, null);
});

test('nobody but the owner can write the QA Fix Comment', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId, fail01, crit02 } = await seedScenario(pool);
  const before = await storedFixComment(pool, closedId);
  const body = { items: [{ id: fail01, status: 'fixed' }, { id: crit02, status: 'fixed' }] };

  for (const email of ['fix-other@example.com', 'fix-shadow@example.com', 'fix-admin@example.com']) {
    const cookie = await loginAs(base, email);
    const response = await patchFix(base, closedId, cookie, body);
    assert.equal(response.status, 404, email);
    assert.equal((await response.json()).error, 'not_found', email);
  }

  const anonymous = await patchFix(base, closedId, null, body);
  assert.equal(anonymous.status, 401);

  const owner = await loginAs(base, 'fix-owner@example.com');
  const foreign = await patchFix(base, closedId, owner, body, 'https://evil.example');
  assert.equal(foreign.status, 403);

  assert.deepEqual(await storedFixComment(pool, closedId), before);
});

test('the QA Fix Comment items are validated', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { ownerId, shadowId, closedId, fail01, crit02 } = await seedScenario(pool);
  const otherId = await seedRecord(pool, { taskId: 'FIX-OTHER', ownerId, closedBy: shadowId, bugs: CLOSED_BUGS });
  const [foreignBug] = await bugRowIds(pool, otherId);
  const before = await storedFixComment(pool, closedId);
  const owner = await loginAs(base, 'fix-owner@example.com');
  const fixed = (id) => ({ id, status: 'fixed' });

  const cases = [
    { qaFixComment: 'free text is not accepted anymore' },
    {},
    { items: 'all fixed' },
    { items: [fixed(fail01)] }, // one error left unmarked
    { items: [fixed(fail01), fixed(fail01)] }, // the same error twice
    { items: [fixed(fail01), fixed(foreignBug)] }, // an error of another QA
    { items: [fixed(fail01), { id: crit02, status: 'done' }] },
    { items: [fixed(fail01), { id: crit02, status: 'na' }] }, // N/A needs a reason
    { items: [fixed(fail01), { id: crit02, status: 'na', reason: '   ' }] },
    { items: [fixed(fail01), { id: crit02, status: 'na', reason: 'x'.repeat(501) }] },
    { items: [fixed(fail01), { id: crit02, status: 'fixed', reason: 'FIXED has no comment' }] },
    { items: [fixed(fail01), { id: crit02, status: 'fixed', extra: true }] },
  ];
  for (const body of cases) {
    const response = await patchFix(base, closedId, owner, body);
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal((await response.json()).error, 'validation_error');
  }
  assert.deepEqual(await storedFixComment(pool, closedId), before);
});

// table-updates F2: My QA shows the nine standard columns, so the owner's
// list carries the names and — only for a CLOSED QA (D10) — the Shadow's
// status and comment. An open QA under review never leaks the draft.
test('My QA lists the names and the review of closed QA only', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { shadowId, closedId, passedId, openId } = await seedScenario(pool);
  // A Shadow is writing a draft on the open QA.
  await qaRecordRepository.takeRecord(pool, { id: openId, reviewerId: shadowId });
  await qaRecordRepository.updateReview(pool, { id: openId, reviewerId: shadowId, qaStatus: 'Failed draft', qaComment: 'Draft' });

  const owner = await loginAs(base, 'fix-owner@example.com');
  const { records } = await (await call(base, 'GET', '/api/qa-records/mine', owner)).json();

  const closed = records.find((r) => r.id === closedId);
  // The Name column shows the owner's email.
  assert.equal(closed.ownerEmail, 'fix-owner@example.com');
  assert.equal(closed.ownerFullName, 'Fix Owner');
  assert.equal(closed.closedByName, 'Fix Shadow');
  assert.equal(closed.qaStatus, 'Critical (1), Failed (1)');
  assert.equal(closed.qaComment, 'Looks good');
  // table-updates R5: how many errors the closed QA has, for the pencil.
  assert.equal(closed.issueCount, 2);
  assert.equal(records.find((r) => r.id === passedId).issueCount, 0);

  const open = records.find((r) => r.id === openId);
  assert.equal(open.ownerFullName, 'Fix Owner');
  assert.ok(!('closedByName' in open));
  assert.ok(!('qaStatus' in open));
  assert.ok(!('qaComment' in open));
  assert.ok(!('issueCount' in open));
  assert.ok(!('checklist' in open));
});

// table-updates R5/F8: "Pending" needs to know whether a closed QA has errors.
test('History and All QA say how many errors each closed QA has', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId, passedId } = await seedScenario(pool);

  const shadow = await loginAs(base, 'fix-shadow@example.com');
  const history = await (await call(base, 'GET', '/api/qa-records/history', shadow)).json();
  assert.equal(history.records.find((r) => r.id === closedId).issueCount, 2);
  assert.equal(history.records.find((r) => r.id === passedId).issueCount, 0);

  const admin = await loginAs(base, 'fix-admin@example.com');
  const all = await (await call(base, 'GET', `/api/qa-records/admin?month=${currentBoliviaMonth()}`, admin)).json();
  assert.equal(all.records.find((r) => r.id === closedId).issueCount, 2);
  assert.equal(all.records.find((r) => r.id === passedId).issueCount, 0);
});

test('Shadow and Admin read the QA Fix Comment in their lists',{ skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId, openId, fail01, crit02 } = await seedScenario(pool);
  const owner = await loginAs(base, 'fix-owner@example.com');
  await patchFix(base, closedId, owner, { items: [{ id: fail01, status: 'fixed' }, { id: crit02, status: 'fixed' }] });

  const shadow = await loginAs(base, 'fix-shadow@example.com');
  const history = await (await call(base, 'GET', '/api/qa-records/history', shadow)).json();
  const reviewed = history.records.find((r) => r.id === closedId);
  assert.equal(reviewed.qaFixComment, 'FIXED - FAIL-01\nFIXED - CRIT-02');
  // table-updates F3: the rest of what the nine standard columns show.
  assert.equal(reviewed.ownerEmail, 'fix-owner@example.com');
  assert.equal(reviewed.ownerFullName, 'Fix Owner');
  const queue = await (await call(base, 'GET', '/api/qa-records', shadow)).json();
  assert.equal(queue.records.find((r) => r.id === openId).ownerEmail, 'fix-owner@example.com');
  assert.equal(reviewed.closedByName, 'Fix Shadow');
  assert.equal(reviewed.qaStatus, 'Critical (1), Failed (1)');
  assert.equal(reviewed.qaComment, 'Looks good');

  const admin = await loginAs(base, 'fix-admin@example.com');
  const month = currentBoliviaMonth();
  const all = await (await call(base, 'GET', `/api/qa-records/admin?month=${month}`, admin)).json();
  assert.equal(all.records.find((r) => r.id === closedId).qaFixComment, 'FIXED - FAIL-01\nFIXED - CRIT-02');
});
