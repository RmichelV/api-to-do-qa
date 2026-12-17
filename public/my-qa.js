// "My QA" screen (PLAN F3 / SPEC step 4): the session user's own saved QA
// of the month in progress and the Task ID correction. The server owns every
// rule — it cuts the month in Bolivia time (D13), returns only the records
// the session user owns, and answers 409 when the new Task ID is taken or
// the QA is already closed (F5). The client below only renders those answers:
// only the Task ID is sent (D12), never the note or the summary.
//
// F6 (SPEC step 7): "Ver" reads GET /api/qa-records/:id and, only when the
// QA is closed, adds the Shadow's review — status, comment, manual
// checklist and the N/A marks (D10) — plus a PDF built in the browser from
// exactly what the dialog shows. Every string reaches the DOM through
// textContent: summaries, notes and server messages are user data.
const API = '/api/qa-records/mine';
const TASK_ID_PATTERN = /^[A-Za-z]-\d+$/;

const errorBox = document.getElementById('mq-error');
const successBox = document.getElementById('mq-success');
const rows = document.getElementById('mq-records');
const emptyBox = document.getElementById('mq-empty');
const refreshButton = document.getElementById('mq-refresh');
// D33 read-only dialog: summary per section plus the note for the Shadow.
// F6 adds the Shadow's review (closed QA only, D10) and the PDF.
const viewDialog = document.getElementById('mq-view-dialog');
const viewTitle = document.getElementById('mq-view-title');
const viewUrl = document.getElementById('mq-view-url');
const viewNote = document.getElementById('mq-view-note');
const viewSections = document.getElementById('mq-view-sections');
const viewClose = document.getElementById('mq-view-close');
const viewBody = document.getElementById('mq-view-body');
const viewReview = document.getElementById('mq-view-review');
const viewStatus = document.getElementById('mq-view-status');
const viewComment = document.getElementById('mq-view-comment');
const viewChecklist = document.getElementById('mq-view-checklist');
const viewActions = document.getElementById('mq-view-actions');
const pdfButton = document.getElementById('mq-view-pdf');
// table-updates R5: the owner's QA Fix Comment, closed QA only.
const fixBlock = document.getElementById('mq-fix');
const fixHelp = document.getElementById('mq-fix-help');
const fixList = document.getElementById('mq-fix-items');
const fixActions = document.getElementById('mq-fix-actions');
const fixError = document.getElementById('mq-fix-error');
const fixSuccess = document.getElementById('mq-fix-success');
const fixSave = document.getElementById('mq-fix-save');

let records = [];
// The QA currently open in the dialog (F6): the PDF is built from it and
// only ever offered for a closed one.
let viewing = null;

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
  successBox.hidden = true;
}

function showSuccess(message) {
  successBox.textContent = message;
  successBox.hidden = false;
  errorBox.hidden = true;
}

function clearFeedback() {
  errorBox.textContent = '';
  errorBox.hidden = true;
  successBox.hidden = true;
}

function redirectToLogin() {
  window.location.href = '/login.html';
}

function actionButton(label, action, variant = 'ctrl-btn--link') {
  const button = document.createElement('button');
  button.type = 'button';
  // .ctrl-btn alone has no background and white text: always pair it with a
  // colour modifier from styles.css.
  button.className = `ctrl-btn ${variant}`;
  button.dataset.action = action;
  button.textContent = label;
  return button;
}

// D33: every row can open the read-only view of its saved QA.
function actionCell() {
  const cell = document.createElement('td');
  cell.className = 'qa-cell-action';
  const wrap = document.createElement('div');
  wrap.className = 'qa-actions';
  wrap.append(actionButton('View', 'ver'));
  cell.append(wrap);
  return cell;
}

// table-updates R1: the nine standard columns (qa-view.js), plus the
// actions. While the QA is open the ID cell keeps its "Edit Task ID".
function buildRow(record) {
  const row = document.createElement('tr');
  row.dataset.id = record.id;
  const cells = QaView.standardCells(record);
  if (!record.closedAt) {
    // A small pencil next to the ID, not a full-size button under it.
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'qa-edit-btn';
    edit.dataset.action = 'edit';
    edit.title = 'Edit Task ID';
    edit.setAttribute('aria-label', `Edit Task ID ${record.taskId}`);
    edit.textContent = '✎ Edit';
    cells[1].append(edit);
  }
  // table-updates R5: the same pencil on the QA Fix Comment of a closed QA
  // with errors; it opens the view right at the editor.
  if (record.closedAt && record.issueCount > 0) {
    const fix = document.createElement('button');
    fix.type = 'button';
    fix.className = 'qa-edit-btn';
    fix.dataset.action = 'fix';
    fix.title = 'Edit QA Fix Comment';
    fix.setAttribute('aria-label', `Edit QA Fix Comment of ${record.taskId}`);
    fix.textContent = '✎ Edit';
    // The text shrinks with an ellipsis; the pencil never leaves the cell.
    const text = document.createElement('span');
    text.className = 'qa-cell-fix__text';
    text.textContent = cells[6].textContent;
    const wrap = document.createElement('div');
    wrap.className = 'qa-cell-fix__wrap';
    wrap.append(text, fix);
    cells[6].classList.add('qa-cell-fix');
    cells[6].replaceChildren(wrap);
  }
  row.append(actionCell(), ...cells);
  return row;
}

function render() {
  rows.replaceChildren(...records.map(buildRow));
  emptyBox.hidden = records.length > 0;
}

// Inline editor: the Task ID cell becomes an input with Save / Cancel. Only
// this cell ever changes; the note and the summary are read-only (D12).
function startEdit(row, record) {
  const cell = row.querySelector('[data-role="task-id"]');
  if (!cell) return;

  const editor = document.createElement('div');
  editor.className = 'admin-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.value = record.taskId;
  input.setAttribute('aria-label', `Task ID for ${record.taskId}`);
  input.autocomplete = 'off';

  const save = actionButton('Save', 'save', 'ctrl-btn--pdf');
  const cancel = actionButton('Cancel', 'cancel', 'ctrl-btn--reset');
  editor.append(input, save, cancel);

  cell.replaceChildren(editor);
  input.focus();
  input.select();

  const cancelEdit = () => render();
  cancel.addEventListener('click', cancelEdit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') cancelEdit();
    if (event.key === 'Enter') save.click();
  });
  save.addEventListener('click', () => patchTaskId(record, input.value, save, cancel));
}

async function patchTaskId(record, rawTaskId, saveButton, cancelButton) {
  const taskId = rawTaskId.trim().toUpperCase();
  clearFeedback();
  if (!TASK_ID_PATTERN.test(taskId)) {
    showError('A Task ID looks like D-147856: one letter, a dash and numbers.');
    return;
  }

  saveButton.disabled = true;
  cancelButton.disabled = true;
  try {
    const response = await fetch(`/api/qa-records/${record.id}`, {
      method: "PATCH",
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId }),
    });
    const body = await response.json().catch(() => null);
    if (response.status === 401 && body?.error === 'unauthenticated') {
      redirectToLogin();
      return;
    }
    if (!response.ok) {
      // The server already says why (409 taken / 409 closed / 400 format).
      showError(body?.message ?? `The server answered ${response.status}.`);
      return;
    }
    showSuccess(`Task ID updated to ${body?.record?.taskId ?? taskId}.`);
    await loadRecords();
  } finally {
    saveButton.disabled = false;
    cancelButton.disabled = false;
  }
}

// ── D33 + F6: read-only view of the saved QA ───────────────────────────
// Sections and findings are drawn by QaView (qa-view.js), the same renderer
// as the QA Shadow screen; every string reaches the DOM through textContent,
// never as HTML. The list already carries `summary` and `note`, but the
// review fields only exist in GET /:id, so "Ver" re-reads the record (F6).
function textParagraph(className, text) {
  const paragraph = document.createElement('p');
  paragraph.className = className;
  paragraph.textContent = text;
  return paragraph;
}

// One block per section: readable name + status, the result line the
// panel shows and its findings (bugId · severity · device chips + text).
// `na` are the N/A marks the Shadow stored with the checklist (D26): a
// marked finding carries its badge and its explanation (D27).
function buildSection(name, check, na = null) {
  const section = document.createElement('section');
  section.className = 'myqa-section';
  section.append(QaView.sectionHeading(name, check));

  if (check?.result) section.append(textParagraph('myqa-section__result', String(check.result)));

  const items = Array.isArray(check?.items) ? check.items : [];
  if (items.length > 0) {
    const list = document.createElement('ul');
    list.className = 'myqa-findings';
    items.forEach((item, index) => {
      const entry = document.createElement('li');
      entry.append(QaView.findingContent(item));
      const mark = QaView.naMark(na, `${name}#${index}`);
      if (mark) entry.append(mark);
      list.append(entry);
    });
    section.append(list);
  }
  return section;
}

// F6: what "Ver" asks the server for. The list already has the summary and
// the note, but the review fields only exist in the detail endpoint (D10),
// so every "Ver" reads the record fresh — that way a QA closed since the
// list loaded opens with its result. 401 sends the user to the login page;
// any other answer is shown as-is and the dialog stays closed.
async function fetchRecord(id) {
  let response;
  try {
    response = await fetch(`/api/qa-records/${id}`);
  } catch {
    showError('Could not reach the server. Reload the page and try again.');
    return null;
  }
  const body = await response.json().catch(() => null);
  if (response.status === 401 && body?.error === 'unauthenticated') {
    redirectToLogin();
    return null;
  }
  if (!response.ok) {
    showError(body?.message ?? `The server answered ${response.status}.`);
    return null;
  }
  return body?.record ?? null;
}

// The QA Status as a coloured badge: the server text is generated (D21) and
// the Shadow may have edited it (D8), so anything unrecognised stays grey.
function statusBadge(text) {
  const value = String(text ?? '');
  let variant = 'admin-badge--closed';
  if (value.startsWith('Passed')) variant = 'admin-badge--on';
  else if (value.startsWith('Opportunity') || value.startsWith('Warning')) variant = 'admin-badge--warn';
  else if (value.startsWith('Failed') || value.startsWith('Critical')) variant = 'admin-badge--off';
  return `admin-badge ${variant}`;
}

// F6: the review of a closed QA (D10). While the QA is open the section
// and the PDF button stay hidden, so the dialog is exactly the D33 view.
function renderReview(record) {
  const closed = Boolean(record.closedAt);
  viewReview.hidden = !closed;
  viewActions.hidden = !closed;
  if (!closed) return;

  viewStatus.textContent = record.qaStatus ? String(record.qaStatus) : '—';
  viewStatus.className = statusBadge(record.qaStatus);

  viewComment.textContent = record.qaComment ? String(record.qaComment) : 'No comment was left.';
  viewComment.classList.toggle('admin-note', !record.qaComment);

  const list = QaView.checklistList(record.checklist, record.checklistNames);
  viewChecklist.replaceChildren(
    list ?? textParagraph('admin-empty', 'This QA has no stored manual checklist.')
  );
}

function renderView(record) {
  viewTitle.textContent = record.taskId;
  viewUrl.replaceChildren(QaView.pageLink(record.pageUrl, { compact: false }));
  viewNote.textContent = record.note
    ? String(record.note)
    : 'No note was left for the QA Shadow.';
  viewNote.classList.toggle('admin-note', !record.note);

  const na = QaView.naMarks(record.checklist);
  const checks = record.summary?.checks;
  if (QaView.isPlainObject(checks)) {
    // Failed sections first: that is what the reader is looking for.
    const entries = Object.entries(checks).sort(
      ([nameA, a], [nameB, b]) => QaView.statusRank(nameA, a) - QaView.statusRank(nameB, b)
    );
    const grid = document.createElement('div');
    grid.className = 'qa-sections';
    grid.append(...entries.map(([name, check]) => buildSection(name, check, na)));
    viewSections.replaceChildren(QaView.overview(checks), grid);
  } else {
    viewSections.replaceChildren(textParagraph('admin-empty', 'This QA has no saved summary.'));
  }

  renderReview(record);
  renderFixEditor(record);
}

// ── table-updates R5: the QA Fix Comment ───────────────────────────────
// One row per error of the closed QA (from qa_record_bugs, via fixItems):
// FIXED, or N/A with its reason. Save is enabled only when every error is
// marked; the server repeats every rule (409 open / no errors, 404 owner).
let fixMarks = [];

function fixFeedback(errorText = null, successText = null) {
  fixError.textContent = errorText ?? '';
  fixError.hidden = !errorText;
  fixSuccess.textContent = successText ?? '';
  fixSuccess.hidden = !successText;
}

function fixComplete() {
  return fixMarks.length > 0 && fixMarks.every((mark) => mark.status === 'fixed' || (mark.status === 'na' && mark.reason.trim() !== ''));
}

function fixToggle(label, pressed, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `qa-fix-toggle qa-fix-toggle--${label === 'FIXED' ? 'fixed' : 'na'}`;
  button.textContent = label;
  button.setAttribute('aria-pressed', String(pressed));
  button.addEventListener('click', onClick);
  return button;
}

function renderFixItems() {
  fixList.replaceChildren(
    ...fixMarks.map((mark, index) => {
      const item = document.createElement('li');
      item.className = 'qa-fix-item';

      const label = document.createElement('div');
      label.className = 'qa-fix-item__label';
      const code = document.createElement('span');
      code.className = 'qa-fix-item__code';
      code.textContent = mark.bugId;
      const text = document.createElement('span');
      text.textContent = ` · ${mark.device} · ${mark.description}`;
      label.append(code, text);

      // Pressing the marked option again leaves the error unmarked.
      const choose = (status) => () => {
        mark.status = mark.status === status ? null : status;
        if (mark.status !== 'na') mark.reason = '';
        fixFeedback();
        renderFixItems();
        if (mark.status === 'na') fixList.children[index]?.querySelector('input')?.focus();
      };
      const toggles = document.createElement('div');
      toggles.className = 'qa-fix-item__toggles';
      toggles.append(
        fixToggle('FIXED', mark.status === 'fixed', choose('fixed')),
        fixToggle('N/A', mark.status === 'na', choose('na'))
      );
      item.append(label, toggles);

      if (mark.status === 'na') {
        const reason = document.createElement('input');
        reason.type = 'text';
        reason.className = 'qa-fix-item__reason';
        reason.maxLength = 500;
        reason.placeholder = 'Why is it N/A?';
        reason.setAttribute('aria-label', `Why ${mark.bugId} is N/A`);
        reason.value = mark.reason;
        reason.addEventListener('input', () => {
          mark.reason = reason.value;
          fixSave.disabled = !fixComplete();
        });
        item.append(reason);
      }
      return item;
    })
  );
  fixSave.disabled = !fixComplete();
}

function renderFixEditor(record) {
  const items = record.closedAt ? record.fixItems ?? [] : [];
  fixBlock.hidden = !record.closedAt;
  fixFeedback();
  fixMarks = items.map((item) => ({ ...item, reason: item.reason ?? '' }));
  const hasIssues = fixMarks.length > 0;
  fixHelp.textContent = hasIssues
    ? 'Mark every error as FIXED, or N/A with the reason it does not apply. You can change it later.'
    : 'No issues to fix: the QA Shadow did not report any error.';
  fixList.hidden = !hasIssues;
  fixActions.hidden = !hasIssues;
  renderFixItems();
}

async function saveFixComment() {
  if (!viewing?.closedAt || !fixComplete()) return;
  const record = viewing;
  fixFeedback();
  fixSave.disabled = true;
  try {
    const response = await fetch(`/api/qa-records/${record.id}/fix-comment`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: fixMarks.map((mark) =>
          mark.status === 'na' ? { id: mark.id, status: 'na', reason: mark.reason } : { id: mark.id, status: 'fixed' }
        ),
      }),
    });
    const body = await response.json().catch(() => null);
    if (response.status === 401 && body?.error === 'unauthenticated') {
      redirectToLogin();
      return;
    }
    if (!response.ok) {
      fixFeedback(body?.message ?? `The server answered ${response.status}.`);
      return;
    }
    viewing = { ...record, ...body.record };
    renderFixEditor(viewing);
    fixFeedback(null, 'Fix comment saved.');
    await loadRecords();
  } catch {
    fixFeedback('Could not reach the server. Try again.');
  } finally {
    fixSave.disabled = !fixComplete();
  }
}

fixSave.addEventListener('click', saveFixComment);

// `atFix`: the QA Fix Comment pencil opens the same view, scrolled to
// the editor at its end.
async function openView(record, { atFix = false } = {}) {
  clearFeedback();
  const detail = await fetchRecord(record.id);
  if (!detail) return;
  viewing = detail;
  renderView(detail);
  if (typeof viewDialog.showModal === 'function') viewDialog.showModal();
  else viewDialog.setAttribute('open', '');
  if (atFix && !fixBlock.hidden) {
    fixBlock.scrollIntoView({ block: 'start' });
    fixList.querySelector('button')?.focus({ preventScroll: true });
  }
}

// ── F6: the PDF of a closed QA ─────────────────────────────────────────
// Built in the browser from #mq-view-body, i.e. from exactly what the
// dialog shows, with the same html2pdf bundle index.html uses for its own
// report. textContent everywhere: the saved data is never markup.
function downloadPdf(record) {
  if (typeof html2pdf !== 'function') {
    // The message box sits behind the modal, so close the dialog first.
    closeView();
    showError('The PDF library is not available yet. Reload the page and try again.');
    return;
  }

  const container = document.createElement('div');

  const header = document.createElement('div');
  header.style.marginBottom = '20px';
  const title = document.createElement('h1');
  title.textContent = `QA Report · ${record.taskId}`;
  title.style.textAlign = 'center';
  const meta = document.createElement('p');
  meta.textContent = `Generated ${new Date().toLocaleString()}`;
  header.append(title, meta);

  container.append(header, viewBody.cloneNode(true));

  const options = {
    margin: 0.5,
    filename: `qa-${record.taskId}.pdf`,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'in', format: 'letter', orientation: 'portrait' },
  };

  html2pdf().set(options).from(container).save();
}

// Closing the dialog forgets the record it was showing (F6: the PDF is
// built from that one).
function closeView() {
  if (typeof viewDialog.close === 'function') viewDialog.close();
  else viewDialog.removeAttribute('open');
  viewing = null;
}

viewClose.addEventListener('click', closeView);

// F6: the download belongs to a CLOSED QA only (D2) — the button is hidden
// for an open one, and this guard repeats the rule rather than trusting it.
pdfButton.addEventListener('click', () => {
  if (!viewing?.closedAt) return;
  downloadPdf(viewing);
});

rows.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const row = button.closest('tr');
  const record = records.find((entry) => entry.id === row?.dataset.id);
  if (!record) return;

  if (button.dataset.action === 'edit') startEdit(row, record);
  if (button.dataset.action === 'fix') openView(record, { atFix: true });
  if (button.dataset.action === 'ver') openView(record);
});

async function loadRecords() {
  const response = await fetch("/api/qa-records/mine");
  const body = await response.json().catch(() => null);
  if (response.status === 401 && body?.error === 'unauthenticated') {
    redirectToLogin();
    return;
  }
  if (!response.ok) {
    showError(body?.message ?? `The server answered ${response.status}.`);
    return;
  }
  records = body?.records ?? [];
  render();
}

refreshButton.addEventListener('click', () => {
  clearFeedback();
  loadRecords();
});

loadRecords();
