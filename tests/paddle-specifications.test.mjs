// Run with Node 22.18+ using node --test tests/paddle-specifications.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpecifications, visibleSpecifications } from '../src/paddleSpecifications.ts';

test('blank products have no specification section or card preview', () => {
  const blank = cleanSpecifications({ weight: '  ', core: ' ' });
  assert.deepEqual(visibleSpecifications(blank), []);
  assert.deepEqual(visibleSpecifications(blank, true), []);
});

test('all eight fields survive editing, with only weight and core on the card', () => {
  const full = {
    weight: '8 oz', surface: 'Carbon', core: 'Polymer', gripSize: '4 in',
    shape: 'Wide', coreThickness: '16 mm', balancePoint: 'Even', playStyle: 'Control',
  };
  const saved = cleanSpecifications({ ...full, weight: ' 8 oz ' });
  assert.deepEqual(saved, full);
  assert.deepEqual(Object.fromEntries(visibleSpecifications(saved).map(s => [s.key, s.value])), full);
  const edited = cleanSpecifications({ ...saved, core: ' ' });
  assert.deepEqual(visibleSpecifications(edited, true).map(s => s.value), ['8 oz']);
  assert.equal(visibleSpecifications(edited).length, 7);
  assert.equal(saved.core, 'Polymer');
});
