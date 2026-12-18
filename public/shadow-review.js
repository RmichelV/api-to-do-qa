// QA Shadow · Review (shadow-review.html?id=…): the review form of one QA
// (D8, D19, D21, D24, D26, D27), or a closed QA read-only. Shared helpers
// come from shadow-common.js.
const reviewSection = document.getElementById('sh-review');
const reviewTitle = document.getElementById('sh-review-title');
const reviewBack = document.getElementById('sh-review-back');
const reviewUrl = document.getElementById('sh-review-url');
const reviewWomsTaskLink = document.getElementById('sh-review-woms-task-link');
const reviewOwner = document.getElementById('sh-review-owner');
const reviewClosed = document.getElementById('sh-review-closed');
const reviewNote = document.getElementById('sh-review-note');
const reviewSummary = document.getElementById('sh-review-summary');
const reviewChecklist = document.getElementById('sh-review-checklist');
const statusInput = document.getElementById('sh-status');
const commentInput = document.getElementById('sh-comment');
const saveButton = document.getElementById('sh-save');
const closeButton = document.getElementById('sh-close');

// The record on screen and how: "edit" (a QA this Shadow took, D10) or
// "view" (a closed one from the history, read-only).
let current = null;
let mode = 'edit';
// D8: only the fields the Shadow actually typed are sent; the others stay
// with the generated value the server computes from its own catalog.
let statusDirty = false;
let commentDirty = false;

// ── The tool summary, with the N/A mark of a finding (D26/D27) ─────────

function explanationParagraph(value) {
  if (value === null || value === undefined || value === '') return null;
  const paragraph = document.createElement('p');
  paragraph.className = 'admin-note';
  paragraph.textContent = `N/A: ${value}`;
  return paragraph;
}

// One finding of a check. The N/A control only exists for a finding that
// would otherwise count (D26): one with no BUGS.md id never reaches the
// status, so it can never be N/A either — the server refuses that with a
// 400.
function buildFinding(checkName, item, index, { editable, na }) {
  const key = `${checkName}#${index}`;
  const entry = document.createElement('li');
  entry.dataset.naKey = key;

  entry.append(QaView.findingContent(item));

  const countable = isPlainObject(item) && Boolean(QA_BUGS[item.bugId]);
  const marked = Boolean(na && Object.hasOwn(na, key));

  const badge = document.createElement('span');
  badge.className = 'admin-badge admin-badge--closed';
  badge.textContent = 'N/A';
  badge.dataset.naBadge = '';
  badge.hidden = !marked;
  entry.append(badge);

  if (editable && countable) {
    entry.dataset.na = marked ? 'true' : 'false';

    const button = actionButton(marked ? 'Undo N/A' : 'Mark N/A', 'na');
    entry.append(button);

    // The explanation is optional (D27): "si quiere puede explicar, no
    // quiero hacerlo muy pesado".
    const row = document.createElement('div');
    row.className = 'admin-row';
    row.dataset.naExplanation = '';
    row.hidden = !marked;
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 200;
    input.placeholder = 'Why is this N/A? (optional)';
    input.setAttribute('aria-label', `Why is ${key} N/A? (optional)`);
    if (marked && na[key]) input.value = String(na[key]);
    row.append(input);
    entry.append(row);
    return entry;
  }

  const explanation = explanationParagraph(marked ? na[key] : null);
  if (explanation) entry.append(explanation);
  return entry;
}

function buildSection(name, check, options) {
  const section = document.createElement('section');
  section.className = 'myqa-section';

  section.append(QaView.sectionHeading(name, check));

  if (check?.result) {
    const result = document.createElement('p');
    result.className = 'myqa-section__result';
    result.textContent = String(check.result);
    section.append(result);
  }

  const items = Array.isArray(check?.items) ? check.items : [];
  if (items.length > 0) {
    const list = document.createElement('ul');
    list.className = 'myqa-findings';
    items.forEach((item, index) => list.append(buildFinding(name, item, index, options)));
    section.append(list);
  }
  return section;
}

// The summary of the record on screen: editable while reviewing, read-only
// for a closed QA (where the stored N/A marks are shown as they were saved).
function renderSummary(record, { editable, na = null }) {
  const checks = record?.summary?.checks;
  if (!isPlainObject(checks)) {
    reviewSummary.replaceChildren(textParagraph('admin-empty', 'This QA has no saved summary.'));
    return;
  }
  // Failed sections first: that is where the Shadow has work to do. The
  // N/A keys stay `<check>#<index>`, so the order changes nothing the
  // server sees.
  const entries = Object.entries(checks).sort(
    ([nameA, a], [nameB, b]) => QaView.statusRank(nameA, a) - QaView.statusRank(nameB, b)
  );
  const grid = document.createElement('div');
  grid.className = 'qa-sections';
  grid.append(...entries.map(([name, check]) => buildSection(name, check, { editable, na })));
  reviewSummary.replaceChildren(QaView.overview(checks), grid);
}

// ── The manual checklist (D15/D19/D21/D24) ─────────────────────────────

function selectedState(itemId) {
  return reviewChecklist.querySelector(`input[name="sh-${itemId}"]:checked`)?.value ?? null;
}

function deviceValue(itemId) {
  return reviewChecklist.querySelector(`input[name="sh-dev-${itemId}"]:checked`)?.value ?? '';
}

// One segmented control: radios styled as joined buttons (.qa-seg).
function segmented(name, options, selected, label) {
  const group = document.createElement('div');
  group.className = 'qa-seg';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  for (const option of options) {
    const wrap = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = option.value;
    input.checked = selected === option.value;
    const text = document.createElement('span');
    text.textContent = option.label;
    wrap.append(input, text);
    group.append(wrap);
  }
  return group;
}

function buildChecklistRow(itemId, state, { editable, device: savedDevice = '', shot: savedShot = '' }) {
  const row = document.createElement('tr');

  const item = document.createElement('td');
  const id = document.createElement('span');
  id.className = 'myqa-task-id';
  id.textContent = itemId;
  const name = document.createElement('span');
  name.textContent = ` ${QA_BUGS[itemId]?.name ?? ''}`;
  item.append(id, name);

  const result = document.createElement('td');
  result.className = 'qa-nowrap';
  const device = document.createElement('td');
  device.className = 'qa-nowrap';
  const screenshot = document.createElement('td');

  if (!editable) {
    // Read-only (a closed QA): the state as a badge. The device of a
    // manual bug lives in its comment line (D20), not in this shape.
    const option = CHECK_STATES.find((entry) => entry.value === state);
    if (option) {
      const badge = document.createElement('span');
      const badgeClass =
        option.value === 'passed' ? 'admin-badge--on'
          : option.value === 'bug' ? 'admin-badge--off'
            : 'admin-badge--closed';
      badge.className = `admin-badge ${badgeClass}`;
      badge.textContent = option.label;
      result.append(badge);
    } else {
      result.textContent = '—';
    }
    device.textContent = '—';
    const link = state === 'bug' ? QaView.screenshotLink(savedShot) : null;
    if (link) screenshot.append(link);
    else screenshot.textContent = '—';
    row.append(item, result, device, screenshot);
    return row;
  }

  result.append(segmented(`sh-${itemId}`, CHECK_STATES, state, `Result for ${itemId}`));

  // D21: the device only matters for a Bug, so its choice appears with the
  // "Bug" button and a short hint stands in for it otherwise.
  const devices = segmented(
    `sh-dev-${itemId}`,
    BUG_DEVICES.map((value) => ({ value, label: value })),
    state === 'bug' ? savedDevice : '',
    `Device for ${itemId}`
  );
  devices.classList.add('qa-seg--device');
  devices.dataset.device = itemId;
  devices.hidden = state !== 'bug';
  const hint = document.createElement('span');
  hint.className = 'qa-device-hint';
  hint.dataset.deviceHint = itemId;
  hint.textContent = '—';
  hint.hidden = state === 'bug';
  device.append(devices, hint);

  // D37: an optional link to a screenshot of the error, also only for a Bug.
  const shotInput = document.createElement('input');
  shotInput.type = 'url';
  shotInput.className = 'qa-shot-input';
  shotInput.dataset.shot = itemId;
  shotInput.placeholder = 'https://… (optional)';
  shotInput.setAttribute('aria-label', `Screenshot link for ${itemId} (optional)`);
  shotInput.maxLength = 500;
  shotInput.value = state === 'bug' ? savedShot : '';
  shotInput.hidden = state !== 'bug';
  const shotHint = document.createElement('span');
  shotHint.className = 'qa-device-hint';
  shotHint.dataset.shotHint = itemId;
  shotHint.textContent = '—';
  shotHint.hidden = state === 'bug';
  screenshot.append(shotInput, shotHint);

  row.append(item, result, device, screenshot);
  return row;
}

function renderChecklist(record, { editable }) {
  const stored = isPlainObject(record?.checklist) ? record.checklist : {};
  const devices = isPlainObject(record?.bugDevices) ? record.bugDevices : {};
  const shots = isPlainObject(stored._shots) ? stored._shots : {};
  reviewChecklist.replaceChildren(
    ...MANUAL_ITEMS.map((itemId) =>
      buildChecklistRow(itemId, stored[itemId], {
        editable,
        device: devices[itemId] ?? '',
        shot: shots[itemId] ?? '',
      })
    )
  );
}

// ── The status and comment the server will generate (D8 preview) ───────
// Shown before closing so the Shadow knows what they are confirming. The
// server recomputes both from its own catalog: a field the Shadow edited
// is sent, a field they left alone is not (D7/D20/D21).

function isMarkedNa(key) {
  for (const entry of reviewSummary.querySelectorAll('li[data-na-key]')) {
    if (entry.dataset.naKey === key) return entry.dataset.na === 'true';
  }
  return false;
}

// The same bugs the server builds at closure: the tool's findings of the
// saved summary (minus the ones marked N/A) and then the manual items
// marked as Bug, in F0 order.
function currentBugs() {
  const bugs = [];
  for (const [checkName, check] of Object.entries(current?.summary?.checks ?? {})) {
    const items = Array.isArray(check?.items) ? check.items : [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!isPlainObject(item)) continue;
      const info = QA_BUGS[item.bugId];
      if (!info) continue;
      if (isMarkedNa(`${checkName}#${index}`)) continue;
      bugs.push({
        device: BUG_DEVICES.includes(item.device) ? item.device : 'D',
        type: info.type,
        severity: info.severity,
        description: String(item.text ?? info.name).slice(0, DESCRIPTION_MAX),
      });
    }
  }
  for (const itemId of MANUAL_ITEMS) {
    if (selectedState(itemId) !== 'bug') continue;
    const info = QA_BUGS[itemId];
    bugs.push({
      device: deviceValue(itemId) || '—',
      type: info.type,
      severity: info.severity,
      description: info.name,
    });
  }
  return bugs;
}

function previewFromBugs(bugs) {
  if (bugs.length === 0) return { status: 'Passed', comment: null };
  const counts = { Critical: 0, Failed: 0, Opportunity: 0 };
  for (const bug of bugs) counts[bug.severity] += 1;
  const status =
    bugs.length === 1
      ? bugs[0].severity
      : SEVERITIES.filter((severity) => counts[severity] > 0)
          .map((severity) => `${severity} (${counts[severity]})`)
          .join(', ');
  const comment = bugs
    .map((bug) => `${bug.device} / ${bug.type} / ${bug.severity} / ${bug.description}`)
    .join('\n');
  return { status, comment };
}

// The preview fills the fields the Shadow has NOT typed yet, so their own
// edits are never overwritten while they work.
function recomputePreview() {
  if (mode !== 'edit' || !current) return;
  const preview = previewFromBugs(currentBugs());
  if (!statusDirty) statusInput.value = preview.status;
  if (!commentDirty) commentInput.value = preview.comment ?? '';
}

// ── What the screen sends ──────────────────────────────────────────────

// The payload is the WHOLE state of the form: what is not sent is what the
// server generates (D7/D8), and a field left out never keeps a value the
// form no longer shows.
function buildPayload() {
  const checklist = {};
  const bugDevices = {};
  for (const itemId of MANUAL_ITEMS) {
    const state = selectedState(itemId);
    if (!state) continue;
    checklist[itemId] = state;
    if (state === 'bug') {
      const device = deviceValue(itemId);
      if (device) bugDevices[itemId] = device;
    }
  }
  const payload = { checklist };
  if (Object.keys(bugDevices).length > 0) payload.bugDevices = bugDevices;

  // D37: the screenshot links of the items marked as Bug, when given.
  const screenshots = {};
  for (const itemId of MANUAL_ITEMS) {
    if (checklist[itemId] !== 'bug') continue;
    const value = reviewChecklist.querySelector(`input[data-shot="${itemId}"]`)?.value.trim();
    if (value) screenshots[itemId] = value;
  }
  if (Object.keys(screenshots).length > 0) payload.screenshots = screenshots;

  const naFindings = {};
  for (const entry of reviewSummary.querySelectorAll('li[data-na-key]')) {
    if (entry.dataset.na !== 'true') continue;
    const input = entry.querySelector('input[type="text"]');
    naFindings[entry.dataset.naKey] = input ? input.value.trim() : '';
  }
  if (Object.keys(naFindings).length > 0) payload.naFindings = naFindings;

  if (statusDirty) payload.qaStatus = statusInput.value;
  if (commentDirty) payload.qaComment = commentInput.value;
  return payload;
}

function setBusy(busy) {
  saveButton.disabled = busy;
  closeButton.disabled = busy;
}

// ── Opening a record ───────────────────────────────────────────────────

function showRecordHead(record) {
  reviewTitle.textContent = `${mode === 'edit' ? 'Reviewing' : 'Closed QA'} ${record.taskId}`;
  reviewUrl.replaceChildren(QaView.pageLink(record.pageUrl, { compact: false }));
  reviewWomsTaskLink.hidden = !record.womsTaskLink;
  reviewWomsTaskLink.replaceChildren(
    ...(record.womsTaskLink
      ? [document.createTextNode('WOMS/PA Task Link: '), QaView.pageLink(record.womsTaskLink, { compact: false })]
      : [])
  );
  reviewOwner.textContent = record.ownerFullName ? `Owner: ${record.ownerFullName}` : 'Owner: —';
  reviewNote.textContent = record.note
    ? String(record.note)
    : 'No note was left for the QA Shadow.';
}

function openReview(record) {
  current = record;
  mode = 'edit';
  statusDirty = false;
  commentDirty = false;

  reviewSection.hidden = false;
  reviewBack.textContent = 'Back to the queue';
  reviewClosed.hidden = true;
  showRecordHead(record);
  // The queue hands back this Shadow's saved draft (checklist, N/A marks,
  // devices, status/comment), so "Guardar avance" survives a reload.
  const stored = isPlainObject(record.checklist) ? record.checklist : {};
  renderSummary(record, { editable: true, na: isPlainObject(stored._na) ? stored._na : null });
  renderChecklist(record, { editable: true });
  statusInput.disabled = false;
  commentInput.disabled = false;
  // A saved status/comment draft was an edit of the Shadow (D8): keep it
  // instead of letting the preview overwrite it.
  statusDirty = typeof record.qaStatus === 'string' && record.qaStatus !== '';
  commentDirty = typeof record.qaComment === 'string';
  statusInput.value = statusDirty ? record.qaStatus : '';
  commentInput.value = commentDirty ? record.qaComment : '';
  saveButton.hidden = false;
  closeButton.hidden = false;
  recomputePreview();
  reviewSection.scrollIntoView({ block: 'start' });
}

// A closed QA from the history, read-only: the stored status, comment,
// checklist and N/A marks, with nothing to send.
function openClosed(record) {
  current = record;
  mode = 'view';
  statusDirty = false;
  commentDirty = false;

  reviewSection.hidden = false;
  reviewBack.textContent = 'Back to the history';
  reviewClosed.hidden = false;
  reviewClosed.textContent =
    `Closed ${formatDate(record.closedAt)} · ` +
    `Critical ${record.criticalCount ?? 0} · Failed ${record.failedCount ?? 0} · ` +
    `Opportunity ${record.opportunityCount ?? 0}`;
  showRecordHead(record);
  const stored = isPlainObject(record.checklist) ? record.checklist : {};
  renderSummary(record, { editable: false, na: isPlainObject(stored._na) ? stored._na : null });
  renderChecklist(record, { editable: false });
  statusInput.disabled = true;
  commentInput.disabled = true;
  statusInput.value = record.qaStatus ?? '';
  commentInput.value = record.qaComment ?? '';
  saveButton.hidden = true;
  closeButton.hidden = true;
  reviewSection.scrollIntoView({ block: 'start' });
}

// ── The two actions of the form ────────────────────────────────────────

async function saveProgress() {
  if (!current || mode !== 'edit') return;
  clearFeedback();
  const payload = buildPayload();
  setBusy(true);
  try {
    const result = await api('PATCH', `${API}/${current.id}/review`, payload);
    if (!result) return;
    if (!result.ok) {
      fail(result);
      return;
    }
    showSuccess('Progress saved. The QA stays open and yours.');
  } finally {
    setBusy(false);
  }
}

async function closeQa() {
  if (!current || mode !== 'edit') return;
  clearFeedback();
  const payload = buildPayload();
  setBusy(true);
  try {
    const result = await api('POST', `${API}/${current.id}/close`, payload);
    if (!result) return;
    if (!result.ok) {
      fail(result);
      return;
    }
    const closed = result.body?.record;
    const params = new URLSearchParams({
      closed: closed?.taskId ?? current.taskId,
      status: closed?.qaStatus ?? '',
    });
    window.location.href = `${SHADOW_PAGES.history}?${params}`;
  } finally {
    setBusy(false);
  }
}

// ── Events ─────────────────────────────────────────────────────────────

// D26: one button per finding turns it into an N/A (and back), revealing
// the optional explanation (D27).
reviewSummary.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action="na"]');
  if (!button || mode !== 'edit') return;
  const entry = button.closest('li[data-na-key]');
  if (!entry) return;

  const marked = entry.dataset.na === 'true';
  entry.dataset.na = marked ? 'false' : 'true';
  button.textContent = marked ? 'Mark N/A' : 'Undo N/A';
  const badge = entry.querySelector('[data-na-badge]');
  if (badge) badge.hidden = marked;
  const explanation = entry.querySelector('[data-na-explanation]');
  if (explanation) explanation.hidden = marked;
  if (!marked) entry.querySelector('input[type="text"]')?.focus();
  recomputePreview();
});

reviewChecklist.addEventListener('change', (event) => {
  const target = event.target;
  if (!target.matches('input[type="radio"]')) return;
  if (!target.name.startsWith('sh-dev-')) {
    // A result changed: show the device choice only for a Bug (D21) and
    // forget the device when the item stops being one.
    const row = target.closest('tr');
    const devices = row?.querySelector('[data-device]');
    const hint = row?.querySelector('[data-device-hint]');
    const isBug = target.value === 'bug';
    if (devices) {
      devices.hidden = !isBug;
      if (!isBug) devices.querySelectorAll('input').forEach((input) => { input.checked = false; });
    }
    if (hint) hint.hidden = isBug;
    // D37: the screenshot link follows the same rule as the device.
    const shot = row?.querySelector('input[data-shot]');
    const shotHint = row?.querySelector('[data-shot-hint]');
    if (shot) {
      shot.hidden = !isBug;
      if (!isBug) shot.value = '';
    }
    if (shotHint) shotHint.hidden = isBug;
  }
  recomputePreview();
});

statusInput.addEventListener('input', () => {
  statusDirty = true;
});
commentInput.addEventListener('input', () => {
  commentDirty = true;
});

saveButton.addEventListener('click', saveProgress);
closeButton.addEventListener('click', closeQa);
reviewBack.addEventListener('click', () => {
  window.location.href = mode === 'view' ? SHADOW_PAGES.history : SHADOW_PAGES.queue;
});

// ── Loading the QA of the URL ──────────────────────────────────────────
// No new endpoint (Fase 6b): an open QA comes from the queue, which already
// carries this Shadow's draft; a closed one from the history. Anything else
// is not this Shadow's to review.
async function findRecord(id, path) {
  const result = await api('GET', path);
  if (!result) return { done: true };
  if (!result.ok) {
    fail(result);
    return { done: true };
  }
  return { record: (result.body?.records ?? []).find((entry) => entry.id === id) };
}

function showNotFound(message) {
  reviewSection.hidden = false;
  reviewTitle.textContent = 'QA not available';
  reviewBack.textContent = 'Back to the queue';
  for (const element of reviewSection.querySelectorAll('.myqa-view__block, #sh-review-actions')) {
    element.hidden = true;
  }
  showError(message);
}

async function loadFromUrl() {
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    showNotFound('No QA was chosen. Pick one from the queue.');
    return;
  }
  const open = await findRecord(id, API);
  if (open.done) return;
  if (open.record) {
    if (!open.record.reviewerId) {
      showNotFound('Take this QA from the queue before reviewing it.');
      return;
    }
    openReview(open.record);
    return;
  }
  const closed = await findRecord(id, `${API}/history`);
  if (closed.done) return;
  if (closed.record) {
    openClosed(closed.record);
    return;
  }
  showNotFound('This QA is not in your queue or your history.');
}

loadFromUrl();

