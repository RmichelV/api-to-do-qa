// QA Shadow · History (shadow-history.html): the QAs this Shadow closed,
// searchable by Task ID (D14). "Ver" opens the Review page read-only.
// Shared helpers come from shadow-common.js.
const historyRows = document.getElementById('sh-history-rows');
const historyEmpty = document.getElementById('sh-history-empty');
const historySearch = document.getElementById('sh-history-search');
const historySearchButton = document.getElementById('sh-history-search-btn');
const historyClearButton = document.getElementById('sh-history-clear-btn');
const historyRefreshButton = document.getElementById('sh-history-refresh');

let history = [];
let historyQuery = '';

function buildHistoryRow(record) {
  const row = document.createElement('tr');
  row.dataset.id = record.id;

  const taskId = document.createElement('td');
  taskId.className = 'qa-nowrap';
  const value = document.createElement('span');
  value.className = 'myqa-task-id';
  value.textContent = record.taskId;
  taskId.append(value);

  const owner = document.createElement('td');
  owner.textContent = fieldOrDash(record.ownerFullName);

  const closed = document.createElement('td');
  closed.className = 'qa-nowrap';
  closed.textContent = formatDate(record.closedAt);

  const status = document.createElement('td');
  status.textContent = fieldOrDash(record.qaStatus);

  const action = document.createElement('td');
  action.className = 'qa-nowrap';
  const actions = document.createElement('div');
  actions.className = 'qa-actions';
  action.append(actions);
  actions.append(actionButton('View', 'view'));

  row.append(taskId, owner, closed, status, action);
  return row;
}

function renderHistory() {
  historyRows.replaceChildren(...history.map(buildHistoryRow));
  historyEmpty.textContent = historyQuery
    ? 'No closed QA with that Task ID.'
    : 'The QAs you close will appear here.';
  historyEmpty.hidden = history.length > 0;
}

async function loadHistory(taskId = historyQuery) {
  const query = String(taskId ?? '').trim();
  const suffix = query ? `?taskId=${encodeURIComponent(query)}` : '';
  const result = await api('GET', `${API}/history${suffix}`);
  if (!result) return;
  if (!result.ok) {
    fail(result);
    return;
  }
  historyQuery = query;
  history = result.body?.records ?? [];
  renderHistory();
}

// ── Events ─────────────────────────────────────────────────────────────

historyRows.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action="view"]');
  if (!button) return;
  const row = button.closest('tr');
  const record = history.find((entry) => entry.id === row?.dataset.id);
  if (record) window.location.href = SHADOW_PAGES.review(record.id);
});

historySearchButton.addEventListener('click', () => {
  clearFeedback();
  loadHistory(historySearch.value);
});
historyClearButton.addEventListener('click', () => {
  clearFeedback();
  historySearch.value = '';
  loadHistory('');
});
historyRefreshButton.addEventListener('click', () => {
  clearFeedback();
  loadHistory(historySearch.value);
});
historySearch.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  clearFeedback();
  loadHistory(historySearch.value);
});

// Coming back from closing a QA (shadow-review.js): say which one, once.
function showClosedNotice() {
  const params = new URLSearchParams(window.location.search);
  const taskId = params.get('closed');
  if (!taskId) return;
  const status = params.get('status');
  showSuccess(`QA ${taskId} closed${status ? ` with status ${status}` : ''}.`);
  window.history.replaceState(null, '', SHADOW_PAGES.history);
}

// PLAN F7: the CSV of the QA this Shadow closed, for one day or a range.
// Both dates default to today in Bolivia; the server validates them.
const csvFrom = document.getElementById('sh-csv-from');
const csvTo = document.getElementById('sh-csv-to');
const csvDownload = document.getElementById('sh-csv-download');

function updateCsvLink() {
  const from = csvFrom.value;
  const to = csvTo.value || from;
  const params = new URLSearchParams({ from, to });
  csvDownload.href = `${API}/history/export.csv?${params}`;
  csvDownload.setAttribute('download', `qa-shadow-${from}_${to}.csv`);
}

const todayInBolivia = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString().slice(0, 10);
csvFrom.value = todayInBolivia;
csvTo.value = todayInBolivia;
csvFrom.addEventListener('change', updateCsvLink);
csvTo.addEventListener('change', updateCsvLink);
updateCsvLink();

showClosedNotice();
loadHistory();
