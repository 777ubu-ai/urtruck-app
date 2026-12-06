import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeBorderDeals } from '../../src/utils/borderContextPagination.js';

const screen = readFileSync('src/screens/QueueScreenLazyV2.js', 'utf8');
const backend = readFileSync('backend/api/borders.py', 'utf8');

test('border context merges pages by unique deal ID and preserves order', () => {
  const first = Array.from({ length: 30 }, (_, index) => ({ deal_id: `deal-${index + 1}` }));
  const second = [{ deal_id: 'deal-30', from_city: 'updated' }, { deal_id: 'deal-31' }];
  const merged = mergeBorderDeals(first, second);
  assert.equal(merged.length, 31);
  assert.equal(new Set(merged.map(item => item.deal_id)).size, 31);
  assert.equal(merged[29].from_city, 'updated');
  assert.equal(merged[30].deal_id, 'deal-31');
});

test('border pagination keeps the server total separate from the loaded card count', () => {
  assert.match(backend, /SELECT COUNT\(\*\) FROM deals WHERE \{deals_where\}/);
  assert.match(backend, /"deals_total": deals_total, "deals_next_offset": deals_next_offset/);
  assert.match(screen, /deals_limit: '30', deals_offset: String\(offset\)/);
  assert.match(screen, /privateContext\.deals\.length < privateContext\.dealsTotal/);
  assert.match(screen, /testID="border-load-more-deals"/);
});
