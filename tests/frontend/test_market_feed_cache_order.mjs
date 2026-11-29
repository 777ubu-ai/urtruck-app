import test from 'node:test';
import assert from 'node:assert/strict';
import { storage } from '../../src/utils/storage.js';
import { readMarketFeedCache, writeMarketFeedCache } from '../../src/utils/marketFeedCache.js';

test('старый кэш по дате не восстанавливает прежний порядок и курсор', async () => {
 await storage.set('legacy-newest', JSON.stringify({items:[{id:'a'}, {id:'b'}, {id:'c', originalPublishedAt:'2026-11-29 10:00:00'}],nextOffset:30}));
 const cache = await readMarketFeedCache('legacy-newest');
 assert.deepEqual(cache.items.map(item => item.id), ['c','b','a']);
 assert.equal(cache.nextOffset, null);
});
test('старый кэш цены сохраняет ценовой порядок', async () => {
 await storage.set('legacy-price', JSON.stringify({items:[{id:'a',price:1}, {id:'z',price:2}],nextOffset:30}));
 const cache = await readMarketFeedCache('legacy-price', {sort:'price-asc'});
 assert.deepEqual(cache.items.map(item => item.id), ['a','z']);
 assert.equal(cache.nextOffset, null);
});
test('новый кэш сохраняет курсор и серверный порядок', async () => {
 await writeMarketFeedCache('new-cursor', {items:[{id:'a'}, {id:'b'}],nextOffset:'token'});
 const cache = await readMarketFeedCache('new-cursor');
 assert.deepEqual(cache.items.map(item => item.id), ['a','b']);
 assert.equal(cache.nextOffset, 'token');
});
