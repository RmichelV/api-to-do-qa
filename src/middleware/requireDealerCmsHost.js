import { isAllowedDealerCmsUrl } from '../services/urlValidationService.js';

const INVALID_TARGET_URL = 'Target URL must be an HTTP(S) URL on a *.cms.dealer.com host.';

export function requireDealerCmsHost(req, res, next) {
  const url = req.body?.url;
  if (url === undefined || url === null || url === '') return next();
  if (!isAllowedDealerCmsUrl(url)) {
    return res.status(400).json({ error: INVALID_TARGET_URL });
  }
  return next();
}