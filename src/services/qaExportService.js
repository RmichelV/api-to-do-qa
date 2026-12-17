// PLAN F7 — the Admin's read-only month list and CSV (D16, D17) and the
// Shadow's CSV of the QA they closed. Both CSVs share the nine standard
// columns of every QA table (table-updates R1/R4, replacing D35). Months and days are cut in Bolivia time (D13: America/La_Paz,
// UTC-4, no daylight saving). Services never read `req` (§4.5).
import * as qaRecordRepository from '../repositories/qaRecordRepository.js';
import { AppError } from '../utils/errors.js';
import { toCsv } from '../utils/csv.js';
import { taskIdFilter } from './qaRecordService.js';

const BOLIVIA_OFFSET_MS = -4 * 60 * 60 * 1000;
const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

// table-updates R1/R4: the same nine columns, in the same order, as every
// QA table of the tool. "Name" holds the owner's email (T4). The tables'
// Action column is never exported.
export const CSV_HEADER = Object.freeze([
  'Name',
  'ID / Task / Case Number',
  'QA Status',
  'QA Comment',
  'QA Completed by',
  'Date QA Completed',
  'QA Fix Comment',
  'Date',
  'CMS Link',
]);

// An open QA has no status yet: the team's sheet shows it as "In progress".
const OPEN_STATUS = 'In progress';
// table-updates R5: a closed QA with errors whose owner has not marked them.
const PENDING_FIX = 'Pending';

function toBolivia(value) {
  return new Date(new Date(value).getTime() + BOLIVIA_OFFSET_MS);
}

// "YYYY-MM" of today in Bolivia.
export function currentBoliviaMonth(now = new Date()) {
  const local = toBolivia(now);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
}

// MM/DD/YY in Bolivia time, like the team's sheet ("11/24/26").
function sheetDate(value) {
  if (!value) return '';
  const local = toBolivia(value);
  const mm = String(local.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(local.getUTCDate()).padStart(2, '0');
  const yy = String(local.getUTCFullYear()).slice(-2);
  return `${mm}/${dd}/${yy}`;
}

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

// "2026-03-05" → 2026-03-05 00:00 in Bolivia, as UTC. Rejects 2026-02-30.
function dayStart(value, field) {
  const match = DAY_PATTERN.exec(String(value ?? ''));
  const date = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 4));
  if (!date || date.getUTCDate() !== Number(match[3]) || date.getUTCMonth() !== Number(match[2]) - 1) {
    throw new AppError(400, 'validation_error', `${field} must be a date like 2026-03-05.`);
  }
  return date;
}

function csvRow(row) {
  const closed = Boolean(row.closed_at);
  return [
    row.owner_email,
    row.task_id,
    closed ? row.qa_status ?? '' : OPEN_STATUS,
    closed ? row.qa_comment ?? '' : '',
    closed ? row.closed_by_name ?? '' : '',
    sheetDate(row.closed_at),
    row.qa_fix_comment ?? (closed && Number(row.issue_count) > 0 ? PENDING_FIX : ''),
    sheetDate(row.created_at),
    row.page_url,
  ];
}

function listShape(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    pageUrl: row.page_url,
    ownerEmail: row.owner_email,
    ownerFullName: row.owner_full_name,
    createdAt: row.created_at,
    closedAt: row.closed_at ?? null,
    closedByName: row.closed_by_name ?? null,
    qaStatus: row.closed_at ? row.qa_status ?? null : null,
    // table-updates F4: the QA Comment column, closed QA only.
    qaComment: row.closed_at ? row.qa_comment ?? null : null,
    // table-updates F1: the owner's fix comment, read-only here.
    qaFixComment: row.qa_fix_comment ?? null,
    issueCount: Number(row.issue_count ?? 0),
  };
}

export function createQaExportService({ pool }) {
  async function monthRows(month) {
    const { from, to } = monthRange(month);
    return qaRecordRepository.listForExport(pool, { createdFrom: from, createdTo: to });
  }

  return {
    // GET /api/qa-records/admin (D17): every QA saved in the month, read-only.
    // With `taskId`, the search of All QA: that QA in any month.
    async adminList({ month = currentBoliviaMonth(), taskId } = {}) {
      const filter = taskIdFilter(taskId);
      if (filter !== undefined) {
        const rows = await qaRecordRepository.listForExport(pool, { taskId: filter });
        return { month: null, taskId: filter, records: rows.map(listShape) };
      }
      const rows = await monthRows(month);
      return { month, records: rows.map(listShape) };
    },

    // GET /api/qa-records/admin/export.csv (D16): any month, any time.
    async adminCsv({ month = currentBoliviaMonth() } = {}) {
      const rows = await monthRows(month);
      return { filename: `qa-${month}.csv`, body: toCsv(CSV_HEADER, rows.map(csvRow)) };
    },

    // GET /api/qa-records/history/export.csv: only the QA this Shadow closed,
    // by close date, for one day (from = to) or a range, both inclusive.
    async shadowCsv({ reviewerId, from, to }) {
      if (!reviewerId) {
        throw new AppError(401, 'unauthenticated', 'Sign in to download your QA.');
      }
      const today = toBolivia(new Date()).toISOString().slice(0, 10); // YYYY-MM-DD in Bolivia
      const fromDay = from ?? today;
      const toDay = to ?? fromDay;
      const start = dayStart(fromDay, 'from');
      const end = dayStart(toDay, 'to');
      if (end < start) {
        throw new AppError(400, 'validation_error', 'to must be on or after from.');
      }
      const rows = await qaRecordRepository.listForExport(pool, {
        closedBy: reviewerId,
        closedFrom: start,
        closedTo: new Date(end.getTime() + 24 * 60 * 60 * 1000),
      });
      return {
        filename: `qa-shadow-${fromDay}_${toDay}.csv`,
        body: toCsv(CSV_HEADER, rows.map(csvRow)),
      };
    },
  };
}
