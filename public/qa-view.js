// Shared rendering of a saved QA summary (PLAN F3 D33 "Mis QA" and F5
// "QA Shadow"), plus the review of a closed QA (PLAN F6). Both screens show
// the same sections and findings, so the labels and the finding layout live
// here once. Classic script (no build step): it exposes window.QaView and
// must load before the page script.
//
// Every value reaches the DOM through textContent: saved summaries are
// user data and are never parsed as HTML.
(function () {
  // Readable names for the summary keys the tool saves (F2).
  const CHECK_LABELS = {
    h1: 'H1',
    linkStatus: 'Link status',
    linksAdded: 'Requested links',
    textDesktop: 'Copy · Desktop',
    textMobile: 'Copy · Mobile',
    images: 'Images',
    anchors: 'Anchors',
  };

  const STATUS_LABELS = { pass: 'Passed', warn: 'Warning', fail: 'Failed', not_run: 'Not run' };

  // Failed first, then warnings: the order a reader looks for problems in.
  const STATUS_ORDER = { fail: 0, warn: 1, pass: 2, not_run: 3 };

  // QAs saved before `warn` existed stored the tool's orange H1 results as
  // `fail`. These are the exact result lines the tool paints orange.
  const LEGACY_WARNINGS = {
    h1: ['No visible H1 found, only sr-only H1 is present', 'H1 and sr-only H1 are different'],
  };

  const SEVERITY_CLASS = {
    Critical: 'qa-chip--critical',
    Failed: 'qa-chip--failed',
    Opportunity: 'qa-chip--opportunity',
  };

  const DEVICE_LABELS = { M: 'Mobile', D: 'Desktop', 'M/D': 'Mobile + Desktop' };

  function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function hasValue(value) {
    return value !== null && value !== undefined && value !== '';
  }

  function checkLabel(name) {
    return CHECK_LABELS[name] ?? String(name);
  }

  function statusLabel(status) {
    return STATUS_LABELS[status] ?? (hasValue(status) ? String(status) : '—');
  }

  // The status to show for one check: `warn` for the orange results, even
  // when an older record saved them as `fail`.
  function statusOf(name, check) {
    const status = check?.status;
    if (status === 'fail' && LEGACY_WARNINGS[name]?.includes(check?.result)) return 'warn';
    return status;
  }

  function statusRank(name, check) {
    return STATUS_ORDER[statusOf(name, check)] ?? 4;
  }

  function statusBadgeClass(status) {
    if (status === 'pass') return 'admin-badge--on';
    if (status === 'warn') return 'admin-badge--warn';
    if (status === 'fail') return 'admin-badge--off';
    return 'admin-badge--closed';
  }

  function chip(text, modifier = '', title = '') {
    const element = document.createElement('span');
    element.className = `qa-chip ${modifier}`.trim();
    element.textContent = text;
    if (title) element.title = title;
    return element;
  }

  // One finding as chips (bug id, severity, device) plus its text. Fields
  // that are empty are simply left out instead of showing dashes.
  function findingContent(item) {
    const wrap = document.createElement('span');
    wrap.className = 'qa-finding';
    if (!isPlainObject(item)) {
      wrap.textContent = String(item);
      return wrap;
    }
    if (hasValue(item.bugId)) wrap.append(chip(String(item.bugId), 'qa-chip--id', item.type ?? ''));
    if (hasValue(item.severity)) {
      wrap.append(chip(String(item.severity), SEVERITY_CLASS[item.severity] ?? ''));
    }
    if (hasValue(item.device)) {
      wrap.append(chip(String(item.device), 'qa-chip--device', DEVICE_LABELS[item.device] ?? ''));
    }
    const text = document.createElement('span');
    text.className = 'qa-finding__text';
    if (hasValue(item.text)) {
      text.textContent = String(item.text);
    } else if (!hasValue(item.bugId)) {
      // Unknown shape: show its own pairs rather than nothing.
      text.textContent = Object.entries(item)
        .map(([key, value]) => `${key}: ${value}`)
        .join(', ');
    }
    wrap.append(text);
    return wrap;
  }

  // Section header: readable name + status badge.
  function sectionHeading(name, check) {
    const status = statusOf(name, check);
    const heading = document.createElement('h4');
    const label = document.createElement('span');
    label.className = 'myqa-section__name';
    label.textContent = checkLabel(name);
    const badge = document.createElement('span');
    badge.className = `admin-badge ${statusBadgeClass(status)}`;
    badge.textContent = statusLabel(status);
    heading.append(label, badge);
    return heading;
  }

  // "2 failed · 3 passed · 2 not run" for the top of a summary.
  function overview(checks) {
    const counts = { fail: 0, warn: 0, pass: 0, not_run: 0 };
    for (const [name, check] of Object.entries(isPlainObject(checks) ? checks : {})) {
      const status = statusOf(name, check);
      if (Object.hasOwn(counts, status)) counts[status] += 1;
    }
    const line = document.createElement('p');
    line.className = 'qa-overview';
    line.append(
      chip(`${counts.fail} failed`, counts.fail > 0 ? 'qa-chip--failed' : ''),
      ...(counts.warn > 0 ? [chip(`${counts.warn} warning${counts.warn === 1 ? '' : 's'}`, 'qa-chip--warn')] : []),
      chip(`${counts.pass} passed`, 'qa-chip--passed'),
      chip(`${counts.not_run} not run`)
    );
    return line;
  }

  // A page URL as a link that fits one table cell: the visible text is cut
  // with an ellipsis by CSS and the full URL stays in the tooltip.
  function pageLink(url, { compact = true } = {}) {
    const value = String(url ?? '');
    if (!/^https?:\/\//i.test(value)) {
      const text = document.createElement('span');
      text.textContent = value || '—';
      return text;
    }
    const link = document.createElement('a');
    link.href = value;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.title = value;
    link.className = compact ? 'qa-url' : 'qa-url qa-url--full';
    link.textContent = value.replace(/^https?:\/\//i, '');
    return link;
  }

  // ── F6: the review of a closed QA (D10, D26/D27) ─────────────────────

  // The checklist column stores the 12 manual items plus this reserved key
  // holding the N/A marks of the tool's findings — one key per finding
  // ("<check>#<index>") whose value is the explanation or null (F5, D26).
  const NA_KEY = '_na';

  const STATE_BADGES = Object.freeze({
    passed: ['admin-badge--on', 'Passed'],
    bug: ['admin-badge--off', 'Bug'],
    'n/a': ['admin-badge--closed', 'N/A'],
  });

  // The N/A marks of a stored checklist, or null when it carries none.
  function naMarks(checklist) {
    const marks = isPlainObject(checklist) ? checklist[NA_KEY] : null;
    return isPlainObject(marks) ? marks : null;
  }

  // The N/A badge of a finding plus its optional explanation (D27), as a
  // fragment; null when the finding was not marked, so the caller skips it.
  function naMark(marks, key) {
    if (!isPlainObject(marks) || !Object.hasOwn(marks, key)) return null;
    const fragment = document.createDocumentFragment();
    const badge = document.createElement('span');
    badge.className = 'admin-badge admin-badge--closed';
    badge.textContent = 'N/A';
    fragment.append(badge);
    const explanation = marks[key];
    if (explanation !== null && explanation !== undefined && explanation !== '') {
      const note = document.createElement('p');
      note.className = 'admin-note';
      note.textContent = `N/A: ${explanation}`;
      fragment.append(note);
    }
    return fragment;
  }

  // D37: the Shadow's optional screenshot link of a bug item. Only http(s)
  // links become anchors; anything else is not shown.
  function screenshotLink(url) {
    const value = String(url ?? '');
    if (!/^https?:\/\//i.test(value)) return null;
    const link = document.createElement('a');
    link.href = value;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.className = 'qa-shot-link';
    link.title = value;
    link.textContent = 'Screenshot ↗';
    return link;
  }

  // The manual checklist of a closed QA (D15/D19): one line per item — its
  // id, its name, the stored state as a badge and, for a bug, the optional
  // screenshot link (D37). `names` labels the ids and also gives the order
  // to render them in (the server sends it in F0 order); without it the
  // stored order is kept and the reserved `_na` / `_shots` keys skipped.
  // Returns null when the record carries no checklist at all.
  function checklistList(checklist, names) {
    if (!isPlainObject(checklist)) return null;
    const labels =
      isPlainObject(names) && Object.keys(names).length > 0
        ? Object.keys(names)
        : Object.keys(checklist).filter((key) => !key.startsWith('_'));
    const shots = isPlainObject(checklist._shots) ? checklist._shots : {};
    const list = document.createElement('ul');
    list.className = 'myqa-findings';
    for (const itemId of labels) {
      const entry = document.createElement('li');
      const id = document.createElement('span');
      id.className = 'myqa-task-id';
      id.textContent = itemId;
      entry.append(id);
      const name = isPlainObject(names) ? names[itemId] : null;
      if (hasValue(name)) entry.append(` ${String(name)}`);
      // Only a state the server validates is a STATE_BADGES key: a lookup
      // through the prototype chain would turn "constructor" into a label.
      const state = Object.hasOwn(STATE_BADGES, checklist[itemId]) ? checklist[itemId] : null;
      const [badgeClass, label] = state
        ? STATE_BADGES[state]
        : ['admin-badge--closed', '—'];
      const badge = document.createElement('span');
      badge.className = `admin-badge ${badgeClass}`;
      badge.textContent = label;
      entry.append(' ', badge);
      const shot = Object.hasOwn(shots, itemId) ? screenshotLink(shots[itemId]) : null;
      if (shot) entry.append(' ', shot);
      list.append(entry);
    }
    return list;
  }

  // ── table-updates: the nine standard columns of every QA table ────────
  // Same headers and order everywhere (PLAN table-updates R1). A value the
  // record does not carry shows "—"; long text is cut by CSS and kept whole
  // in the tooltip.
  const STANDARD_COLUMNS = Object.freeze([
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

  // The API stores UTC: only append "Z" when there is no zone.
  function formatDate(value) {
    if (!hasValue(value)) return '—';
    const raw = String(value);
    const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`;
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? raw
      : date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  }

  // The Shadow's QA Status as a badge colour: the text is generated (D21)
  // and may be edited (D8), so anything unrecognised stays grey.
  function reviewStatusBadgeClass(text) {
    const value = String(text ?? '');
    if (value.startsWith('Passed')) return 'admin-badge--on';
    if (value.startsWith('Opportunity') || value.startsWith('Warning')) return 'admin-badge--warn';
    if (value.startsWith('Failed') || value.startsWith('Critical')) return 'admin-badge--off';
    return 'admin-badge--closed';
  }

  function textCell(value) {
    const cell = document.createElement('td');
    cell.textContent = hasValue(value) ? String(value) : '—';
    cell.title = cell.textContent;
    return cell;
  }

  // The nine cells of one record, in STANDARD_COLUMNS order. "Name" shows
  // the owner's email (R2). Reads ownerEmail, taskId, qaStatus, qaComment, closedByName, closedAt,
  // qaFixComment, createdAt and pageUrl.
  // table-updates R5: the saved lines (one per error) on one line joined by
  // ", "; "Pending" while a closed QA with errors waits for its owner.
  function fixCommentCell(record, closed) {
    if (hasValue(record.qaFixComment)) {
      return textCell(String(record.qaFixComment).split('\n').join(', '));
    }
    const cell = textCell(null);
    if (closed && Number(record.issueCount) > 0) {
      cell.textContent = 'Pending';
      cell.title = 'The owner has not marked the errors as FIXED or N/A yet.';
      cell.classList.add('qa-fix-pending');
    }
    return cell;
  }

  function standardCells(record) {
    const closed = hasValue(record.closedAt);

    const id = document.createElement('td');
    id.className = 'qa-cell-id';
    id.dataset.role = 'task-id';
    const idValue = document.createElement('span');
    idValue.className = 'myqa-task-id';
    idValue.textContent = record.taskId ?? '—';
    id.title = idValue.textContent;
    id.append(idValue);

    const status = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `admin-badge ${closed ? reviewStatusBadgeClass(record.qaStatus) : 'admin-badge--on'}`;
    badge.textContent = closed ? (hasValue(record.qaStatus) ? String(record.qaStatus) : 'Closed') : 'In progress';
    status.title = badge.textContent;
    status.append(badge);

    const link = document.createElement('td');
    link.append(pageLink(record.pageUrl));

    return [
      textCell(record.ownerEmail),
      id,
      status,
      textCell(closed ? record.qaComment : null),
      textCell(closed ? record.closedByName : null),
      textCell(closed ? formatDate(record.closedAt) : null),
      fixCommentCell(record, closed),
      textCell(formatDate(record.createdAt)),
      link,
    ];
  }

  window.QaView = {
    STANDARD_COLUMNS,
    standardCells,
    reviewStatusBadgeClass,
    formatDate,
    screenshotLink,
    checkLabel,
    statusLabel,
    statusOf,
    statusRank,
    statusBadgeClass,
    findingContent,
    sectionHeading,
    overview,
    pageLink,
    isPlainObject,
    naMarks,
    naMark,
    checklistList,
  };
})();
