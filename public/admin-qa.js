// "All QA" (PLAN F7 / D16, D17, D36): the Admin's read-only list of every QA
// saved in a month, cut in Bolivia time (D13) by the server, and the link to
// download that month's CSV (the nine standard columns). The Task ID search
// finds a QA in any month, and the only edit is the Admin's correction of
// the QA Status of a closed QA.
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
const searchInput = document.getElementById('aq-search');
const searchButton = document.getElementById('aq-search-btn');
const clearButton = document.getElementById('aq-search-clear');

const statusTable = rows.closest('table');
const EDITING_STATUS = 'qa-std-table--editing-status';

// The Task ID the table is filtered by, or null for the month view.
let searchedTaskId = null;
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

// table-updates R1: the nine standard columns (qa-view.js). A closed QA
// gets a pencil on its QA Status so the Admin can correct it.
function buildRow(record) {
  const row = document.createElement('tr');
  const cells = QaView.standardCells(record);
  if (record.closedAt) showStatus(cells[2], record);
  row.append(...cells);
  return row;
}

// The status as the table shows it, plus the pencil (always visible).
function showStatus(cell, record) {
  statusTable.classList.remove(EDITING_STATUS);
  // Rebuilt from the record each time, so Cancel restores the badge.
  const text = document.createElement('span');
  text.className = 'qa-cell-fix__text';
  text.append(...QaView.standardCells(record)[2].childNodes);
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'qa-edit-btn';
  edit.title = 'Correct QA Status';
  edit.setAttribute('aria-label', `Correct the QA Status of ${record.taskId}`);
  edit.textContent = '✎ Edit';
  edit.addEventListener('click', () => editStatus(cell, record));
  const wrap = document.createElement('div');
  wrap.className = 'qa-cell-fix__wrap';
  wrap.append(text, edit);
  cell.replaceChildren(wrap);
}

function editStatus(cell, record) {
  // The QA Status column widens while the editor is open, so the field is readable.
  statusTable.classList.add(EDITING_STATUS);
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'qa-status-input';
  input.maxLength = 255;
  // Empty on purpose: the browser only suggests options that match what is
  // typed, so the current status goes in the placeholder instead.
  input.value = '';
  input.placeholder = record.qaStatus ?? '';
  input.setAttribute('list', 'aq-status-options');
  input.setAttribute('aria-label', `QA Status of ${record.taskId}`);
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'ctrl-btn ctrl-btn--pdf';
  save.textContent = 'Save';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'ctrl-btn ctrl-btn--reset';
  cancel.textContent = 'Cancel';
  const wrap = document.createElement('div');
  wrap.className = 'qa-status-editor';
  wrap.append(input, save, cancel);
  cell.replaceChildren(wrap);
  input.focus();

  cancel.addEventListener('click', () => showStatus(cell, record));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') showStatus(cell, record);
    if (event.key === 'Enter') save.click();
  });
  save.addEventListener('click', async () => {
    errorBox.hidden = true;
    successBox.hidden = true;
    save.disabled = true;
    try {
      const response = await fetch(`${LIST_API}/${encodeURIComponent(record.id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qaStatus: input.value }),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 401 && body?.error === 'unauthenticated') {
        window.location.href = '/login.html';
        return;
      }
      if (!response.ok) {
        showError(body?.message ?? `The server answered ${response.status}.`);
        return;
      }
      await load();
      successBox.textContent = `QA Status of ${record.taskId} changed to "${body.record.qaStatus}".`;
      successBox.hidden = false;
    } catch {
      showError('Could not reach the server. Try again.');
    } finally {
      save.disabled = false;
    }
  });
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

  const query = searchedTaskId ? `taskId=${encodeURIComponent(searchedTaskId)}` : `month=${encodeURIComponent(month)}`;
  const response = await fetch(`${LIST_API}?${query}`);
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
  if (searchedTaskId) {
    // A search is not a month: nothing to delete from here.
    shownMonth = null;
    shownRecords = records;
    updateDeleteButton();
    rows.replaceChildren(...records.map(buildRow));
    emptyBox.hidden = true;
    countLine.textContent = records.length > 0
      ? `Search: ${body.taskId} · any month`
      : `No QA with Task ID ${body.taskId}.`;
    return;
  }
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

// The month picker always goes back to the month view.
function showMonth() {
  searchedTaskId = null;
  searchInput.value = '';
  load();
}

function search() {
  const value = searchInput.value.trim();
  if (value === '') {
    showMonth();
    return;
  }
  searchedTaskId = value;
  load();
}

loadButton.addEventListener('click', showMonth);
monthInput.addEventListener('change', showMonth);
searchButton.addEventListener('click', search);
clearButton.addEventListener('click', showMonth);
searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') search();
});
load();
