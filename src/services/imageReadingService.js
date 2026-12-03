import { scrapePageImages, scrapePageImagesMobile } from '../utils/scrapeUtils.js';

export const classifyImage = (image, pageUrl) => {
  let imageUrl = null;
  if (typeof image.src === 'string' && image.src.trim()) {
    try {
      const parsed = new URL(image.src, pageUrl);
      if (['http:', 'https:'].includes(parsed.protocol)) imageUrl = parsed.href;
    } catch {}
  }

  let ddcHosted = false;
  if (imageUrl) {
    const parsed = new URL(imageUrl);
    const allowedDdcHosts = ['pictures.dealer.com', 'images.dealer.com'];
    ddcHosted = parsed.protocol === 'https:' && allowedDdcHosts.includes(parsed.hostname.toLowerCase());
  }
  const hasAlt = typeof image.alt === 'string' && image.alt.trim().length > 0;
  const genericGalleryAlt = image.isMainGalleryImage === true && /^photo$/i.test(String(image.alt || '').trim());
  const altValid = hasAlt && !genericGalleryAlt;
  const altIssue = !hasAlt ? 'Missing alt' : genericGalleryAlt ? 'Generic alt text "photo"' : null;
  const hasTitle = typeof image.title === 'string' && image.title.trim().length > 0;
  const titleRequired = image.titleRequired !== false;
  const titleValid = !titleRequired || hasTitle;

  return {
    ...image,
    imageUrl,
    ddcHosted,
    hasAlt,
    altValid,
    altIssue,
    hasTitle,
    titleRequired,
    status: ddcHosted && altValid && titleValid ? 'Passed' : 'Failed',
  };
};

const classifyImages = (scrapedImages, url) => scrapedImages
  .map(image => classifyImage(image, url))
  .filter(image => !image.hasClipPath)
  .map(({ hasClipPath, ...image }) => image);

export const readImages = async (url) => {
  console.log(`[image-reading] Fetch+clean desktop images: ${url}`);
  const images = classifyImages(await scrapePageImages(url), url);
  console.log(`[image-reading] Found ${images.length} images`);
  return { images };
};

export const readImagesMobile = async (url) => {
  console.log(`[image-reading] Fetch+clean mobile images: ${url}`);
  const images = classifyImages(await scrapePageImagesMobile(url), url);
  console.log(`[image-reading] Found ${images.length} mobile images`);
  return { images };
};
