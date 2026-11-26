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
    showError(body?.message ?? `The server answered ${response.status}.`);
    return;
  }
  const records = body?.records ?? [];
  rows.replaceChildren(...records.map(buildRow));
  emptyBox.hidden = records.length > 0;
  const closed = records.filter((record) => record.closedAt).length;
  countLine.textContent = `${records.length} QA · ${closed} closed · ${records.length - closed} in progress`;
}

monthInput.value = currentBoliviaMonth();
loadButton.addEventListener('click', load);
monthInput.addEventListener('change', load);
load();
