// table-updates F1 — QA Fix Comment. Only the owner of a QA writes it, only
// after the QA Shadow closed the QA, and they may edit it again while it
// stays closed. Shadow and Admin read it (read-only) in their lists.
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

async function seedRecord(pool, { taskId, ownerId, closedBy = null }) {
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
      qaStatus: 'Passed',
      qaComment: 'Looks good',
      criticalCount: 0,
      failedCount: 0,
      opportunityCount: 0,
    });
  }
  return id;
}

async function storedFixComment(pool, id) {
  const [[row]] = await pool.execute('SELECT qa_fix_comment, updated_at FROM qa_records WHERE id = ?', [id]);
  return row;
}

async function seedScenario(pool) {
  const ownerId = await seedUser(pool, { email: 'fix-owner@example.com', fullName: 'Fix Owner', role: 'qa_engineer' });
  await seedUser(pool, { email: 'fix-other@example.com', fullName: 'Fix Other', role: 'qa_engineer' });
  const shadowId = await seedUser(pool, { email: 'fix-shadow@example.com', fullName: 'Fix Shadow', role: 'qa_shadow' });
  await seedUser(pool, { email: 'fix-admin@example.com', fullName: 'Fix Admin', role: 'admin' });
  const closedId = await seedRecord(pool, { taskId: 'FIX-CLOSED', ownerId, closedBy: shadowId });
  const openId = await seedRecord(pool, { taskId: 'FIX-OPEN', ownerId });
  return { ownerId, shadowId, closedId, openId };
}

test('the owner writes and edits the QA Fix Comment of a closed QA', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId } = await seedScenario(pool);
  const owner = await loginAs(base, 'fix-owner@example.com');

  const first = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, owner, {
    qaFixComment: '  Fixed the H1 and the alt texts.  ',
  });
  assert.equal(first.status, 200);
  const { record } = await first.json();
  assert.equal(record.id, closedId);
  assert.equal(record.qaFixComment, 'Fixed the H1 and the alt texts.');
  assert.equal((await storedFixComment(pool, closedId)).qa_fix_comment, 'Fixed the H1 and the alt texts.');

  // Editable again while the QA stays closed.
  const second = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, owner, {
    qaFixComment: 'Fixed everything.',
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).record.qaFixComment, 'Fixed everything.');

  // The owner sees it in My QA and in the detail view.
  const mine = await (await call(base, 'GET', '/api/qa-records/mine', owner)).json();
  assert.equal(mine.records.find((r) => r.id === closedId).qaFixComment, 'Fixed everything.');
  const detail = await (await call(base, 'GET', `/api/qa-records/${closedId}`, owner)).json();
  assert.equal(detail.record.qaFixComment, 'Fixed everything.');

  // An empty text clears it.
  const cleared = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, owner, { qaFixComment: '   ' });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).record.qaFixComment, null);
  assert.equal((await storedFixComment(pool, closedId)).qa_fix_comment, null);
});

test('an open QA refuses the QA Fix Comment with 409 and stays unchanged', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { openId } = await seedScenario(pool);
  const before = await storedFixComment(pool, openId);
  const owner = await loginAs(base, 'fix-owner@example.com');

  const response = await call(base, 'PATCH', `/api/qa-records/${openId}/fix-comment`, owner, { qaFixComment: 'Too early' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'record_open');
  assert.deepEqual(await storedFixComment(pool, openId), before);
});

test('nobody but the owner can write the QA Fix Comment', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId } = await seedScenario(pool);
  const before = await storedFixComment(pool, closedId);

  for (const email of ['fix-other@example.com', 'fix-shadow@example.com', 'fix-admin@example.com']) {
    const cookie = await loginAs(base, email);
    const response = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, cookie, { qaFixComment: 'Not mine' });
    assert.equal(response.status, 404, email);
    assert.equal((await response.json()).error, 'not_found', email);
  }

  const anonymous = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, null, { qaFixComment: 'Anonymous' });
  assert.equal(anonymous.status, 401);

  const owner = await loginAs(base, 'fix-owner@example.com');
  const foreign = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, owner, { qaFixComment: 'Foreign' }, 'https://evil.example');
  assert.equal(foreign.status, 403);

  assert.deepEqual(await storedFixComment(pool, closedId), before);
});

test('the QA Fix Comment body is validated', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId } = await seedScenario(pool);
  const before = await storedFixComment(pool, closedId);
  const owner = await loginAs(base, 'fix-owner@example.com');

  const cases = [
    { qaFixComment: 42 },
    { qaFixComment: 'x'.repeat(4001) },
    { qaFixComment: 'ok', qaComment: 'not allowed' },
    {},
  ];
  for (const body of cases) {
    const response = await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, owner, body);
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal((await response.json()).error, 'validation_error');
  }
  assert.deepEqual(await storedFixComment(pool, closedId), before);
});

// table-updates F2: My QA shows the nine standard columns, so the owner's
// list carries the names and — only for a CLOSED QA (D10) — the Shadow's
// status and comment. An open QA under review never leaks the draft.
test('My QA lists the names and the review of closed QA only', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { shadowId, closedId, openId } = await seedScenario(pool);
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
  assert.equal(closed.qaStatus, 'Passed');
  assert.equal(closed.qaComment, 'Looks good');

  const open = records.find((r) => r.id === openId);
  assert.equal(open.ownerFullName, 'Fix Owner');
  assert.ok(!('closedByName' in open));
  assert.ok(!('qaStatus' in open));
  assert.ok(!('qaComment' in open));
  assert.ok(!('checklist' in open));
});

test('Shadow and Admin read the QA Fix Comment in their lists',{ skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { closedId, openId } = await seedScenario(pool);
  const owner = await loginAs(base, 'fix-owner@example.com');
  await call(base, 'PATCH', `/api/qa-records/${closedId}/fix-comment`, owner, { qaFixComment: 'Fixed it' });

  const shadow = await loginAs(base, 'fix-shadow@example.com');
  const history = await (await call(base, 'GET', '/api/qa-records/history', shadow)).json();
  const reviewed = history.records.find((r) => r.id === closedId);
  assert.equal(reviewed.qaFixComment, 'Fixed it');
  // table-updates F3: the rest of what the nine standard columns show.
  assert.equal(reviewed.ownerEmail, 'fix-owner@example.com');
  assert.equal(reviewed.ownerFullName, 'Fix Owner');
  const queue = await (await call(base, 'GET', '/api/qa-records', shadow)).json();
  assert.equal(queue.records.find((r) => r.id === openId).ownerEmail, 'fix-owner@example.com');
  assert.equal(reviewed.closedByName, 'Fix Shadow');
  assert.equal(reviewed.qaStatus, 'Passed');
  assert.equal(reviewed.qaComment, 'Looks good');

  const admin = await loginAs(base, 'fix-admin@example.com');
  const month = currentBoliviaMonth();
  const all = await (await call(base, 'GET', `/api/qa-records/admin?month=${month}`, admin)).json();
  assert.equal(all.records.find((r) => r.id === closedId).qaFixComment, 'Fixed it');
});
