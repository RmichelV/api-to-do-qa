// Shared code of the QA Shadow pages (PLAN F5, split in Fase 6b / D36):
// Queue (shadow.html), Review (shadow-review.html) and History
// (shadow-history.html). Classic script: it must load before the page's own
// script, after qa-view.js.
//
// The server owns every rule (D5, D10, D14, D21, D24, D26): these pages only
// render what it answers and show the message the API returns. Every string
// that reaches the DOM goes through textContent: notes, summaries and server
// messages are user data and are never parsed as HTML.
const API = '/api/qa-records';

// The BUGS.md criteria (D7), copied from src/services/qaBugCatalog.js.
// This copy only LABELS the checklist and previews the generated status
// and comment (D8): the server recomputes both from its own catalog when
// it closes the QA, so a stale copy here can never change the result.
const QA_BUGS = Object.freeze({
  'OPP-01': { name: 'Margins and paddings', type: 'Styling', severity: 'Opportunity' },
  'OPP-02': { name: 'Visual styling (colors, gradients, CTAs, links, content)', type: 'Styling', severity: 'Opportunity' },
  'FAIL-01': { name: 'Cropped images', type: 'Styling', severity: 'Failed' },
  'FAIL-02': { name: 'Image attributes: src', type: 'Images', severity: 'Failed' },
  'FAIL-03': { name: 'Image attributes: title', type: 'Images', severity: 'Failed' },
  'FAIL-04': { name: 'Image attributes: alt', type: 'Images', severity: 'Failed' },
  'FAIL-05': { name: 'Relative link', type: 'Links', severity: 'Failed' },
  'FAIL-06': { name: 'Broken links', type: 'Links', severity: 'Failed' },
  'FAIL-07': { name: 'Links not verified', type: 'Links', severity: 'Failed' },
  'FAIL-08': { name: 'Anchors not configured in Composer', type: 'Anchors', severity: 'Failed' },
  'FAIL-09': { name: 'Relative path with anchor', type: 'Anchors', severity: 'Failed' },
  'FAIL-10': { name: 'Double H1 tags', type: 'H1', severity: 'Failed' },
  'FAIL-11': { name: 'Incorrect H1 page title', type: 'H1', severity: 'Failed' },
  'FAIL-12': { name: 'Inventory: wrong number of vehicles', type: 'Inventory', severity: 'Failed' },
  'FAIL-13': { name: 'Inventory: wrong vehicle inventory', type: 'Inventory', severity: 'Failed' },
  'FAIL-14': { name: 'Inventory: wrong inventory style', type: 'Inventory', severity: 'Failed' },
  'FAIL-15': { name: 'Sitemap XML/HTML not enabled', type: 'SEO', severity: 'Failed' },
  'FAIL-16': { name: 'Lead source: incorrect Source field in forms', type: 'Forms', severity: 'Failed' },
  'FAIL-17': { name: 'FAQ Schema', type: 'SEO', severity: 'Failed' },
  'CRIT-01': { name: 'Missing copy', type: 'Copy', severity: 'Critical' },
  'CRIT-02': { name: 'Wrong copy', type: 'Copy', severity: 'Critical' },
  'CRIT-03': { name: 'Instructions not followed', type: 'Instructions', severity: 'Critical' },
});

// The manual checklist (D19): the bugs the tool does NOT check, in the
// order of the F0 table.
const MANUAL_ITEMS = [
  'OPP-01', 'OPP-02', 'FAIL-01', 'FAIL-11', 'FAIL-12', 'FAIL-13',
  'FAIL-14', 'FAIL-15', 'FAIL-16', 'FAIL-17', 'CRIT-02', 'CRIT-03',
];

const CHECK_STATES = [
  { value: 'passed', label: 'Passed' },
  { value: 'bug', label: 'Bug' },
  { value: 'n/a', label: 'N/A' },
];
const BUG_DEVICES = ['M', 'D', 'M/D'];
const SEVERITIES = ['Critical', 'Failed', 'Opportunity'];
const DESCRIPTION_MAX = 200; // same cap as the summary texts (D3)

const errorBox = document.getElementById('sh-error');
const successBox = document.getElementById('sh-success');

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

// One request to the API: the 401 of an expired session sends the Shadow
// to the login page, every other answer comes back with its body so the
// caller can show the message the server wrote.
async function api(method, path, payload) {
  const response = await fetch(path, {
    method,
    headers: payload === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const body = await response.json().catch(() => null);
  if (response.status === 401 && body?.error === 'unauthenticated') {
    redirectToLogin();
    return null;
  }
  return { status: response.status, ok: response.ok, body };
}

function fail(result) {
  showError(result.body?.message ?? `The server answered ${result.status}.`);
}

// The API stores UTC (design §4): only append "Z" when there is no zone.
function formatDate(value) {
  if (!value) return '—';
  const raw = String(value);
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString();
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fieldOrDash(value) {
  return value === null || value === undefined || value === '' ? '—' : String(value);
}

function linkCell(pageUrl) {
  const cell = document.createElement('td');
  cell.append(QaView.pageLink(pageUrl));
  return cell;
}

function actionButton(label, action, variant = 'ctrl-btn--link') {
  const button = document.createElement('button');
  button.type = 'button';
  // .ctrl-btn alone has no background and white text: always pair it with
  // a colour modifier from styles.css.
  button.className = `ctrl-btn ${variant}`;
  button.dataset.action = action;
  button.textContent = label;
  return button;
}

function textParagraph(className, text) {
  const paragraph = document.createElement('p');
  paragraph.className = className;
  paragraph.textContent = text;
  return paragraph;
}

// The three pages of the area (D36).
const SHADOW_PAGES = Object.freeze({
  queue: '/shadow.html',
  history: '/shadow-history.html',
  review: (id) => `/shadow-review.html?id=${encodeURIComponent(id)}`,
});
