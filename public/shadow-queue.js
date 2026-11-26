// QA Shadow · Queue (shadow.html): the pending QAs with the Task ID search
// (D14) and "Tomar" / "Revisar" (D10). Taking a QA opens the Review page.
// Shared helpers come from shadow-common.js.
const pendingRows = document.getElementById('sh-pending-rows');
const pendingEmpty = document.getElementById('sh-pending-empty');
const pendingSearch = document.getElementById('sh-pending-search');
const pendingSearchButton = document.getElementById('sh-pending-search-btn');
const pendingClearButton = document.getElementById('sh-pending-clear-btn');
const pendingRefreshButton = document.getElementById('sh-pending-refresh');

let pending = [];
let pendingQuery = '';

// "Tomar" / "Revisar" (D10): a QA this Shadow already holds opens the
// Review page directly; a pending one is taken first, and the server
// decides who wins the race (409 for the loser).
async function takeOrReview(record) {
  clearFeedback();
  if (record.reviewerId) {
    window.location.href = SHADOW_PAGES.review(record.id);
    return;
  }
  const result = await api('POST', `${API}/${record.id}/take`, {});
  if (!result) return;
  if (!result.ok) {
    fail(result);
    return;
  }
  const taken = result.body?.record ?? record;
  window.location.href = SHADOW_PAGES.review(taken.id);
}

function buildPendingRow(record) {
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

  const saved = document.createElement('td');
  saved.className = 'qa-nowrap';
  saved.textContent = formatDate(record.createdAt);

  // The queue only holds other people's open QAs and the ones this Shadow
  // took (D5/D10): a QA this Shadow already took says "Revisar" instead of "Tomar".
  const action = document.createElement('td');
  action.className = 'qa-nowrap';
  const actions = document.createElement('div');
  actions.className = 'qa-actions';
  action.append(actions);
  actions.append(actionButton(record.reviewerId ? 'Revisar' : 'Tomar', 'take'));

  row.append(taskId, linkCell(record.pageUrl), owner, saved, action);
  return row;
}

function renderPending() {
  pendingRows.replaceChildren(...pending.map(buildPendingRow));
  pendingEmpty.textContent = pendingQuery
    ? 'No pending QA with that Task ID.'
    : 'No pending QA right now.';
  pendingEmpty.hidden = pending.length > 0;
}

async function loadPending(taskId = pendingQuery) {
  const query = String(taskId ?? '').trim();
  const suffix = query ? `?taskId=${encodeURIComponent(query)}` : '';
  const result = await api('GET', `${API}${suffix}`);
  if (!result) return;
  if (!result.ok) {
    fail(result);
    return;
  }
  pendingQuery = query;
  pending = result.body?.records ?? [];
  renderPending();
}

// ── Events ─────────────────────────────────────────────────────────────

pendingRows.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action="take"]');
  if (!button) return;
  const row = button.closest('tr');
  const record = pending.find((entry) => entry.id === row?.dataset.id);
  if (record) takeOrReview(record);
});

pendingSearchButton.addEventListener('click', () => {
  clearFeedback();
  loadPending(pendingSearch.value);
});
pendingClearButton.addEventListener('click', () => {
  clearFeedback();
  pendingSearch.value = '';
  loadPending('');
});
pendingRefreshButton.addEventListener('click', () => {
  clearFeedback();
  loadPending(pendingSearch.value);
});
pendingSearch.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  clearFeedback();
  loadPending(pendingSearch.value);
});

loadPending();
