import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeText } from '../src/utils/normalization.js';
import { compareTextContent } from '../src/services/textReadingService.js';
import { compareMobileTextContent } from '../src/services/textReadingMobileService.js';

test('general text normalization preserves typographic dashes', () => {
  assert.equal(
    normalizeText('A\u2010B A\u2011B A\u2012B A\u2013B A\u2014B A\u2015B A\u2212B A\u00ADB'),
    'a\u2010b a\u2011b a\u2012b a\u2013b a\u2014b a\u2015b a\u2212b ab',
  );
});

test('general text normalization preserves registered trademark markers', () => {
  assert.equal(normalizeText('Vehicle® VehicleⓇ Vehicleⓡ Vehicle (R)'), 'vehicle® vehicleⓡ vehicleⓡ vehicle (r)');
});

test('desktop and mobile comparisons ignore dash and registered-mark differences', () => {
  const comparisons = [
    ['Long\u2014term ownership experience', 'Long-term ownership experience'],
    ['Vehicle® inventory', 'Vehicle inventory'],
    ['VehicleⓇ inventory', 'Vehicle® inventory'],
  ];

  for (const compare of [compareTextContent, compareMobileTextContent]) {
    for (const [pageText, originalText] of comparisons) {
      const result = compare(pageText, originalText);
      assert.equal(result.result.complete, true);
      assert.equal(result.details[0].found, true);
    }
  }
});

test('desktop and mobile comparisons decode named entities in pasted HTML CO', () => {
  const co = '<h2>Almartin Volvo Cars &mdash; the Dealership More Vermont Drivers Prefer for Service</h2>'
    + '<p>Yes. After all, certified service departments like ours specialize in Volvo parts and technologies, '
    + 'from the Driver Understanding System to the CleanZone&reg; advanced cabin air quality-control system. '
    + 'However, whether you’re driving a new model, a Certified by Volvo vehicle, or an off-brand used car, '
    + 'you can expect to be in dependable hands. We recommend taking advantage of our variety of '
    + '<a href=“/specialoffers.htm”>special offers</a> to keep service affordable.</p>';
  const cp = 'Almartin Volvo Cars - the Dealership More Vermont Drivers Prefer for Service\n'
    + 'Yes. After all, certified service departments like ours specialize in Volvo parts and technologies, '
    + 'from the Driver Understanding System to the CleanZone advanced cabin air quality-control system. '
    + 'However, whether you’re driving a new model, a Certified by Volvo vehicle, or an off-brand used car, '
    + 'you can expect to be in dependable hands. We recommend taking advantage of our variety of '
    + 'special offers to keep service affordable.';

  for (const compare of [compareTextContent, compareMobileTextContent]) {
    const result = compare(cp, co);
    assert.equal(result.result.complete, true);
    assert.deepEqual(result.details.map((detail) => detail.found), [true, true]);
  }
});