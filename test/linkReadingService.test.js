import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareH1Snapshots, evaluateH1Data } from '../src/services/linkReadingService.js';

test('one sr-only H1 passes', () => {
  const result = evaluateH1Data({ h1Texts: [], srOnlyText: 'Vehicle inventory', srOnlyCount: 1 });
  assert.equal(result.status, 'pass');
  assert.equal(result.result, 'There is only one sr-only H1');
});

test('one visible H1 passes', () => {
  const result = evaluateH1Data({ h1Texts: ['Vehicle inventory'], srOnlyCount: 0 });
  assert.equal(result.status, 'pass');
});

test('a matching visible and sr-only H1 pair passes', () => {
  const result = evaluateH1Data({
    h1Texts: ['Vehicle inventory'],
    srOnlyText: ' VEHICLE   INVENTORY ',
    srOnlyCount: 1,
  });
  assert.equal(result.status, 'pass');
});

test('a mismatching visible and sr-only H1 pair fails', () => {
  const result = evaluateH1Data({
    h1Texts: ['Vehicle inventory'],
    srOnlyText: 'Current offers',
    srOnlyCount: 1,
  });
  assert.equal(result.status, 'fail');
  assert.equal(result.result, 'H1 and sr-only H1 are different');
});

test('multiple visible or sr-only H1s fail', () => {
  assert.equal(evaluateH1Data({ h1Texts: ['One', 'Two'] }).status, 'fail');
  assert.equal(evaluateH1Data({ h1Texts: [], srOnlyText: 'One', srOnlyCount: 2 }).status, 'fail');
});

test('no H1 fails', () => {
  assert.equal(evaluateH1Data({ h1Texts: [], srOnlyText: null, srOnlyCount: 0 }).status, 'fail');
});

test('a desktop and mobile H1 mismatch fails in the service comparison', () => {
  const comparison = compareH1Snapshots(
    { h1Texts: ['Desktop heading'], srOnlyCount: 0 },
    { h1Texts: ['Mobile heading'], srOnlyCount: 0 },
  );
  assert.equal(comparison.evaluation.status, 'fail');
  assert.equal(comparison.evaluation.mobileMismatch, true);
});