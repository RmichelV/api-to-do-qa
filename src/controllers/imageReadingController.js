import { readImages, readImagesMobile } from '../services/imageReadingService.js';

export const imageReadingScan = async (req, res) => {
  const { url } = req.body || {};
  if (!url) {
    return res.status(400).json({ error: 'Missing url' });
  }

  try {
    const [desktopResult, mobileResult] = await Promise.allSettled([
      readImages(url),
      readImagesMobile(url),
    ]);
    const desktopError = desktopResult.status === 'rejected'
      ? desktopResult.reason?.message || 'Image scan failed'
      : null;
    const mobileError = mobileResult.status === 'rejected'
      ? mobileResult.reason?.message || 'Mobile image scan failed'
      : null;

    return res.status(200).json({
      images: desktopResult.status === 'fulfilled' ? desktopResult.value.images : [],
      imageError: desktopError,
      mobileImages: mobileResult.status === 'fulfilled' ? mobileResult.value.images : [],
      mobileImageError: mobileError,
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Unknown error' });
  }
};
