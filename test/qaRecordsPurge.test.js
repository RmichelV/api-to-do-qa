// PLAN F8 / D40 — the Admin deletes a finished month of QA by hand from
// "All QA" (no timer). Only the admin, only a month that already ended
// (Bolivia time, D13), only with the month typed again as confirmation, and
// every deletion is recorded with who did it and when.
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
const PASSWORD = 'purge test password 1';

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

function call(base, method, path, cookie, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      Origin: APP_ORIGIN,
      ...(cookie ? { Cookie: `qa_session=${cookie}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function seedRecord(pool, { taskId, ownerId, createdAt }) {
  const id = randomUUID();
  await qaRecordRepository.insert(pool, {
    id,
    taskId,
    ownerId,
    pageUrl: 'https://example.com/landing/',
    summary: { version: 1, checks: {} },
    now: createdAt,
  });
  await qaRecordRepository.insertBugs(pool, id, [
    { bugId: 'FAIL-06', source: 'tool', device: 'D', type: 'Links', severity: 'Failed', description: '404' },
  ]);
  return id;
}

async function taskIds(pool) {
  const [rows] = await pool.execute('SELECT task_id FROM qa_records ORDER BY task_id');
  return rows.map((row) => row.task_id);
}

// Bolivia (UTC-4): 2026-03-01 00:00 local is 2026-03-01T04:00:00Z (D13).
const MARCH_START = new Date('2026-03-01T04:00:00.000Z');
const APRIL_START = new Date('2026-04-01T04:00:00.000Z');

async function seedScenario(pool) {
  const adminId = await seedUser(pool, { email: 'purge-admin@example.com', fullName: 'Purge Admin', role: 'admin' });
  const engineerId = await seedUser(pool, { email: 'purge-engineer@example.com', fullName: 'Purge Engineer', role: 'qa_engineer' });
  await seedUser(pool, { email: 'purge-shadow@example.com', fullName: 'Purge Shadow', role: 'qa_shadow' });
  // February: one millisecond before March in Bolivia.
  await seedRecord(pool, { taskId: 'D-200001', ownerId: engineerId, createdAt: new Date(MARCH_START.getTime() - 1) });
  // March: its first instant and its last instant in Bolivia.
  await seedRecord(pool, { taskId: 'D-200002', ownerId: engineerId, createdAt: MARCH_START });
  await seedRecord(pool, { taskId: 'D-200003', ownerId: engineerId, createdAt: new Date(APRIL_START.getTime() - 1) });
  // April.
  await seedRecord(pool, { taskId: 'D-200004', ownerId: engineerId, createdAt: APRIL_START });
  return { adminId, engineerId };
}

test('purge: 401 anonymous, 403 for qa_engineer and qa_shadow, nothing deleted', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const body = { confirm: '2026-03' };

  assert.equal((await call(base, 'DELETE', '/api/qa-records/admin?month=2026-03', null, body)).status, 401);
  for (const email of ['purge-engineer@example.com', 'purge-shadow@example.com']) {
    const cookie = await loginAs(base, email);
    assert.equal((await call(base, 'DELETE', '/api/qa-records/admin?month=2026-03', cookie, body)).status, 403, email);
  }
  assert.deepEqual(await taskIds(pool), ['D-200001', 'D-200002', 'D-200003', 'D-200004']);
});

test('purge: the month must be typed again exactly, or nothing is deleted', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const admin = await loginAs(base, 'purge-admin@example.com');

  for (const body of [{}, { confirm: '2026-02' }, { confirm: ' 2026-03 ' }, { confirm: 202603 }]) {
    const response = await call(base, 'DELETE', '/api/qa-records/admin?month=2026-03', admin, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).error, 'validation_error');
  }
  const badMonth = await call(base, 'DELETE', '/api/qa-records/admin?month=2026-13', admin, { confirm: '2026-13' });
  assert.equal(badMonth.status, 400);
  assert.deepEqual(await taskIds(pool), ['D-200001', 'D-200002', 'D-200003', 'D-200004']);
});

test('purge: the month in progress (and later ones) can never be deleted', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { engineerId } = await seedScenario(pool);
  await seedRecord(pool, { taskId: 'D-200099', ownerId: engineerId, createdAt: new Date() });
  const admin = await loginAs(base, 'purge-admin@example.com');

  const current = currentBoliviaMonth();
  const response = await call(base, 'DELETE', `/api/qa-records/admin?month=${current}`, admin, { confirm: current });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'month_not_finished');

  const future = await call(base, 'DELETE', '/api/qa-records/admin?month=2999-01', admin, { confirm: '2999-01' });
  assert.equal(future.status, 409);
  assert.ok((await taskIds(pool)).includes('D-200099'));
});

test('purge: deletes only that Bolivia month with its bugs and records who and when', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  const { adminId } = await seedScenario(pool);
  const admin = await loginAs(base, 'purge-admin@example.com');

  const before = Date.now();
  const response = await call(base, 'DELETE', '/api/qa-records/admin?month=2026-03', admin, { confirm: '2026-03' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.month, '2026-03');
  assert.equal(result.deleted, 2);

  // February and April stay; March's two QA and their bugs are gone.
  assert.deepEqual(await taskIds(pool), ['D-200001', 'D-200004']);
  const [[{ orphanBugs }]] = await pool.execute(
    'SELECT COUNT(*) AS orphanBugs FROM qa_record_bugs b LEFT JOIN qa_records r ON r.id = b.record_id WHERE r.id IS NULL'
  );
  assert.equal(Number(orphanBugs), 0);
  const [[{ bugs }]] = await pool.execute('SELECT COUNT(*) AS bugs FROM qa_record_bugs');
  assert.equal(Number(bugs), 2);

  // The log says who, when, which month and which Task IDs.
  const [logRows] = await pool.execute('SELECT * FROM qa_purge_log');
  assert.equal(logRows.length, 1);
  assert.equal(logRows[0].deleted_by, adminId);
  assert.equal(logRows[0].month, '2026-03');
  assert.equal(logRows[0].deleted_count, 2);
  const deletedAt = new Date(logRows[0].deleted_at).getTime();
  assert.ok(deletedAt >= before - 1000 && deletedAt <= Date.now() + 1000);
  const loggedIds = typeof logRows[0].task_ids === 'string' ? JSON.parse(logRows[0].task_ids) : logRows[0].task_ids;
  assert.deepEqual(loggedIds, ['D-200002', 'D-200003']);

  // Doing it again deletes nothing more and is recorded as 0.
  const again = await call(base, 'DELETE', '/api/qa-records/admin?month=2026-03', admin, { confirm: '2026-03' });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).deleted, 0);
  assert.deepEqual(await taskIds(pool), ['D-200001', 'D-200004']);
});

test('purge: a request without the matching Origin is rejected', { skip: skipReason }, async (t) => {
  const { base, pool } = await startApp(t);
  await seedScenario(pool);
  const admin = await loginAs(base, 'purge-admin@example.com');

  const response = await fetch(`${base}/api/qa-records/admin?month=2026-03`, {
    method: 'DELETE',
    headers: { Cookie: `qa_session=${admin}`, 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ confirm: '2026-03' }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await taskIds(pool), ['D-200001', 'D-200002', 'D-200003', 'D-200004']);
});
