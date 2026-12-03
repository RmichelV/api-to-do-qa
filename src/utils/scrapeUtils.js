/**
 * scrapeUtils.js
 * Extracts and cleans .ddc-wrapper content using fetch + cheerio.
 * No browser — works with SSR (server-side rendered) content.
 */

import { load } from 'cheerio';
import { buildBrowserHeaders } from './stealth.js';
import { normalizeText } from './normalization.js';

// Selectors to remove inside the wrapper (inventory, maps, forms, UI)
const CLEANUP_SELECTORS = [
  "[data-name^='inventory-search-results-page-filters-sort-']",
  "[data-name^='inventory-search-results-facets-']",
  '#inventory-results1-app-root', '#inventory-search1-app-root',
  '#inventory-filters1-app-root', '#inventory-facets1-app-root',
  '#kbb-leaddriver-search', "[data-name^='form-centered']",
  "[data-widget-name='contact-form']", "[data-name^='map-hours']",
  "[data-name='map-1']", "[data-widget-name='map-dynamic']",
  '.facetmulti.BLANK', '#compareForm', '.ws-inv-text-search',
  '.ws-inv-filters', '.ws-inv-facets', '.srp-wrapper-facets',
  'header', 'footer', '.global-header', '.global-footer',
  '.site-header', '.site-footer', '.ddc-header', '.ddc-footer',
  'nav', '.primary-nav', '.site-nav', '.breadcrumbs', '.bread-crumbs',
  '.topbar', '.sitewide-bar', '.cookie-banner', '#onetrust-banner-sdk',
  '[role="dialog"]', '.notification-banner', '.promo-banner',
  '[data-widget-name="chat"]', '.chat-widget', '.ws-hours', '.ws-social', '.ws-share',
  '.ddc-tracking',
  'script', 'style', 'noscript',
];

/**
 * Downloads the HTML from the URL and returns the cheerio $ object + raw html.
 * Uses real browser headers to avoid blocks.
 */
export const fetchPage = async (url) => {
  const headers = buildBrowserHeaders(url);
  const res = await fetch(url, {
    headers,
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const html = await res.text();
  return { $: load(html), html };
};

const MOBILE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const fetchMobilePage = async (url) => {
  const headers = {
    ...buildBrowserHeaders(url),
    'User-Agent': MOBILE_USER_AGENT,
  };
  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const html = await res.text();
  return { $: load(html), html };
};

/**
 * Extracts clean text from the wrapper, expanding accordions/tabs via CSS override.
 * With cheerio we work on static HTML, so collapsed accordions
 * we simply "open" them by removing the attributes that hide them.
 */
export const extractCleanText = ($, wrapper) => {
  // Remove inventory / UI elements
  CLEANUP_SELECTORS.forEach(sel => {
    try { wrapper.find(sel).remove(); } catch {}
  });

  // "Open" accordions: remove CSS attributes that hide content
  wrapper.find('[aria-expanded="false"]').attr('aria-expanded', 'true');
  wrapper.find('[aria-hidden="true"]').attr('aria-hidden', 'false');
  wrapper.find('.collapse').removeClass('collapse');
  wrapper.find('.panel-collapse, .accordion-collapse').addClass('show in');

  // "Open" tabs: activate all panels
  wrapper.find('.tab-pane').addClass('active show in');
  wrapper.find('[role="tab"]').attr('aria-selected', 'true');

  // Extract text: convert block tags to line breaks
  // We use the inner HTML and parse it manually to preserve line structure
  const blockTags = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'section', 'article', 'blockquote', 'tr', 'dt', 'dd', 'figcaption']);

  let text = '';
  const walk = (el) => {
    if (!el) return;
    if (el.type === 'text') {
      // Collapse line breaks/tabs within text node
      // (they are artifacts of the source HTML, not real content separators)
      const t = (el.data || '').replace(/[\n\r\t]+/g, ' ');
      text += t;
      return;
    }
    if (el.type !== 'tag') return;
    const tag = el.name?.toLowerCase();
    if (tag === 'br') { text += '\n'; return; }
    if (el.children) el.children.forEach(walk);
    if (blockTags.has(tag)) text += '\n';
  };

  const root = wrapper[0];
  if (root && root.children) root.children.forEach(walk);

  return text;
};

/**
 * Downloads the page, isolates .ddc-wrapper, cleans and returns normalized text + metadata.
 * @param {string} url
 * @returns {{ rawText: string, h1Texts: string[], srOnlyText: string|null, anchors: Array }}
 */
export const scrapePageContent = async (url) => {
  const { $, html } = await fetchPage(url);

  // Visible H1 elements (inside or outside the wrapper, excluding sr-only)
  const h1Texts = [];
  $('h1').not('.sr-only').each((_, el) => {
    const t = $(el).text().trim();
    if (t) h1Texts.push(t);
  });
  const srOnlyEl = $('h1.sr-only').first();
  const srOnlyCount = $('h1.sr-only').length;
  const srOnlyText = srOnlyEl.length ? srOnlyEl.text().trim() || null : null;

  const wrapper = $('.ddc-wrapper').first();
  if (!wrapper.length) throw new Error('.ddc-wrapper not found in page HTML');

  const rawText = extractCleanText($, wrapper);

  // Links inside the wrapper (after cleanup)
  const anchors = [];
  wrapper.find('a').each((_, el) => {
    const href = $(el).attr('href') || '';
    const text = $(el).text().trim();
    if (!text || !href || href === '#') return;
    // A link is relative if it has no scheme (http/https/mailto/tel/etc.)
    const isRelative = !/^[a-zA-Z][a-zA-Z0-9+\-.]*:\/\//.test(href) && !href.startsWith('mailto:') && !href.startsWith('tel:');
    // Build the absolute URL
    const absUrl = href.startsWith('http') ? href : new URL(href, url).href;
    anchors.push({ text, url: absUrl, originalHref: href, isRelative });
  });

  return { rawText, h1Texts, srOnlyText, srOnlyCount, anchors, html };
};

const extractPageImages = ($, { allowBodyFallback = false } = {}) => {
  let wrapper = $('.ddc-wrapper').first();
  if (!wrapper.length && allowBodyFallback) {
    wrapper = $('body').first();
    if (wrapper.length) {
      console.warn('[scrapeUtils] mobile images: .ddc-wrapper not found, using body fallback');
    }
  }
  if (!wrapper.length) throw new Error('.ddc-wrapper not found in page HTML');

  extractCleanText($, wrapper);

  const images = [];
  wrapper.find('img').each((_, el) => {
    const image = $(el);
    const isDisclaimerPlaceholder = image.attr('src')?.trim().toLowerCase() === 'dr-photoupload-front'
      && image.parents('[data-widget-name="content-disclaimer"]').length > 0;
    if (isDisclaimerPlaceholder) return;
    if (image.is('.skeleton-shimmer, .default-asset-placeholder, [class*="asset-placeholder"]')) return;
    if (image.parents('.content-tabbed, [data-widget-name="ws-accordion-content"], .ws-vehicle-image').length) return;
    const isMainGalleryImage = image.parents('.main-gallery').length > 0;
    const titleOptional = image.parents('[data-widget-name="image-default"]').length > 0 || isMainGalleryImage;
    const imageAndAncestors = [el, ...image.parents().toArray()];
    const hasClipPathStyle = (style) => style.split(';').some(declaration => {
      const separator = declaration.indexOf(':');
      if (separator === -1) return false;
      const property = declaration.slice(0, separator).trim().toLowerCase();
      const value = declaration.slice(separator + 1)
        .replace(/!\s*important\s*$/i, '')
        .trim()
        .toLowerCase();
      return ['clip-path', '-webkit-clip-path'].includes(property)
        && value !== ''
        && value !== 'none';
    });
    const hasClipPath = imageAndAncestors.some(node => hasClipPathStyle($(node).attr('style') || ''));
    const isImageProxy = image.is('[hidden], [role="presentation"], .d-none, .responsive-image, .dynamic-resize');
    const hasBackgroundUrl = (style) => /(?:^|;)\s*background(?:-image)?\s*:[^;]*url\s*\(/i.test(style);
    const hasClippedBackgroundSibling = isImageProxy && imageAndAncestors.some(node =>
      $(node).children().toArray().some(sibling => {
        const style = $(sibling).attr('style') || '';
        const hasBackgroundUrl = /(?:^|;)\s*background(?:-image)?\s*:[^;]*url\s*\(/i.test(style);
        return hasClipPathStyle(style) && hasBackgroundUrl;
      })
    );

    const isBackgroundImageProxy = isImageProxy
      && imageAndAncestors.some(node => {
        const element = $(node);
        const style = element.attr('style') || '';
        return hasBackgroundUrl(style)
          || element.attr('data-responsive-image-bg') === 'true' && /url\s*\(/i.test(style);
      });
    if (isBackgroundImageProxy || hasClippedBackgroundSibling) return;

    const pictureSources = image.parents('picture').first().find('source[srcset]').map((_, source) => $(source).attr('srcset')).get();
    const srcsetCandidates = [image.attr('data-srcset'), image.attr('srcset'), ...pictureSources]
      .filter(Boolean)
      .flatMap(srcset => srcset.split(/\s*,\s*/).map(candidate => candidate.trim().split(/\s+/)[0]));
    const srcCandidates = [
      image.attr('data-src'),
      image.attr('data-lazy-src'),
      image.attr('data-original-src'),
      image.attr('data-original'),
      ...srcsetCandidates,
      image.attr('src'),
    ];
    const src = srcCandidates
      .map(candidate => String(candidate || '').trim())
      .find(candidate => candidate && !/^data:/i.test(candidate) && !/^javascript:/i.test(candidate)) || null;

    images.push({
      src,
      alt: image.attr('alt') ?? null,
      title: titleOptional ? 'Title not required' : image.attr('title') ?? null,
      titleRequired: !titleOptional,
      isMainGalleryImage,
      hasClipPath,
    });
  });

  return images;
};

export const scrapePageImages = async (url) => {
  const { $ } = await fetchPage(url);
  return extractPageImages($);
};

export const scrapePageImagesMobile = async (url) => {
  const { $ } = await fetchMobilePage(url);
  return extractPageImages($, { allowBodyFallback: true });
};

export const scrapeH1DataMobile = async (url) => {
  const { $ } = await fetchMobilePage(url);

  const h1Texts = [];
  $('h1').not('.sr-only').each((_, el) => {
    const t = $(el).text().trim();
    if (t) h1Texts.push(t);
  });
  const srOnlyEl = $('h1.sr-only').first();
  const srOnlyCount = $('h1.sr-only').length;
  const srOnlyText = srOnlyEl.length ? srOnlyEl.text().trim() || null : null;

  return { h1Texts, srOnlyText, srOnlyCount };
};

/**
 * Mobile version: same extraction but with iPhone UA.
 * SSR content is identical (server returns the same HTML).
 * For real mobile differences would need to use viewport/CSS,
 * At the text level, however, the content is the same.
 */
export const scrapePageContentMobile = async (url) => {
  const { $ } = await fetchMobilePage(url);

  let wrapper = $('.ddc-wrapper').first();
  // Fallback: some servers return different HTML for mobile
  if (!wrapper.length) {
    console.warn('[scrapeUtils] mobile: .ddc-wrapper not found, using body fallback');
    wrapper = $('body');
  }

  const rawText = extractCleanText($, wrapper);
  return rawText;
};

/**
 * Compares normalized CP lines against CO.
 */
export const compareLines = (normalizedCP, normalizedCO) => {
  const cpLines = normalizedCP.split('\n').filter(l => l.trim().length > 0);
  const coLines = normalizedCO.split('\n').filter(l => l.trim().length > 0);

  let lastFoundIndex = -1;
  const details = coLines.map((coLine) => {
    const cpIndex = cpLines.findIndex(l => l === coLine);
    if (cpIndex === -1) return { line: coLine, found: false, cpIndex: null, orderTag: 'missing' };
    const ordered = cpIndex > lastFoundIndex;
    if (ordered) lastFoundIndex = cpIndex;
    return { line: coLine, found: true, cpIndex, orderTag: ordered ? 'ordered' : 'out-of-order' };
  });

  const allFound = details.every(d => d.found);
  const allOrdered = details.filter(d => d.found).every(d => d.orderTag === 'ordered');
  return {
    result: { complete: allFound, ordered: allFound && allOrdered },
    details,
  };
};
