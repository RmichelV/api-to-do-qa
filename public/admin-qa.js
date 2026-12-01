// "All QA" (PLAN F7 / D16, D17, D36): the Admin's read-only list of every QA
// saved in a month, cut in Bolivia time (D13) by the server, and the link to
// download that month's CSV (D35 columns). Nothing here edits anything.
// Every value reaches the DOM through textContent.
const LIST_API = '/api/qa-records/admin';
const CSV_API = '/api/qa-records/admin/export.csv';

const errorBox = document.getElementById('aq-error');
const monthInput = document.getElementById('aq-month');
const loadButton = document.getElementById('aq-load');
const downloadLink = document.getElementById('aq-download');
const rows = document.getElementById('aq-rows');
const emptyBox = document.getElementById('aq-empty');
const countLine = document.getElementById('aq-count');
const successBox = document.getElementById('aq-success');
// F8 / D40: delete a finished month, after typing it again.
const deleteButton = document.getElementById('aq-delete');
const deleteDialog = document.getElementById('aq-delete-dialog');
const deleteMonthLabel = document.getElementById('aq-delete-month');
const deleteCount = document.getElementById('aq-delete-count');
const deleteOpen = document.getElementById('aq-delete-open');
const deleteExpected = document.getElementById('aq-delete-expected');
const deleteConfirm = document.getElementById('aq-delete-confirm');
const deleteError = document.getElementById('aq-delete-error');
const deleteSubmit = document.getElementById('aq-delete-submit');

// The month and records the table shows right now.
let shownMonth = null;
let shownRecords = [];

// "YYYY-MM" of today in Bolivia (UTC-4), the server's default month too.
function currentBoliviaMonth() {
  return new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

function formatDate(value) {
  if (!value) return '—';
  const raw = String(value);
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? raw
    : date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

function cell(text, className = '') {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text === null || text === undefined || text === '' ? '—' : String(text);
  td.title = td.textContent; // the cell may be cut with an ellipsis
  return td;
}

function buildRow(record) {
  const row = document.createElement('tr');

  const id = cell('', 'qa-nowrap');
  const value = document.createElement('span');
  value.className = 'myqa-task-id';
  value.textContent = record.taskId;
  id.replaceChildren(value);
  id.title = record.taskId;

  const page = document.createElement('td');
  page.append(QaView.pageLink(record.pageUrl));

  const owner = cell(record.ownerEmail);
  owner.title = record.ownerFullName ?? '';

  const status = document.createElement('td');
  status.className = 'qa-nowrap';
  const badge = document.createElement('span');
  badge.className = `admin-badge ${record.closedAt ? 'admin-badge--closed' : 'admin-badge--on'}`;
  badge.textContent = record.closedAt ? record.qaStatus || 'Closed' : 'In progress';
  status.append(badge);

  row.append(
    id,
    page,
    owner,
    cell(formatDate(record.createdAt), 'qa-nowrap'),
    cell(record.closedAt ? formatDate(record.closedAt) : '', 'qa-nowrap'),
    cell(record.closedByName),
    status
  );
  return row;
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

async function load() {
  errorBox.hidden = true;
  successBox.hidden = true;
  const month = monthInput.value || currentBoliviaMonth();
  downloadLink.href = `${CSV_API}?month=${encodeURIComponent(month)}`;
  downloadLink.setAttribute('download', `qa-${month}.csv`);

  const response = await fetch(`${LIST_API}?month=${encodeURIComponent(month)}`);
  const body = await response.json().catch(() => null);
  if (response.status === 401 && body?.error === 'unauthenticated') {
    window.location.href = '/login.html';
    return;
  }
  if (!response.ok) {
    // Never leave the previous month's rows under the new month's name.
    shownMonth = null;
    shownRecords = [];
    updateDeleteButton();
    rows.replaceChildren();
    countLine.textContent = '';
    emptyBox.hidden = true;
    showError(body?.message ?? `The server answered ${response.status}.`);
    return;
  }
  const records = body?.records ?? [];
  shownMonth = month;
  shownRecords = records;
  updateDeleteButton();
  rows.replaceChildren(...records.map(buildRow));
  emptyBox.hidden = records.length > 0;
  const closed = records.filter((record) => record.closedAt).length;
  countLine.textContent = `${records.length} QA · ${closed} closed · ${records.length - closed} in progress`;
}

// ── F8 / D40: delete a finished month ──────────────────────────────────
// Only a month that already ended can be deleted (the server answers 409
// otherwise), and only after typing the month again in the dialog.

function updateDeleteButton() {
  const finished = Boolean(shownMonth) && shownMonth < currentBoliviaMonth();
  deleteButton.disabled = !finished || shownRecords.length === 0;
  if (!finished) deleteButton.title = 'Only a month that already ended can be deleted.';
  else if (shownRecords.length === 0) deleteButton.title = 'There is nothing saved in this month.';
  else deleteButton.title = '';
}

function openDeleteDialog() {
  if (deleteButton.disabled) return;
  const open = shownRecords.filter((record) => !record.closedAt).length;
  deleteMonthLabel.textContent = shownMonth;
  deleteExpected.textContent = shownMonth;
  deleteCount.textContent = `${shownRecords.length} QA`;
  deleteOpen.textContent = open > 0 ? `${open} of them are still in progress and were never closed.` : '';
  deleteOpen.hidden = open === 0;
  deleteConfirm.value = '';
  deleteError.hidden = true;
  deleteSubmit.disabled = true;
  deleteSubmit.textContent = `Delete ${shownRecords.length} QA permanently`;
  if (typeof deleteDialog.showModal === 'function') deleteDialog.showModal();
  else deleteDialog.setAttribute('open', '');
  deleteConfirm.focus();
}

function closeDeleteDialog() {
  if (typeof deleteDialog.close === 'function') deleteDialog.close();
  else deleteDialog.removeAttribute('open');
}

async function submitDelete() {
  const month = shownMonth;
  if (deleteConfirm.value !== month) return;
  deleteSubmit.disabled = true;
  deleteError.hidden = true;
  const response = await fetch(`${LIST_API}?month=${encodeURIComponent(month)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: deleteConfirm.value }),
  });
  const body = await response.json().catch(() => null);
  if (response.status === 401 && body?.error === 'unauthenticated') {
    window.location.href = '/login.html';
    return;
  }
  if (!response.ok) {
    deleteError.textContent = body?.message ?? `The server answered ${response.status}.`;
    deleteError.hidden = false;
    deleteSubmit.disabled = false;
    return;
  }
  closeDeleteDialog();
  await load();
  successBox.textContent = `${body.deleted} QA of ${month} deleted. The deletion was recorded with your name and the date.`;
  successBox.hidden = false;
}

deleteButton.addEventListener('click', openDeleteDialog);
deleteConfirm.addEventListener('input', () => {
  deleteSubmit.disabled = deleteConfirm.value !== shownMonth;
});
deleteConfirm.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !deleteSubmit.disabled) submitDelete();
});
deleteSubmit.addEventListener('click', submitDelete);
document.getElementById('aq-delete-cancel').addEventListener('click', closeDeleteDialog);
document.getElementById('aq-delete-close').addEventListener('click', closeDeleteDialog);

monthInput.value = currentBoliviaMonth();
loadButton.addEventListener('click', load);
monthInput.addEventListener('change', load);
load();
