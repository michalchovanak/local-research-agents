import test from 'node:test';
import assert from 'node:assert/strict';
import { searchOutage } from '../src/engine/outage.ts';

test('searchOutage: stops only when nearly every search of a round came back empty and almost nothing was saved', () => {
  assert.equal(searchOutage({ total: 5, blocked: 5 }, 0), null, 'too few searches to tell');
  assert.equal(searchOutage({ total: 40, blocked: 20 }, 0), null, 'half empty is a hard topic, not an outage');
  assert.equal(searchOutage({ total: 40, blocked: 39 }, 6), null, 'notes still came in');
  const msg = searchOutage({ total: 35, blocked: 34 }, 1);
  assert.match(String(msg), /34 of 35 searches/);
  assert.match(String(msg), /Settings/);
});
