import { normalizeText } from '../utils/normalization.js';
import { scrapePageContent, compareLines } from '../utils/scrapeUtils.js';

// Kept for cancel compatibility (no browsers used anymore)
export const activeBrowsers = new Set();

const normalizeForComparison = (text) => normalizeText(text)
  .replace(/[\u2010-\u2015\u2212]/g, '-')
  .replace(/[®Ⓡⓡ]|\(\s*r\s*\)/gi, '');

/**
 * Extracts editorial text from the page and returns it normalized.
 */
export const previewTextReading = async (url) => {
  console.log(`[text-reading] Fetch+parse: ${url}`);
  const { rawText } = await scrapePageContent(url);
  const normalized = normalizeText(rawText);
  const lines = normalized.split('\n').filter(l => l.trim());
  console.log(`[text-reading] Done: ${lines.length} normalized lines`);
  return normalized;
};

export const compareTextContent = (rawText, coText = '') => {
  const normalizedCP = normalizeForComparison(rawText || '');
  const normalizedCO = normalizeForComparison(coText || '');

  const cpLines = normalizedCP.split('\n').filter(l => l.trim());
  const coLines = normalizedCO.split('\n').filter(l => l.trim());
  console.log(`[text-reading] CP lines: ${cpLines.length}, CO lines: ${coLines.length}`);

  const { result, details } = compareLines(normalizedCP, normalizedCO);

  return {
    cp: { text: normalizedCP, lines: cpLines },
    co: { text: normalizedCO, lines: coLines },
    result,
    details,
  };
};

/**
 * Extracts CP, normalizes CO and compares line by line.
 */
export const compareTextReading = async (url, coText) => {
  console.log(`[text-reading] Compare fetch+parse: ${url}`);
  const { rawText } = await scrapePageContent(url);
  return compareTextContent(rawText, coText);
};