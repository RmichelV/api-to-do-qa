import * as cheerio from 'cheerio';
import { getRandomUserAgent } from '../utils/stealth.js';

export const activeAnchorFetchControllers = new Set();

// ─────────────────────────────────────────────
// Helpers compartidos
// ─────────────────────────────────────────────

function classifyAnchorsFromHtml(html, pageUrl) {
	const $ = cheerio.load(html);
	const well = [];
	const misc = [];

	$('.ddc-wrapper a').each((_, el) => {
		const href = $(el).attr('href') || '';
		const text = $(el).text().trim();
		if (!text || !href.includes('#')) return;

		const hashIdx = href.indexOf('#');
		const base = href.substring(0, hashIdx);
		const id = href.substring(hashIdx + 1);
		if (!id) return;

		if (base === '' || base === pageUrl) {
			well.push({ text, href, targetId: id });
		} else {
			misc.push({ text, href });
		}
	});

	return { wellConfigured: well, misconfigured: misc };
}

function checkTargetsInHtml(html, anchors) {
	// Use an attribute selector instead of CSS.escape (unavailable in Node.js)
	const $ = cheerio.load(html);
	return anchors.map(a => ({
		text: a.text,
		href: a.href,
		targetExists: $(`[id="${a.targetId}"]`).length > 0,
	}));
}

async function fetchAndValidateAnchors(url, providedHtml) {
	let html = providedHtml;
	if (typeof html !== 'string') {
		const controller = new AbortController();
		activeAnchorFetchControllers.add(controller);
		try {
			const headers = {
				'User-Agent': getRandomUserAgent(),
				'Accept-Language': 'en-US,en;q=0.9',
			};

			const timer = setTimeout(() => controller.abort(), 15000);
			try {
				const response = await fetch(url, { headers, signal: controller.signal });
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				html = await response.text();
			} finally {
				clearTimeout(timer);
			}
		} finally {
			activeAnchorFetchControllers.delete(controller);
		}
	}

	const $ = cheerio.load(html);
	if (!$('.ddc-wrapper').length) {
		return { anchors: [], misconfiguredAnchors: [], error: '.ddc-wrapper not found' };
	}

	const { wellConfigured, misconfigured } = classifyAnchorsFromHtml(html, url);
	const anchors = checkTargetsInHtml(html, wellConfigured);
	return { anchors, misconfiguredAnchors: misconfigured };
}

export const extractAndValidateAnchors = async (url, options = {}) => fetchAndValidateAnchors(url, options.html);
