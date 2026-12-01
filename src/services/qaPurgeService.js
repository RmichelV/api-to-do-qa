// PLAN F8 / D40 — the Admin deletes a finished month of QA by hand from the
// "All QA" screen (no timer, D4 kept as the team's rule of thumb). Safety:
//  - only the admin (the router guards the route);
//  - only a month that already ended, in Bolivia time (D13): the month in
//    progress and later months answer 409;
//  - the month must be typed again in `confirm`, exactly, or 400;
//  - the deletion and its log row share one transaction, so a deletion is
//    never left without the record of who did it and when.
// Services never read `req` (§4.5).
import { randomUUID } from 'node:crypto';
import * as qaRecordRepository from '../repositories/qaRecordRepository.js';
import { AppError } from '../utils/errors.js';
import { currentBoliviaMonth } from './qaExportService.js';

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

// "2026-03" → [2026-03-01 00:00, 2026-04-01 00:00) in Bolivia, as UTC.
function monthRange(month) {
  const match = MONTH_PATTERN.exec(String(month ?? ''));
  if (!match) {
    throw new AppError(400, 'validation_error', 'month must look like 2026-03.');
  }
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  return {
    from: new Date(Date.UTC(year, index, 1, 4)),
    to: new Date(Date.UTC(year, index + 1, 1, 4)),
  };
}

export function createQaPurgeService({ pool }) {
  return {
    // DELETE /api/qa-records/admin?month=YYYY-MM  body { confirm: "YYYY-MM" }
    async purgeMonth({ month, confirm, adminId, now = new Date() }) {
      if (!adminId) {
        throw new AppError(401, 'unauthenticated', 'Sign in to delete QA.');
      }
      const { from, to } = monthRange(month);
      if (typeof confirm !== 'string' || confirm !== month) {
        throw new AppError(
          400,
          'validation_error',
          `Type the month ${month} exactly to confirm the deletion.`
        );
      }
      // "YYYY-MM" strings compare in calendar order.
      if (month >= currentBoliviaMonth(now)) {
        throw new AppError(
          409,
          'month_not_finished',
          `${month} has not finished yet. Only past months can be deleted.`
        );
      }

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const taskIds = await qaRecordRepository.deleteCreatedBetween(connection, { from, to });
        await qaRecordRepository.insertPurgeLog(connection, {
          id: randomUUID(),
          month,
          taskIds,
          deletedBy: adminId,
          deletedAt: now,
        });
        await connection.commit();
        return { month, deleted: taskIds.length };
      } catch (error) {
        try {
          await connection.rollback();
        } catch {
          // keep the original error
        }
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
