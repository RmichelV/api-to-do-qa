import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedDealerCmsUrl, validateDealerUrl } from '../src/services/urlValidationService.js';
import { requireDealerCmsHost } from '../src/middleware/requireDealerCmsHost.js';

test('allows only HTTP(S) URLs on a subdomain ending in .cms.dealer.com', () => {
  assert.equal(isAllowedDealerCmsUrl('https://www.ford.cms.dealer.com/new/f150.htm'), true);
  assert.equal(isAllowedDealerCmsUrl('http://www.ford.cms.dealer.com/'), true);
  assert.equal(isAllowedDealerCmsUrl('https://WWW.FORD.CMS.DEALER.COM./'), true);
  assert.equal(isAllowedDealerCmsUrl('https://ford.cms.dealer.com.evil.example/'), false);
  assert.equal(isAllowedDealerCmsUrl('https://ford.com/'), false);
  assert.equal(isAllowedDealerCmsUrl('ftp://ford.cms.dealer.com/'), false);
  assert.equal(isAllowedDealerCmsUrl('https://user:pass@ford.cms.dealer.com/'), false);
  assert.equal(isAllowedDealerCmsUrl('not a URL'), false);
});

test('target middleware rejects other hosts, allows approved hosts and leaves missing-url errors to controllers', () => {
  function run(url) {
    let nextCalled = false;
    let statusCode = null;
    let body = null;
    const req = { body: url === undefined ? {} : { url } };
    const res = {
      status(code) { statusCode = code; return this; },
      json(value) { body = value; return this; },
    };
    requireDealerCmsHost(req, res, () => { nextCalled = true; });
    return { nextCalled, statusCode, body };
  }

  assert.equal(run('https://www.ford.cms.dealer.com/').nextCalled, true);
  assert.deepEqual(run('https://www.ford.com/'), {
    nextCalled: false,
    statusCode: 400,
    body: { error: 'Target URL must be an HTTP(S) URL on a *.cms.dealer.com host.' },
  });
  assert.equal(run(undefined).nextCalled, true);
});

test('accepts dealer page URLs with the same brand and dealer/CMS host segments', () => {
  const website = 'www.ford.com';
  const completedPageUrls = [
    'www.ford.com/new/f150.htm',
    'www.ford.dealer.cms.com/new/f150.htm',
    'www.ford.cms.dealer.com/new/f150.htm',
  ];

  for (const completedPageUrl of completedPageUrls) {
    assert.deepEqual(validateDealerUrl(website, completedPageUrl), {
      isSameDealer: true,
      websiteBrand: 'ford',
      completedPageBrand: 'ford',
      reason: null,
    });
  }
});

test('rejects a completed page URL for a different brand', () => {
  const result = validateDealerUrl('www.ford.com', 'www.kia.com/new/inventory.htm');

  assert.equal(result.isSameDealer, false);
  assert.equal(result.websiteBrand, 'ford');
  assert.equal(result.completedPageBrand, 'kia');
  assert.equal(result.reason, 'different-dealers');
});

test('accepts URLs without a protocol and ignores hostname casing and trailing dots', () => {
  const result = validateDealerUrl('WWW.FORD.COM.', '//www.ford.dealer.cms.com/path');

  assert.equal(result.isSameDealer, true);
});

test('reports invalid website and completed page URLs', () => {
  assert.equal(validateDealerUrl('', 'www.ford.com').reason, 'invalid-website-url');
  assert.equal(validateDealerUrl('www.ford.com', 'javascript:alert(1)').reason, 'invalid-completed-page-url');
});