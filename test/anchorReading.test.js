import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import {
  activeAnchorFetchControllers,
  extractAndValidateAnchors,
} from '../src/services/anchorReadingService.js';
import { runFullAnalysis } from '../src/services/fullAnalysisService.js';

test('anchor analysis fetches once and returns anchors from the downloaded HTML', async (t) => {
  let requests = 0;
  const server = createServer((_, response) => {
    requests++;
    const target = requests <= 2 ? '<div id="section"></div>' : '';
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`
      <div class="ddc-wrapper">
        <a href="#section">Button 1</a>
        <a href="#section">Button 2</a>
        ${target}
        <a href="/other#section">Other page</a>
      </div>
    `);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const { port } = server.address();
  const result = await extractAndValidateAnchors(`http://127.0.0.1:${port}/`);

  assert.equal(requests, 1);
  assert.deepEqual(result.anchors, [{
    text: 'Button 1',
    href: '#section',
    targetExists: true,
  }, {
    text: 'Button 2',
    href: '#section',
    targetExists: true,
  }]);
  assert.deepEqual(result.misconfiguredAnchors, [{
    text: 'Other page',
    href: '/other#section',
  }]);
});

test('anchor analysis validates supplied HTML without making another request', async () => {
  const html = `
    <div class="ddc-wrapper">
      <a href="#section">Jump to section</a>
      <div id="section"></div>
    </div>
  `;

  const result = await extractAndValidateAnchors('http://127.0.0.1:1/', { html });

  assert.deepEqual(result.anchors, [{
    text: 'Jump to section',
    href: '#section',
    targetExists: true,
  }]);
});

test('anchor analysis returns 403 after a single request', async (t) => {
  let requests = 0;
  const server = createServer((_, response) => {
    requests++;
    response.writeHead(403, { 'content-type': 'text/html' });
    response.end('Forbidden');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const { port } = server.address();
  await assert.rejects(
    extractAndValidateAnchors(`http://127.0.0.1:${port}/`),
    /HTTP 403/
  );

  assert.equal(requests, 1);
});

test('anchor analysis returns 404 after a single request', async (t) => {
  let requests = 0;
  const server = createServer((_, response) => {
    requests++;
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('Not Found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const { port } = server.address();
  await assert.rejects(
    extractAndValidateAnchors(`http://127.0.0.1:${port}/`),
    /HTTP 404/
  );
  assert.equal(requests, 1);
});

test('anchor fetch can be cancelled while the upstream response is pending', async (t) => {
  const server = createServer((_, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const { port } = server.address();
  const request = extractAndValidateAnchors(`http://127.0.0.1:${port}/`);
  await new Promise(resolve => server.once('request', resolve));
  for (const controller of activeAnchorFetchControllers) controller.abort();

  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(activeAnchorFetchControllers.size, 0);
});

test('full analysis includes anchor target validation from the anchor service', async (t) => {
  let requests = 0;
  const server = createServer((_, response) => {
    requests++;
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`
      <div class="ddc-wrapper">
        <a href="#missing">Jump to missing section</a>
      </div>
    `);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const { port } = server.address();
  const result = await runFullAnalysis(`http://127.0.0.1:${port}/`, '', {
    includeLinkStatuses: false,
  });

  assert.deepEqual(result.anchorValidation, {
    anchors: [{
      text: 'Jump to missing section',
      href: '#missing',
      targetExists: false,
    }],
    misconfiguredAnchors: [],
  });
  assert.equal(requests, 5, 'Full Analysis should reuse desktop HTML instead of fetching the page again for anchors');
});