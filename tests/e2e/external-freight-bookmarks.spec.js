// React UI + только синтетические ответы; это не физическая и не QA2 приёмка.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
// Изолированный origin. Ресурсы и фиктивные ответы обслуживаются перехватчиком.
const testOrigin = 'http://127.0.0.1:4173';
const dist = path.resolve(process.env.EXTERNAL_FEED_TEST_DIST || path.resolve(__dirname, '../../dist'));
const types = { '.js': 'application/javascript', '.html': 'text/html', '.ttf': 'font/ttf', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', permissions: ['notifications'], video: 'off', trace: 'off' });

async function boot(page, role = 'driver', options = {}) {
  const user = { id: 'feed-fixture-' + role, role, verification_level: 3, basic_onboarding_completed: 1, available_roles: ['driver', 'client'] };
  const box = { saved: false, fail: false, writes: 0, errors: [], feedQueries: [], businessWrites: [], aiRequests: [], roleWrites: [], marketQueries: [], countReplies: [], listCountReplies: [], myReplies: [], marketFail: !!options.marketFail, favorites: new Set(), liveItems: null, countFail: !!options.countFail };
  const item = { id: 'external-fixture', kind: role === 'driver' ? 'cargo' : 'vehicle', status: 'active', origin: 'Алматы', destination: 'Ташкент',
    original_text: options.text ?? Array.from({ length: 16 }, (_, i) => `Условие ${i + 1}: нужен тент, груз готов, документы на погрузке.`).join('\n'), source_revision: 'fixture-revision', source_published_at: '2026-10-21T05:00:00Z', body_types: ['tent'], amount: 1500, currency: 'USD', price_state: 'known', contacts: ['+7 700 000 00 01'], ...options.item };
  page.on('pageerror', error => box.errors.push(error.message));
  await page.addInitScript(({ user, firstVisit, lang }) => {
    // Push permission is outside feed acceptance; keep the visual fixture deterministic.
    Object.defineProperty(window, 'Notification', { configurable: true, value: undefined });
    if (localStorage.getItem('ur_reg_token')) return;
    localStorage.setItem('ur_reg_token', 'synthetic-feed-token');
    localStorage.setItem('ur_session', JSON.stringify({ user }));
    localStorage.setItem('ur_verification_level', '3'); localStorage.setItem('ur_lang', lang);
    if (!firstVisit) localStorage.setItem(`ur_external_feed_first_visit_v1:${encodeURIComponent(user.id)}`, '1');
  }, { user, firstVisit: !!options.firstVisit, lang: options.lang || 'RU' });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    // Ни один запрос к внешнему серверу не продолжается. Статика обслуживается локально.
    if (u.origin !== testOrigin) return route.abort();
    const pathname = u.pathname.replace(/^\/security(?=\/api\/)/, '');
    if (options.internal && pathname.includes('/external-freight')) box.errors.push(pathname);
    if (pathname.includes("/market/") && route.request().method() !== "GET") box.businessWrites.push(pathname);
    if (pathname.includes("translate") || pathname.includes("/ai/")) box.aiRequests.push(pathname);
    if (!pathname.startsWith('/api/')) {
      let file = path.resolve(dist, '.' + decodeURIComponent(u.pathname));
      if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(dist, 'index.html');
      return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
    }
    let data = {};
    if (pathname === '/api/v1/register/me') data = user;
    else if (pathname === '/api/v1/users/me') data = { ...user, name: 'Тест ленты' };
    else if (pathname === '/api/v1/users/me/active-profile' && route.request().method() === 'PATCH') {
      const nextRole = route.request().postDataJSON().role;
      box.roleWrites.push(nextRole);
      user.role = nextRole;
      data = { ok: true, role: nextRole, available_roles: user.available_roles };
    }
    else if (pathname === '/api/v1/external-freight/count') {
      if (box.countFail) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      data = { kind: user.role === 'driver' ? 'cargo' : 'vehicle', count: options.count ?? 100001,
        offer_count: options.count ?? 100001, carrier_count: 0 };
      box.countReplies.push(data);
    }
    else if (pathname.endsWith('/external-fixture/bookmark')) {
      box.writes += 1;
      if (box.fail) { box.fail = false; return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }); }
      box.saved = route.request().method() === 'PUT'; data = { id: item.id, saved: box.saved };
    } else if (pathname === '/api/v1/external-freight') {
      if (u.searchParams.get('include_counts') !== 'true') box.feedQueries.push(Object.fromEntries(u.searchParams));
      const count = u.searchParams.has('origin') ? 7 : (options.count ?? 100001);
      data = { items: u.searchParams.get('saved_only') === 'true' && !box.saved ? [] : (box.liveItems || [{ ...item, saved: box.saved }]), next_cursor: null, counts: { total: count, offers: count, carriers: 0 } };
      if (u.searchParams.get('include_counts') === 'true') box.listCountReplies.push({ query: Object.fromEntries(u.searchParams), counts: data.counts });
      if (options.chain && u.searchParams.get('include_counts') !== 'true') {
        const cursor = u.searchParams.get('cursor');
        const middle = options.chain === 'overlap' ? 'shared' : 'middle';
        const ids = !cursor ? [item.id, 'shared'] : cursor === 'A' ? [middle] : ['last-' + role];
        data.items = ids.map(id => ({ ...item, id, original_text: id, contacts: [] }));
        data.next_cursor = !cursor ? 'A' : cursor === 'A' ? 'B' : null;
      }
      if (options.shortPage && u.searchParams.get('include_counts') !== 'true') {
        const cursor = u.searchParams.get('cursor');
        if (cursor && !box.interrupted) {
          box.interrupted = true;
          return route.abort('internetdisconnected');
        }
        const ids = cursor ? ['overlap', 'last-' + role] : [item.id, 'overlap'];
        data.items = ids.map(id => ({ ...item, id, contacts: [] }));
        data.next_cursor = cursor ? null : 'continue-' + role;
      }
      if (options.priceSortUnavailable && u.searchParams.get('sort')?.startsWith('price_')) data.sort_error = 'mixed_currency';
    }
    else if (pathname.endsWith('/translate')) data = { translated_text: 'Truck needed. Cargo ready', source_revision: item.source_revision };
    else if (options.inbox && pathname.endsWith('/notifications/badge')) data = { badge: options.inbox.reduce((sum, room) => sum + room.unread_count, 0) };
    else if (options.inbox && pathname.endsWith('/chat/rooms')) data = { rooms: options.inbox };
    else if (options.inbox && pathname.includes('/chat/messages/')) {
      const room = options.inbox.find(item => pathname.endsWith('/' + item.id));
      if (room) room.unread_count = 0;
      data = { messages: room ? [{ id: 'msg-' + room.id, text: 'История ' + room.id, sender_id: room.partner_id, created_at: '2026-12-17T10:01:00Z' }] : [] };
    }
    else if (pathname.includes('/notifications')) data = { notifications: [], unread: 0 };
    else if (pathname.includes('/chat/')) data = { messages: [], rooms: [], unread: 0 };
    else if (pathname === '/api/v1/market/catalog-counts') data = { counts: { cargo: 2345, trip: 6789 }, as_of: new Date().toISOString(), stale: false };
    else if (pathname.endsWith('/market/my')) data = { my_cargos: [], my_trips: [], my_bids: [], incoming_bids: [], my_deals: options.deals || [] };
    else if (pathname.endsWith('/market/my/listings')) {
      data = { items: [], total: 0, archive_total: 0, history_total: 0, next_offset: null };
      if (options.owned) {
        const history = u.searchParams.get('section') === 'history';
        const row = { id: `${user.role}-${history ? 'history' : 'active'}`, from_city: 'Алматы', to_city: 'Ташкент',
          from_country: 'KZ', to_country: 'UZ', status: history ? 'unpublished' : 'active',
          created_at: new Date().toISOString(), departure: '2099-01-01', price: 1500, currency: 'USD',
          truck_type: 'tent', capacity_tons: 20, ...(user.role === 'client' ? { cargo_desc: 'Упаковка', weight_tons: 20 } : {}) };
        data = { items: [row], total: 1, archive_total: 1, history_total: 1, next_offset: null };
        if (options.simulateUnpublish) {
          const present = history === Boolean(box.unpublished);
          data = { items: present ? [{ ...row, id: 'driver-active', status: box.unpublished ? 'unpublished' : 'active' }] : [],
            total: present ? 1 : 0, archive_total: box.unpublished ? 1 : 0, history_total: box.unpublished ? 1 : 0, next_offset: null };
        }
      }
      box.myReplies.push({ query: Object.fromEntries(u.searchParams), data });
    }
    else if (options.simulateUnpublish && pathname === '/api/v1/market/trips/driver-active/unpublish' && route.request().method() === 'PATCH') {
      box.unpublished = true;
      data = { ok: true };
    }
    else if (pathname === '/api/v1/driver/vehicles') data = { vehicles: [] };
    else if (pathname === '/api/v1/market/cargos' || pathname === '/api/v1/market/trips') {
      box.marketQueries.push({ path: pathname, ...Object.fromEntries(u.searchParams) });
      if (box.marketFail) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      const cargo = pathname.endsWith('/cargos');
      const row = { id: cargo ? 'home-cargo' : 'home-trip', from_city: 'Алматы', to_city: 'Ташкент',
        from_country: 'KZ', to_country: 'UZ', cargo_desc: 'Упаковка', cargo_type: 'general',
        truck_type: 'tent', weight_tons: 20, volume_m3: 90, capacity_tons: 20, price: 1500,
        currency: 'USD', status: 'active', created_at: new Date().toISOString(),
        owner_id: 'other-fixture', driver_id: 'other-fixture', driver_name: 'Тест' };
      const rows = u.searchParams.get('saved_only') === 'true' && !box.favorites.has(row.id) ? [] : [row];
      data = { [cargo ? 'cargos' : 'trips']: rows, has_more: false, search_contract: 1 };
    }
    else if (pathname === '/api/v1/market/cargos/home-cargo' || pathname === '/api/v1/market/trips/home-trip') {
      const cargo = pathname.includes('/cargos/');
      data = { id: cargo ? 'home-cargo' : 'home-trip', from_city: 'Алматы', to_city: 'Ташкент',
        from_country: 'KZ', to_country: 'UZ', cargo_desc: 'Упаковка', truck_type: 'tent',
        weight_tons: 20, capacity_tons: 20, price: 1500, currency: 'USD', status: 'active',
        owner_id: 'other-fixture', driver_id: 'other-fixture', driver_name: 'Тест' };
    }
    else if (pathname === '/api/v1/favorites') {
      const method = route.request().method();
      if (method === 'POST') box.favorites.add(route.request().postDataJSON().item_id);
      if (method === 'DELETE') box.favorites.delete(u.searchParams.get('item_id'));
      data = { favorites: [...box.favorites].map(item_id => ({ item_id })) };
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
  });
  await page.goto(testOrigin + (options.initialPath || '/'), { waitUntil: 'domcontentloaded' });
  if (options.initialPath) {
    if (options.initialPath === '/notifications') {
      await expect(page.getByTestId('notifications-menu-btn')).toBeVisible({ timeout: 25000 });
    }
    return box;
  }
  await expect(page.getByTestId('bottom-nav')).toBeVisible({ timeout: 25000 });
  if (options.internal) return box;
  if (options.firstVisit) {
    await expect(page.getByTestId('bottom-nav-feed-indicator')).toBeVisible();
    await expect(page.getByTestId(role === 'driver' ? 'cargo-screen' : 'trip-feed-screen')).toBeVisible();
    return box;
  }
  await page.getByTestId('bottom-nav-search').click();
  await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible({ timeout: 25000 });
  return box;
}

async function openProfileSection(page, section) {
  await page.getByTestId('bottom-nav-feed').click();
  await page.getByTestId('feed-menu-btn').last().click();
  await page.getByTestId('profile-' + section).click();
}

// Feed refreshes on return, not on a minute timer (battery contract).
async function resumeFeed(page) {
  for (const state of ['hidden', 'visible']) {
    await page.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  }
}

test('first authenticated visit starts at home and search remains in tabs', async ({ page }) => {
  const box = await boot(page, 'driver', { firstVisit: true });
  await expect(page.getByTestId('bottom-nav')).toBeVisible();
  await page.getByTestId('bottom-nav-feed').click();
  await expect(page.getByTestId('cargo-screen')).toBeVisible();
  await page.getByTestId('bottom-nav-search').click();
  await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('cargo-screen')).toBeVisible({ timeout: 25000 });
  await page.getByTestId('bottom-nav-search').click();
  await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
  expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(role + ': bookmark survives reopening and saved-only unsave removes only bookmark', async ({ page }) => {
    const box = await boot(page, role);
    expect(await page.locator('[data-testid^="external-feed-filter-"]').count()).toBe(5);
    const button = page.getByTestId('external-feed-bookmark-external-fixture');
    await button.click();
    await expect(button).toHaveAttribute('aria-label', 'Убрать из сохранённых');
    await page.screenshot({ path: `test-results/external-feed-${role}-saved.png`, fullPage: true });
    await page.getByTestId('bottom-nav-feed').click();
    await page.getByTestId('bottom-nav-search').click();
    await expect(page.getByTestId('external-feed-bookmark-external-fixture')).toHaveAttribute('aria-label', 'Убрать из сохранённых');
    await page.getByTestId('external-feed-saved-only').click();
    await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
    await page.getByTestId('external-feed-bookmark-external-fixture').click();
    await expect(page.getByTestId('external-feed-card-external-fixture')).toHaveCount(0);
    await page.getByTestId('external-feed-saved-only').click();
    await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
    expect(box.writes).toBe(2); expect(box.errors).toEqual([]);
  });
}
test('failed save keeps unsaved state and allows retry', async ({ page }) => {
  const box = await boot(page);
  box.fail = true;
  const button = page.getByTestId('external-feed-bookmark-external-fixture');
  await button.click();
  await expect.poll(() => box.writes).toBe(1);
  await expect(button).toHaveAttribute('aria-label', 'Сохранить');
  await expect(page.getByText('Повторить', { exact: true }).filter({ visible: true }).last()).toBeVisible();
  await button.click();
  await expect(button).toHaveAttribute('aria-label', 'Убрать из сохранённых');
  expect(box.errors).toEqual([]);
});

test('custom body filter is sent as text and displayed on the filter chip', async ({ page }) => {
  const box = await boot(page);
  await page.getByTestId('external-feed-filter-body').click();
  const custom = page.getByTestId('external-feed-body-custom-search');
  await expect(custom).toBeVisible();
  await custom.fill('изотерм с верхней загрузкой');
  await page.getByTestId('external-feed-apply-filters').click();
  await expect.poll(() => box.feedQueries.at(-1)?.body_query).toBe('изотерм с верхней загрузкой');
  expect(box.feedQueries.at(-1)?.body_type).toBeUndefined();
  await expect(page.getByTestId('external-feed-filter-body')).toContainText('изотерм с верхней загрузкой');
  expect(box.errors).toEqual([]);
});

test('пустое меню закрывается и верхние фильтры переключаются без сброса', async ({ page }) => {
  const box = await boot(page);
  for (const action of ['external-feed-cancel-filters', 'external-feed-filter-close', 'external-feed-apply-filters']) {
    await page.getByTestId('external-feed-filter-origin').click();
    await expect(page.getByTestId('external-feed-location-search')).toBeFocused();
    await page.getByTestId(action).click();
    await expect(page.getByTestId('external-feed-filter-sheet')).toHaveCount(0);
  }
  await page.getByTestId('external-feed-filter-origin').click();
  await page.getByTestId('external-feed-filter-scrim').click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('external-feed-filter-sheet')).toHaveCount(0);
  await page.getByTestId('external-feed-filter-origin').click();
  await page.getByTestId('external-feed-location-search').fill('Не применять');
  await page.getByTestId('external-feed-filter-destination').click();
  await expect(page.getByTestId('external-feed-location-search')).toHaveAttribute('placeholder', 'Куда');
  await expect(page.getByTestId('external-feed-location-search')).toHaveValue('');
  await page.getByTestId('external-feed-filter-destination').click();
  await expect(page.getByTestId('external-feed-filter-sheet')).toHaveCount(0);
  await page.getByTestId('external-feed-filter-origin').click();
  await expect(page.getByTestId('external-feed-location-search')).toHaveValue('');
  expect(box.errors).toEqual([]);
});

test('локальный сброс сохраняет соседний фильтр, общий сброс очищает всё', async ({ page }) => {
  const box = await boot(page);
  await page.getByTestId('external-feed-filter-origin').click();
  await page.getByTestId('external-feed-location-search').fill('Алматы');
  await page.getByTestId('external-feed-apply-filters').click();
  await expect.poll(() => box.feedQueries.at(-1)?.origin).toBe('Алматы');
  await page.getByTestId('external-feed-filter-destination').click();
  await page.getByTestId('external-feed-location-search').fill('Ташкент');
  await page.getByTestId('external-feed-apply-filters').click();
  await expect.poll(() => box.feedQueries.at(-1)?.destination).toBe('Ташкент');
  await page.getByTestId('external-feed-filter-destination').click();
  await page.getByText('Сброс', { exact: true }).click();
  await expect.poll(() => box.feedQueries.at(-1)?.destination).toBeUndefined();
  await expect(page.getByTestId('external-feed-filter-origin')).toContainText('Алматы');
  await page.getByTestId('external-feed-filter-origin').click();
  await page.getByTestId('external-feed-location-search').fill('Другой город');
  await page.getByTestId('external-feed-cancel-filters').click();
  await page.getByTestId('external-feed-filter-origin').click();
  await expect(page.getByTestId('external-feed-location-search')).toHaveValue('Алматы');
  await page.getByTestId('external-feed-reset-all').click();
  await expect.poll(() => box.feedQueries.at(-1)?.origin).toBeUndefined();
  expect(box.errors).toEqual([]);
});

test('непривязанные номера видны как контакты исходного поста', async ({ page }) => {
  const box = await boot(page, 'driver', { item: { contacts: [], source_contacts: ['12345678', '+998901234567'] } });
  await expect(page.getByTestId('external-feed-no-contact-external-fixture')).toHaveText('Контакт указан в исходнике');
  await expect(page.getByTestId('external-feed-additional-contacts-external-fixture')).toHaveCount(0);
  await page.getByTestId('external-feed-expand-external-fixture').click();
  await expect(page.getByTestId('external-feed-no-contact-external-fixture')).toHaveText('Контакт указан в исходнике');
  await expect(page.getByTestId('external-feed-additional-contacts-external-fixture')).toContainText('Другие контакты');
  await expect(page.getByTestId('external-feed-copy-additional-external-fixture-0').getByText('12345678', { exact: true })).toBeVisible();
  await expect(page.getByTestId('external-feed-copy-additional-external-fixture-1').getByText('+998901234567', { exact: true })).toBeVisible();
  expect(box.errors).toEqual([]);
});

test('route filters directly open visible search and distinguish country from city', async ({ page }) => {
  const box = await boot(page);
  await page.getByTestId('external-feed-filter-origin').click();
  const search = page.getByTestId('external-feed-location-search');
  await expect(search).toBeVisible();
  await expect(search).toBeInViewport();
  await expect(page.getByTestId('loc-geo')).toHaveCount(0);
  await search.fill('Китай');
  await page.getByTestId('external-feed-apply-filters').click();
  await expect(page.getByTestId('external-feed-filter-origin')).toContainText('Китай');
  await expect.poll(() => box.feedQueries.at(-1)?.origin_country).toBe('CN');
  expect(box.feedQueries.at(-1).origin).toBeUndefined();
  await page.getByTestId('external-feed-filter-destination').click();
  await expect(search).toBeInViewport();
  await search.fill('Ташкент');
  await search.press('Enter');
  await expect.poll(() => box.feedQueries.at(-1)?.destination).toBe('Ташкент');
  expect(box.feedQueries.at(-1).destination_country).toBeUndefined();
  const requests = box.feedQueries.length;
  await page.getByTestId('external-feed-filter-origin').click();
  await search.fill('Хоргос');
  expect(box.feedQueries.length).toBe(requests); // Не запрашиваем API на каждый символ.
  await page.getByTestId('external-feed-filter-overlay').getByText('Отмена', { exact: true }).click();
  await expect(page.getByTestId('external-feed-filter-origin')).toContainText('Китай');
  await page.getByTestId('external-feed-filter-origin').click();
  await search.fill('Бахты');
  await page.getByTestId('external-feed-apply-filters').click();
  await expect.poll(() => box.feedQueries.at(-1)?.origin).toBe('Бахты');
  expect(box.feedQueries.at(-1).origin_country).toBeUndefined();
  expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(role + ': feed filters do not mutate main filters or write business records; AI stays unused', async ({ page }) => {
    const box = await boot(page, role);
    await page.getByTestId('bottom-nav-feed').click();
    const prefix = role === 'driver' ? 'cargo' : 'trip';
    await page.getByTestId(prefix + '-filter-price').click();
    await page.getByTestId(prefix + '-price-currency-USD').click();
    await page.getByTestId(prefix + '-price-min').fill('2400');
    await page.getByTestId('filter-sheet-apply').click();
    const mainFilter = await page.getByTestId(prefix + '-filter-price').textContent();
    await page.getByTestId('bottom-nav-search').click();
    await expect(page.getByTestId('bottom-nav')).toBeVisible();
    await page.getByTestId('external-feed-filter-price').click();
    await page.getByTestId('external-feed-price-options').getByText('↓ Дешевле').click();
    await expect(page.getByTestId('external-feed-apply-filters')).toBeInViewport();
    await page.getByTestId('external-feed-apply-filters').click();
    await expect.poll(() => box.feedQueries.at(-1)?.sort).toBe('price_asc');
    expect(box.feedQueries.at(-1)?.currency).toBeUndefined();
    expect(box.feedQueries.at(-1)?.min_price).toBeUndefined();
    await page.getByTestId('external-feed-expand-external-fixture').click();
    await expect(page.getByTestId('external-feed-translate-external-fixture')).toHaveCount(0);
    await page.getByTestId('bottom-nav-feed').click();
    await expect(page.getByTestId(prefix + '-filter-price')).toHaveText(mainFilter);
    await page.getByTestId(prefix + '-filter-price').click();
    await expect(page.getByTestId(prefix + '-price-min')).toHaveValue('2400');
    expect(box.businessWrites).toEqual([]);
    expect(box.aiRequests).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}

for (const name of ['origin', 'destination', 'body', 'date', 'price']) {
  test('all filters: apply, cancel and reopen ' + name, async ({ page }) => {
    const box = await boot(page, 'client');
    const cardQueries = () => box.feedQueries.filter(query => query.include_counts !== 'true');
    const lastCardQuery = () => cardQueries().at(-1);
    const button = page.getByTestId('external-feed-filter-' + name);
    await button.scrollIntoViewIfNeeded();
    await button.click();
    const overlay = page.getByTestId('external-feed-filter-overlay');
    await expect(overlay).toBeVisible();
    await expect(page.getByTestId('external-feed-apply-filters')).toBeInViewport();
    if (name === 'origin' || name === 'destination') {
      const search = page.getByTestId('external-feed-location-search');
      await expect(search).toBeInViewport();
      await search.fill(name === 'origin' ? 'China' : 'Алматы');
    } else if (name === 'body') await overlay.getByText('Тент', { exact: true }).click();
    else if (name === 'date') await overlay.getByText('Сегодня', { exact: true }).click();
    else if (name === 'price') await page.getByTestId('external-feed-price-options').getByText('↓ Дешевле').click();
    await page.getByTestId('external-feed-apply-filters').click();
    await expect(overlay).not.toBeVisible();
    if (name === 'origin') await expect.poll(() => lastCardQuery()?.origin_country).toBe('CN');
    if (name === 'destination') await expect.poll(() => lastCardQuery()?.destination).toBe('Алматы');
    if (name === 'body') await expect.poll(() => lastCardQuery()?.body_type).toBe('tent');
    if (name === 'date') {
      await expect.poll(() => lastCardQuery()?.published_from).toBeTruthy();
      // Выбранная дата видна на чипе, а не только в отправленном query.
      const month = await page.evaluate(() => new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(new Date()));
      await expect(button).toContainText(month);
    }
    if (name === 'price') {
      await expect.poll(() => lastCardQuery()?.sort).toBe('price_asc');
      expect(lastCardQuery()?.currency).toBeUndefined();
      expect(lastCardQuery()?.min_price).toBeUndefined();
    }
    const appliedQuery = lastCardQuery();
    const appliedRequests = cardQueries().length;
    await button.click();
    await expect(overlay).toBeVisible();
    if (name === 'origin' || name === 'destination') await page.getByTestId('external-feed-location-search').fill('Не применять');
    else if (name === 'body') await overlay.getByText('Тент', { exact: true }).click();
    else if (name === 'date') await overlay.getByText('Вчера', { exact: true }).click();
    else if (name === 'price') await page.getByTestId('external-feed-price-options').getByText('↑ Дороже').click();
    await overlay.getByText('Отмена', { exact: true }).click();
    await expect(overlay).not.toBeVisible();
    expect(lastCardQuery()).toEqual(appliedQuery);
    expect(cardQueries()).toHaveLength(appliedRequests);
    await button.click();
    await expect(overlay).toBeVisible();
    if (name === 'origin') await expect(page.getByTestId('external-feed-location-search')).toHaveValue('Китай');
    if (name === 'destination') await expect(page.getByTestId('external-feed-location-search')).toHaveValue('Алматы');
    if (name === 'price') await expect(button).toContainText('Дешевле');
    expect(box.errors).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  for (const chain of ['unique', 'overlap']) {
    test(role + ': short cursor page chain without scrolling, ' + chain, async ({ page }) => {
      await page.setViewportSize({ width: 430, height: 1200 });
      const ids = ['external-fixture', 'shared', ...(chain === 'unique' ? ['middle'] : []), 'last-' + role];
      const box = await boot(page, role, { firstVisit: true, chain, count: ids.length });
      await page.getByTestId('bottom-nav-search').click();
      const cursors = () => box.feedQueries.map(query => query.cursor ?? null);
      await expect.poll(cursors, { timeout: 8000 }).toEqual([null, 'A', 'B']);
      for (const id of ids) await expect(page.getByTestId('external-feed-card-' + id)).toBeInViewport();
      await expect(page.locator('[data-testid^="external-feed-card-"]')).toHaveCount(ids.length);
      expect(cursors()).toEqual([null, 'A', 'B']);
      expect(box.businessWrites).toEqual([]);
      expect(box.errors).toEqual([]);
      if (process.env.UR_NAV_EVIDENCE_DIR) {
        await page.screenshot({ path: path.join(process.env.UR_NAV_EVIDENCE_DIR, role + '-' + chain + '.png') });
      }
    });
  }

  test(role + ': short cursor page continues without scrolling and retries without duplicates', async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 1100 });
    const box = await boot(page, role, { firstVisit: true, shortPage: true, text: 'Демо', count: 3 });
    await page.getByTestId('bottom-nav-search').click();
    const card = id => page.getByTestId('external-feed-card-' + id);
    const retry = page.getByTestId('external-feed-page-retry');
    await expect(retry).toBeVisible();
    await expect(card('external-fixture')).toBeVisible();
    await expect(card('overlap')).toBeVisible();
    await expect(card('last-' + role)).toHaveCount(0);
    await retry.click();
    await expect(card('last-' + role)).toBeVisible();
    await expect(retry).toHaveCount(0);
    for (const id of ['external-fixture', 'overlap', 'last-' + role]) await expect(card(id)).toHaveCount(1);
    expect(box.feedQueries.map(q => q.cursor)).toEqual([undefined, 'continue-' + role, 'continue-' + role]);
    expect(box.feedQueries.every(q => q.limit === '30')).toBe(true);
    expect(box.businessWrites).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}

for (const locale of ['ru-RU', 'en-US']) {
  test.describe(locale, () => {
    test.use({ locale });
    test('mixed currency price sort falls back to newest and preserves the displayed currency', async ({ page }) => {
      const box = await boot(page, 'driver', { priceSortUnavailable: true });
      await page.getByTestId('external-feed-filter-price').click();
      await page.getByTestId('external-feed-price-options').getByText('↓ Дешевле').click();
      await page.getByTestId('external-feed-apply-filters').click();
      await expect.poll(() => box.feedQueries.map(query => query.sort)).toContain('price_asc');
      await expect.poll(() => box.feedQueries.at(-1)?.sort).toBe('newest');
      await expect(page.getByTestId('external-feed-filter-price')).toHaveAttribute('aria-label', 'Цена');
      await expect(page.getByText('Сортировка по цене доступна, когда в выдаче одна валюта. Сейчас показаны новые объявления.')).toBeVisible();
      await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
      const amount = await page.evaluate(() => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(1500));
      await expect(page.getByTestId('external-feed-card-external-fixture').getByText(amount + ' USD', { exact: true })).toBeVisible();
      expect(box.feedQueries.at(-1)?.currency).toBeUndefined();
      expect(box.errors).toEqual([]);
    });
  });
}


for (const role of ['driver', 'client']) {
  test(role + ': search and its count fit a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    const box = await boot(page, role);
    const count = page.getByTestId(role === 'driver' ? 'external-feed-cargo-count' : 'external-feed-count-breakdown');
    await expect(count).toContainText('100001');
    await expect(page.getByTestId('bottom-nav')).toBeVisible();
    await page.screenshot({ path: 'test-results/external-search-' + role + '-320.png' });
    expect(box.errors).toEqual([]);
  });
}
test('search distinguishes a confirmed zero from an unavailable count', async ({ page }) => {
  await boot(page, 'driver', { count: 0 });
  await expect(page.getByTestId('external-feed-cargo-count')).toContainText('0');
});
test('search remains usable without a count when API is unavailable', async ({ page }) => {
  const box = await boot(page, 'client', { countFail: true });
  await expect(page.getByTestId('external-feed-count-retry')).toBeVisible();
  await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
  box.countFail = false;
  await page.getByTestId('external-feed-count-retry').click();
  await expect(page.getByTestId('external-feed-count-breakdown')).toContainText('100001');
  expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(role + ': compact card and full title fit 320px; full description is recoverable', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    const text = Array.from({ length: 40 }, (_, i) => `Условие ${i + 1}: оригинальные условия перевозки без сокращения.`).join('\n');
    const box = await boot(page, role, { text, item: { weight: 25, volume: 150, vehicle_count: 1, cargo_name: role === 'driver' ? 'Упаковка' : undefined } });
    const card = page.getByTestId('external-feed-card-external-fixture');
    const description = page.getByTestId('external-feed-description-external-fixture');
    const toggle = page.getByTestId('external-feed-expand-external-fixture');
    await expect(toggle).toBeVisible();
    await expect(page.getByTestId('external-feed-title')).toHaveText(role === 'driver' ? 'Лента грузов' : 'Лента машин');
    await expect(page.getByTestId('external-feed-summary-external-fixture')).toContainText('Тент · 25 т · 150 м³');
    await expect(page.getByTestId('external-feed-summary-external-fixture')).not.toContainText('1 машина');
    const bounds = await card.boundingBox();
    expect(bounds.height).toBeLessThan(370);
    await expect(description).toHaveCount(0);
    const viewport = page.viewportSize().width;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: `test-results/external-compact-${role}-320.png`, fullPage: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(description).toHaveText(text);
    await expect(card).toContainText('1 машина');
    if (role === 'driver') await expect(card).toContainText('Упаковка');
    const expandedHeight = (await description.boundingBox()).height;
    expect(expandedHeight).toBeGreaterThan(91);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(description).toHaveCount(0);
    expect(box.aiRequests).toEqual([]); expect(box.businessWrites).toEqual([]); expect(box.errors).toEqual([]);
  });

  test(role + ': enlarged text stays inside header, cards and filter actions', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    const box = await boot(page, role);
    async function enlarge() {
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('[data-testid="external-freight-feed-screen"] [dir="auto"], [data-testid="external-feed-filter-overlay"] [dir="auto"]')) {
          if (el.dataset.scaled) continue;
          el.dataset.scaled = '1';
          const s = getComputedStyle(el), size = parseFloat(s.fontSize), height = parseFloat(s.lineHeight);
          el.style.fontSize = `${size * 1.5}px`;
          if (Number.isFinite(height)) el.style.lineHeight = `${height * 1.5}px`;
        }
      });
    }
    await enlarge();
    const title = page.getByTestId('external-feed-title');
    const titleBox = await title.boundingBox(), savedBox = await page.getByTestId('external-feed-saved-only').boundingBox();
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(savedBox.x + 1);
    expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const card = page.getByTestId('external-feed-card-external-fixture');
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    for (const id of ['external-feed-expand-external-fixture', 'external-feed-share-external-fixture']) {
      const button = page.getByTestId(id);
      const label = button.getByText(id.includes('-expand-') ? 'Показать' : 'Поделиться', { exact: true });
      expect(await label.evaluate(el => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) + 1), 'card action label stays whole at large text').toBe(true);
      expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await page.screenshot({ path: `test-results/external-compact-${role}-large-text.png`, fullPage: true });
    await page.getByTestId('external-feed-filter-origin').click();
    await enlarge();
    await expect(page.getByTestId('external-feed-location-search')).toBeInViewport();
    const apply = page.getByTestId('external-feed-apply-filters');
    await expect(apply).toBeInViewport();
    expect(await apply.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    for (const label of ['Сброс', 'Отмена', 'Найти']) {
      const action = page.getByTestId('external-feed-filter-overlay').getByRole('button', { name: label, exact: true });
      await expect(action).toBeVisible();
      const textBox = action.getByText(label, { exact: true });
      const singleLine = await textBox.evaluate(el => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).fontSize) * 1.4);
      expect(singleLine, label + ': слово не разрывается внутри кнопки').toBe(true);
    }
    await page.screenshot({ path: `test-results/external-filter-${role}-large-text.png`, fullPage: true });
    await page.getByTestId('external-feed-location-search').fill('Китай');
    await apply.click();
    await expect.poll(() => box.feedQueries.at(-1)?.origin_country).toBe('CN');
    expect(box.errors).toEqual([]);
  });
}

test('even short original text stays hidden until expanded and copying contact does not focus an input', async ({ page, context }) => {
  const box = await boot(page, 'driver', { text: 'Груз готов.' });
  const description = page.getByTestId('external-feed-description-external-fixture');
  await expect(description).toHaveCount(0);
  const toggle = page.getByTestId('external-feed-expand-external-fixture');
  await toggle.click();
  await expect(description).toHaveText('Груз готов.');
  await toggle.click();
  await expect(description).toHaveCount(0);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId('external-feed-copy-external-fixture-0').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('+7 700 000 00 01');
  expect(await page.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName))).toBe(false);
  expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(role + ': card shows price, expand and direct WhatsApp without sending at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(() => {
      window.__openedExternal = [];
      window.open = url => { window.__openedExternal.push(String(url)); return { focus() {} }; };
    });
    const box = await boot(page, role, { item: {
      amount: 11500, currency: 'USD', price_state: 'known',
      contacts: ['+998 90 123 45 67'], original_text: 'Маршрут: Алматы → Ташкент\nГруз готов.\n+998 90 123 45 67'
    } });
    const card = page.getByTestId('external-feed-card-external-fixture');
    const price = page.getByTestId('external-feed-price-external-fixture');
    await expect(price).toHaveText('11 500 USD');
    expect(await price.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const cardBox = await card.boundingBox();
    const priceBox = await price.boundingBox();
    expect(priceBox.x).toBeGreaterThanOrEqual(cardBox.x);
    expect(priceBox.x + priceBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    await page.evaluate(() => {
      const priceNode = document.querySelector('[data-testid="external-feed-price-external-fixture"]');
      const style = getComputedStyle(priceNode);
      priceNode.style.fontSize = `${parseFloat(style.fontSize) * 1.3}px`;
      priceNode.style.lineHeight = `${parseFloat(style.lineHeight) * 1.3}px`;
    });
    expect(await price.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await price.evaluate(el => el.getBoundingClientRect().height >= parseFloat(getComputedStyle(el).fontSize))).toBe(true);
    await page.getByTestId('external-feed-card-external-fixture').screenshot({ path: `test-results/external-feed-card-${role}-320-before.png` });

    const expand = page.getByTestId('external-feed-expand-external-fixture');
    const expandLabel = page.getByTestId('external-feed-expand-label-external-fixture');
    await expect(expandLabel).toHaveText('Показать');
    await expand.click();
    await expect(page.getByTestId('external-feed-description-external-fixture')).toContainText('Маршрут: Алматы → Ташкент');
    await expect(expandLabel).toHaveText('Свернуть');
    await page.getByTestId('external-feed-card-external-fixture').screenshot({ path: `test-results/external-feed-card-${role}-320-expanded.png` });

    const whatsapp = page.getByTestId('external-feed-whatsapp-external-fixture');
    await expect(whatsapp).toBeEnabled();
    await whatsapp.click();
    const opened = await page.evaluate(() => window.__openedExternal);
    expect(opened).toHaveLength(1);
    const link = new URL(opened[0]);
    expect(link.origin + link.pathname).toBe('https://wa.me/998901234567');
    expect(link.searchParams.get('text')).toContain('UrTruck');
    expect(link.searchParams.get('text')).toContain('Алматы');
    expect(link.searchParams.get('text')).not.toContain('+998');
    expect(box.errors).toEqual([]);
    expect(box.businessWrites).toEqual([]);
  });
}

test('known zero is not presented as a freight price', async ({ page }) => {
  const box = await boot(page, 'driver', { item: { amount: 0, currency: 'USD', price_state: 'known' } });
  await expect(page.getByTestId('external-feed-price-external-fixture')).toHaveCount(0);
  await expect(page.getByTestId('external-feed-card-external-fixture')).not.toContainText('Цена не указана');
  expect(box.errors).toEqual([]);
});

test('WhatsApp asks the user to choose when an item has multiple confirmed international contacts', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.addInitScript(() => {
    window.__openedExternal = [];
    window.open = url => { window.__openedExternal.push(String(url)); return { focus() {} }; };
  });
  const box = await boot(page, 'driver', { item: { contacts: ['+998 90 111 22 33', '+7 777 111 22 33'] } });
  const whatsapp = page.getByTestId('external-feed-whatsapp-external-fixture');
  await expect(whatsapp).toBeEnabled();
  await whatsapp.click();
  await expect(page.getByTestId('external-feed-whatsapp-number-picker')).toBeVisible();
  await page.getByTestId('external-feed-whatsapp-number-picker').screenshot({ path: 'test-results/external-feed-whatsapp-contact-picker.png' });
  expect(await page.evaluate(() => window.__openedExternal)).toEqual([]);
  await page.getByTestId('external-feed-whatsapp-choice-1').click();
  const opened = await page.evaluate(() => window.__openedExternal);
  expect(opened).toHaveLength(1);
  expect(new URL(opened[0]).pathname).toBe('/77771112233');
  expect(new URL(opened[0]).searchParams.get('text')).toContain('Алматы → Ташкент');
  expect(box.errors).toEqual([]);
});

test('local number stays copyable while the direct WhatsApp action remains unavailable', async ({ page, context }) => {
  await page.addInitScript(() => { window.__openedExternal = []; window.open = url => { window.__openedExternal.push(String(url)); }; });
  const box = await boot(page, 'driver', { item: { contacts: ['951607828'] } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const whatsapp = page.getByTestId('external-feed-whatsapp-external-fixture');
  await expect(whatsapp).toBeDisabled();
  await expect(whatsapp).toHaveAttribute('aria-label', 'Написать автору в WhatsApp. WhatsApp недоступен: нет международного номера');
  await page.getByTestId('external-feed-copy-external-fixture-0').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('951607828');
  expect(await page.evaluate(() => window.__openedExternal)).toEqual([]);
  expect(box.errors).toEqual([]);
});

test('compact action row stays on one line at 320px with 44px targets', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const box = await boot(page, 'driver');
  const card = await page.getByTestId('external-feed-card-external-fixture').boundingBox();
  const ids = ['external-feed-expand-external-fixture', 'external-feed-share-external-fixture', 'external-feed-whatsapp-external-fixture'];
  const boxes = await Promise.all(ids.map(async id => page.getByTestId(id).boundingBox()));
  for (let i = 0; i < boxes.length; i += 1) {
    expect(boxes[i].height).toBeGreaterThanOrEqual(44);
    expect(boxes[i].x).toBeGreaterThanOrEqual(card.x);
    expect(boxes[i].x + boxes[i].width).toBeLessThanOrEqual(card.x + card.width);
    if (i) {
      expect(Math.abs(boxes[i].y - boxes[0].y)).toBeLessThan(2);
      expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width);
    }
  }
  expect(box.errors).toEqual([]);
});


test('resume refresh adds a real UI card without minute polling and preserves filters and source link', async ({ page }) => {
  await page.clock.install();
  const box = await boot(page, 'driver', { item: { origin_source: 'UrTruck_obyavleniya', source_message_id: '123' } });
  await page.getByTestId('external-feed-filter-origin').click();
  await page.getByTestId('external-feed-location-search').fill('Алматы');
  await page.getByTestId('external-feed-apply-filters').click();
  await expect.poll(() => box.feedQueries.at(-1)?.origin).toBe('Алматы');
  const requests = box.feedQueries.length;
  box.liveItems = [{
    id:'auto-new',kind:'cargo',status:'active',origin:'Алматы',destination:'Астана',
    original_text:'Груз: шины',price_state:'unknown',contacts:[],
    source_published_at:'2026-10-22T10:00:00Z', origin_source:'UrTruck_obyavleniya',source_message_id:'124'
  }];
  await page.clock.runFor(61000);
  expect(box.feedQueries.length).toBe(requests);
  await expect(page.getByTestId('external-feed-card-auto-new')).toHaveCount(0);
  await resumeFeed(page);
  await expect(page.getByTestId('external-feed-card-auto-new')).toBeVisible({timeout:10000});
  expect(box.feedQueries.length).toBeGreaterThan(requests);
  expect(box.feedQueries.at(-1).origin).toBe('Алматы');
  await expect(page.getByTestId('external-feed-filter-origin')).toContainText('Алматы');
  await expect(page.getByTestId('external-feed-price-auto-new')).toHaveCount(0);
  await expect(page.getByTestId('external-feed-source-auto-new')).toHaveCount(0);
  await page.getByTestId('external-feed-expand-auto-new').click();
  await expect(page.getByTestId('external-feed-source-auto-new')).toBeVisible();
  await expect(page.getByTestId('external-feed-source-auto-new')).toHaveText('Объявление в Telegram');
  expect(box.errors).toEqual([]);
  expect(box.businessWrites).toEqual([]);
});

test('resume insertion preserves the scrolled card position and marks new listings', async ({ page }) => {
  await page.clock.install();
  const box = await boot(page);
  const now = new Date().toISOString();
  const rows = Array.from({length:24},(_,i)=>({
    id:'scroll-'+i,kind:'cargo',status:'active',origin:'Алматы',destination:'Астана',
    original_text:'Груз: доски',price_state:'unknown',contacts:[],
    source_published_at:new Date(Date.now()-i*60000).toISOString()
  }));
  box.liveItems=rows;
  await resumeFeed(page);
  await expect(page.getByTestId('external-feed-card-scroll-2')).toBeAttached();
  // Finish the initial virtual-list placement before the user starts reading.
  await page.clock.runFor(500);
  await page.getByTestId('external-feed-card-scroll-2').evaluate(el=>{
    let parent=el.parentElement;
    while(parent && parent.scrollHeight<=parent.clientHeight+10) parent=parent.parentElement;
    if(!parent)throw new Error('scroll container missing');
    parent.scrollTop=400;
    parent.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await page.clock.runFor(100);
  const anchor=page.getByTestId('external-feed-card-scroll-2');
  const before=(await anchor.boundingBox()).y;
  box.liveItems=[{...rows[0],id:'head-new',source_published_at:now},...rows];
  const requests = box.feedQueries.length;
  await page.clock.runFor(61000);
  expect(box.feedQueries.length).toBe(requests);
  expect(Math.abs((await anchor.boundingBox()).y-before)).toBeLessThan(4);
  await resumeFeed(page);
  await expect.poll(async()=>Math.abs((await anchor.boundingBox()).y-before)).toBeLessThan(4);
  await expect(page.getByTestId('external-feed-new-listings')).toContainText('1');
  await page.screenshot({path:'test-results/external-feed-continuous-scroll.png'});
  await page.getByTestId('external-feed-new-listings').click();
  // Между тиками даём React и браузеру измерить виртуализированные строки.
  // Один скачок на секунду исполнял таймер завершения раньше этих измерений.
  for (let frame = 0; frame < 20; frame += 1) {
    await page.clock.runFor(50);
    await page.waitForTimeout(15);
  }
  await expect(page.getByTestId('external-feed-card-head-new')).toBeInViewport();
  await expect(page.getByTestId('external-feed-new-listings')).toHaveCount(0);
  expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(role + ': timeline receives listings on resume at top without duplicates or idle polling', async ({ page }) => {
    await page.clock.install();
    const box = await boot(page, role);
    const kind = role === 'driver' ? 'cargo' : 'vehicle';
    const older = { id: 'timeline-old', kind, status: 'active', origin: 'Алматы', destination: 'Астана',
      original_text: 'Готов к погрузке', price_state: 'unknown', contacts: [], source_published_at: '2026-10-22T10:00:00Z' };
    const newer = { ...older, id: 'timeline-new', source_published_at: '2026-10-22T10:01:00Z' };
    box.liveItems = [older];
    await resumeFeed(page);
    await expect(page.getByTestId('external-feed-card-timeline-old')).toBeVisible();
    box.liveItems = [newer, older];
    await resumeFeed(page);
    const newestCard = page.getByTestId('external-feed-card-timeline-new');
    const olderCard = page.getByTestId('external-feed-card-timeline-old');
    await expect(newestCard).toBeInViewport();
    expect((await newestCard.boundingBox()).y).toBeLessThan((await olderCard.boundingBox()).y);
    const requests = box.feedQueries.length;
    await page.clock.runFor(61000);
    expect(box.feedQueries.length).toBe(requests);
    await resumeFeed(page);
    await expect.poll(() => box.feedQueries.length).toBeGreaterThan(requests);
    await expect(newestCard).toHaveCount(1);
    await expect(page.getByTestId('external-feed-new-listings')).toHaveCount(0);
    expect(box.errors).toEqual([]);
    expect(box.businessWrites).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  test(role + ': share uses existing channels, preserves text and supports cancellation at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(() => {
      window.__sharedExternal = [];
      window.__cancelExternalShare = true;
      Object.defineProperty(navigator, 'share', { configurable: true, value: async data => {
        if (window.__cancelExternalShare) throw new DOMException('Cancelled', 'AbortError');
        window.__sharedExternal.push(data);
      }});
    });
    const box = await boot(page, role, { item: { amount: 4500, weight: 25, volume: 150 } });
    const share = page.getByTestId('external-feed-share-external-fixture');
    await expect(share).toBeVisible();
    await share.scrollIntoViewIfNeeded();
    const buttonBox = await share.boundingBox();
    const cardBox = await page.getByTestId('external-feed-card-external-fixture').boundingBox();
    expect(buttonBox.x).toBeGreaterThanOrEqual(cardBox.x);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    await share.click();
    await expect(page.getByTestId('share-channel-telegram')).toBeVisible();
    await expect(page.getByTestId('share-channel-whatsapp')).toBeVisible();
    await expect(page.getByTestId('share-channel-weixin')).toBeVisible();
    await expect(page.getByTestId('share-channel-whatsapp')).toBeInViewport();
    await page.getByTestId('share-channel-weixin').click();
    await expect(page.getByTestId('share-channel-telegram')).toBeVisible();
    expect(await page.evaluate(() => window.__sharedExternal.length)).toBe(0);
    await page.evaluate(() => { window.__cancelExternalShare = false; });
    await page.getByTestId('share-channel-weixin').click();
    await expect(page.getByTestId('share-channel-telegram')).toHaveCount(0);
    const data = await page.evaluate(() => window.__sharedExternal[0]);
    expect(data.url).toBe('https://apps.apple.com/kz/app/urtruck/id6764504167');
    expect(data.text).toContain(role === 'driver' ? 'UrTruck · Груз' : 'UrTruck · Машина');
    expect(data.text).toContain('Алматы → Ташкент');
    expect(data.text.replace(/\u00a0|\u202f/g, ' ')).toContain('4 500 USD');
    expect(data.text).toContain('Тент');
    expect(data.text).toContain('Android: https://play.google.com/store/apps/details?id=com.urtruck.app');
    expect(data.text).not.toContain('https://qa2.urtruck.kz');
    expect(data.text).not.toContain(data.url);
    expect(data.text).not.toContain('+7 700');
    expect(data.text).not.toContain('Условие 1');
    expect(box.businessWrites).toEqual([]);
    expect(box.aiRequests).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}

test('share copy-link action copies both public store destinations', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const box = await boot(page, 'driver');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId('external-feed-share-external-fixture').click();
  await expect(page.getByTestId('share-channel-link')).toBeVisible();
  await page.getByTestId('share-modal-sheet').screenshot({ path: 'test-results/external-feed-share-sheet-before-copy.png' });
  await page.getByTestId('share-channel-link').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
    'https://play.google.com/store/apps/details?id=com.urtruck.app\nhttps://apps.apple.com/kz/app/urtruck/id6764504167'
  );
  await page.screenshot({ path: 'test-results/external-feed-share-sheet-after-copy.png' });
  expect(box.errors).toEqual([]);
  expect(box.businessWrites).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(role + ': home stays first after restart and search opens the role feed', async ({ page }) => {
    const box = await boot(page, role, { firstVisit: true });
    await expect(page.getByTestId('external-feed-title')).toHaveText(role === 'driver' ? 'Лента грузов' : 'Лента машин');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('bottom-nav')).toBeVisible({ timeout: 25000 });
    await expect(page.getByTestId('external-freight-feed-screen')).toBeVisible();
    await page.getByTestId('bottom-nav-search').click();
    await expect(page.getByTestId('external-feed-title')).toHaveText(role === 'driver' ? 'Лента грузов' : 'Лента машин');
    expect(box.errors).toEqual([]);
    expect(box.businessWrites).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  test(role + ': direct link keeps priority over first-visit feed', async ({ page }) => {
    const box = await boot(page, role, { firstVisit: true, initialPath: '/notifications' });
    await expect(page.getByTestId('notifications-menu-btn')).toBeVisible();
    await expect(page.getByTestId('external-freight-feed-screen')).not.toBeVisible();
    expect(box.errors).toEqual([]);
  });
}

// Навигация проверяется с локальными синтетическими ответами, без обращения к боевому API.
const navigationLabels = {
  RU: ['Главная', 'Поиск', ['Разместить рейс', 'Разместить груз'], 'Сообщения', 'Граница'],
  ZH: ['首页', '搜索', ['发布行程', '发布货源'], '消息', '边境'],
  EN: ['Home', 'Search', ['Post a trip', 'Post a load'], 'Messages', 'Border'],
};
const navIds = ['feed', 'search', 'mywork', 'deals', 'queue'];
const searchPlaceholders = {
  RU: 'Поиск по тексту объявления', KK: 'Хабарландыру мәтіні бойынша іздеу', ZH: '搜索信息内容',
  EN: 'Search listing text', TR: 'İlan metninde ara', UZ: 'E’lon matnidan qidirish',
  KY: 'Жарыянын тексти боюнча издөө', TG: 'Ҷустуҷӯ аз рӯи матни эълон', BE: 'Пошук па тэксце аб’явы',
};
for (const role of ['driver', 'client']) {
  for (const [lang, placeholder] of Object.entries(searchPlaceholders)) {
    test(`navigation ${role} ${lang}: search and counters fit a narrow screen`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 740 });
      const box = await boot(page, role, { lang, owned: true });
      await expect(page.getByTestId(role === 'driver' ? 'external-feed-cargo-count' : 'external-feed-count-breakdown')).toBeVisible();
      await page.getByTestId('bottom-nav-search').click();
      await expect(page.getByTestId('external-feed-text-search')).toHaveAttribute('placeholder', placeholder);
      await expect(page.getByTestId('external-feed-text-submit')).toBeVisible();
      await openProfileSection(page, 'my-work');
      await expect(page.getByTestId('my-work-count')).toContainText('(1)');
      expect(box.errors).toEqual([]);
    });
  }
}
for (const role of ['driver', 'client']) {
  test(`navigation ${role}: own active listing, archive, edit and publication entry`, async ({ page }) => {
    const box = await boot(page, role, { owned: true });
    const driver = role === 'driver';
    const originalNav = await page.getByTestId('bottom-nav').elementHandle();
    await openProfileSection(page, 'my-work');
    await expect(page.getByTestId('my-work-screen')).toBeVisible();
    await expect(page.getByTestId('bottom-nav')).toHaveCount(1);
    expect(await originalNav.evaluate(node => node.isConnected)).toBe(true);
    await expect(page.getByTestId(driver ? 'my-trip-card' : 'my-cargo-card')).toBeVisible();
    await expect(page.getByTestId('my-work-archive-toggle')).toContainText('(1)');
    await page.getByTestId('my-work-archive-toggle').click();
    await expect(page.getByTestId('my-history-card')).toBeVisible();
    await expect.poll(() => box.myReplies.at(-1)?.query.section).toBe('history');
    await page.getByTestId('my-work-archive-toggle').click();
    await page.getByTestId(driver ? 'my-trip-unpublish-btn' : 'my-cargo-delete-btn').click();
    await expect(page.getByTestId('my-trips-confirm-modal')).toBeVisible();
    await page.getByTestId('my-trips-confirm-modal-cancel').click();
    await page.getByTestId(driver ? 'my-trip-edit-btn' : 'my-cargo-edit-btn').click();
    await expect(page.getByTestId(driver ? 'edit-trip-save' : 'edit-cargo-save')).toBeVisible();
    if (driver) await page.getByTestId('brand-back').click();
    else await page.getByText('Отмена', { exact: true }).filter({ visible: true }).last().click();
    await page.getByTestId(driver ? 'mytrips-publish-route' : 'mytrips-place-cargo').click();
    await expect(page.getByTestId(driver ? 'trip-submit-button' : 'cargo-submit-button')).toBeVisible();
    await page.getByTestId('brand-back').click();
    await expect(page.getByTestId('my-work-screen')).toBeVisible();
    expect(box.businessWrites).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}
for (const role of ['driver', 'client']) {
  for (const lang of ['RU', 'ZH', 'EN']) {
    test(`navigation ${role} ${lang}: tabs, role screens, return and filters`, async ({ page }) => {
      test.setTimeout(120000);
      await page.setViewportSize({ width: lang === 'ZH' ? 320 : 390, height: 740 });
      const box = await boot(page, role, { lang });
      const home = page.getByTestId('bottom-nav-feed-indicator');
      for (let i = 0; i < navIds.length; i++) {
        await expect(page.getByTestId('bottom-nav-' + navIds[i])).toHaveAttribute('aria-label', i === 2 ? navigationLabels[lang][i][role === 'driver' ? 0 : 1] : navigationLabels[lang][i], { timeout: 15000 });
      }
      const saveEvidence = async name => {
        if (!process.env.UR_NAV_EVIDENCE_DIR) return;
        fs.mkdirSync(process.env.UR_NAV_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.UR_NAV_EVIDENCE_DIR, `${role}-${lang}-${name}.png`) });
      };
      await page.getByTestId('bottom-nav-feed').click();
      await expect(home).toBeVisible();
      await expect(page.getByTestId('external-feed-card-external-fixture')).toBeVisible();
      await expect(page.getByTestId('feed-menu-btn')).toBeVisible();
      await expect(page.getByTestId('external-freight-entry')).toHaveCount(0);
      await saveEvidence('home');
      await page.getByTestId('bottom-nav-search').click();
      await expect(page.getByTestId('external-freight-feed-screen')).toBeVisible();
      await expect.poll(() => box.countReplies.length).toBeGreaterThan(0);
      const count = box.countReplies.at(-1);
      expect(count.kind).toBe(role === 'driver' ? 'cargo' : 'vehicle');
      await expect(page.getByTestId(role === 'driver' ? 'external-feed-cargo-count' : 'external-feed-count-breakdown')).toContainText(String(count.offer_count));
      await saveEvidence('search');
      await page.getByTestId('external-feed-filter-origin').click();
      await page.getByTestId('external-feed-location-search').fill('Алматы');
      await page.getByTestId('external-feed-apply-filters').click();
      await expect.poll(() => box.feedQueries.at(-1)?.origin).toBe('Алматы');
      await expect.poll(() => box.listCountReplies.at(-1)?.query.origin).toBe('Алматы');
      const filtered = box.listCountReplies.at(-1).counts;
      await expect(page.getByTestId(role === 'driver' ? 'external-feed-cargo-count' : 'external-feed-count-breakdown')).toContainText(String(filtered.offers));
      await openProfileSection(page, 'my-work');
      await expect(page.getByTestId('my-work-screen')).toBeVisible();
      await expect(page.getByTestId(role === 'driver' ? 'mytrips-publish-route' : 'mytrips-place-cargo')).toBeVisible();
      await expect.poll(() => box.myReplies.length).toBeGreaterThan(0);
      const own = box.myReplies.at(-1);
      expect(own.query.kind).toBe(role === 'driver' ? 'trip' : 'cargo');
      await expect(page.getByTestId('my-work-archive-toggle')).toContainText(`(${own.data.archive_total})`);
      await saveEvidence('mywork');
      await page.getByTestId('my-work-archive-toggle').click();
      await page.getByTestId('my-work-archive-toggle').click();
      await page.getByTestId('bottom-nav-deals').click();
      await expect(page.getByTestId('deal-room-list')).toBeVisible();
      await page.getByTestId('bottom-nav-queue').click();
      await expect(page.getByTestId('border-screen-v2')).toBeVisible();
      await page.getByTestId('bottom-nav-search').click();
      await expect(page.getByTestId('external-feed-filter-origin')).toContainText('Алматы');
      await page.getByTestId('bottom-nav-search').click();
      await expect(page.getByTestId('external-feed-filter-origin')).toContainText('Алматы');
      await page.getByTestId('bottom-nav-feed').click();
      await expect(home).toBeVisible();
      expect(box.errors).toEqual([]);
      expect(box.businessWrites).toEqual([]);
    });
  }
}

for (const role of ['driver', 'client']) {
  test(`navigation ${role}: profile switches role and restores it after restart`, async ({ page }) => {
    const box = await boot(page, role);
    const nextRole = role === 'driver' ? 'client' : 'driver';
    await page.getByTestId('bottom-nav-feed').click();
    await page.getByTestId('feed-menu-btn').last().click();
    await expect(page.getByTestId('profile-switch-role')).toBeVisible();
    await page.getByTestId('profile-switch-role').click();
    const select = page.getByTestId('profile-role-' + nextRole);
    await expect(select).toBeEnabled();
    await select.click();
    await expect.poll(() => box.roleWrites).toEqual([nextRole]);
    await expect(page.getByTestId('profile-role-' + nextRole)).toHaveCount(0);
    await expect(page.getByTestId('profile-back')).not.toBeVisible();
    const nextHome = page.getByTestId(nextRole === 'driver' ? 'cargo-screen' : 'trip-feed-screen');
    await expect(nextHome).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(nextHome).toBeVisible({ timeout: 25000 });
    await page.getByTestId('bottom-nav-search').click();
    await expect(page.getByTestId('external-feed-title')).toHaveText(nextRole === 'driver' ? 'Лента грузов' : 'Лента машин');
    expect(box.errors).toEqual([]);
  });
}

test('navigation driver: unpublish moves only the synthetic trip into history', async ({ page }) => {
    const box = await boot(page, 'driver', { owned: true, simulateUnpublish: true });
    await openProfileSection(page, 'my-work');
    await expect(page.getByTestId('my-trip-card')).toBeVisible();
    await page.getByTestId('my-trip-unpublish-btn').click();
    await page.getByTestId('my-trips-confirm-modal-confirm').click();
    await expect.poll(() => box.unpublished).toBe(true);
    await expect(page.getByTestId('my-work-count')).toContainText('(0)');
    await page.getByTestId('my-work-archive-toggle').click();
    await expect(page.getByTestId('my-history-card')).toBeVisible();
    expect(box.businessWrites).toEqual(['/api/v1/market/trips/driver-active/unpublish']);
    expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  test(`navigation ${role}: cold links open deals and return to tabs`, async ({ page }) => {
    const box = await boot(page, role, { initialPath: '/deals', firstVisit: true });
    await expect(page.getByTestId('deal-room-list')).toBeVisible({ timeout: 25000 });
    await expect(page.getByTestId('bottom-nav-deals-indicator')).toBeVisible();
    await page.getByTestId('bottom-nav-feed').click();
    await expect(page.getByTestId('external-feed-title')).toHaveText(role === 'driver' ? 'Лента грузов' : 'Лента машин');
    expect(box.errors).toEqual([]);
  });
  test(`navigation ${role}: cold listing link opens detail and returns home`, async ({ page }) => {
    const driver = role === 'driver';
    const box = await boot(page, role, { initialPath: driver ? '/cargos/home-cargo' : '/trips/home-trip' });
    await expect(page.getByTestId(driver ? 'cargo-price-value' : 'trip-price-value')).toBeVisible({ timeout: 25000 });
    await page.getByTestId('brand-back').click();
    await expect(page.getByTestId('external-feed-title')).toHaveText(role === 'driver' ? 'Лента грузов' : 'Лента машин');
    expect(box.errors).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  test(`navigation ${role}: counters use separate sources and text search retains filters`, async ({ page }) => {
    const box = await boot(page, role, { owned: true });
    await openProfileSection(page, 'catalog');
    const homeCount = page.getByTestId('external-feed-home-count');
    await expect(homeCount).toContainText(role === 'driver' ? 'Внешние грузы: 100 001' : 'Внешние машины: 100 001');
    if (role === 'client') await expect(homeCount).toContainText('Перевозчики и компании: 0');
    await expect(page.getByTestId('external-freight-entry')).toHaveCount(0);
    expect(box.countReplies.some(reply => reply.kind === (role === 'driver' ? 'cargo' : 'vehicle'))).toBe(true);
    await openProfileSection(page, 'my-work');
    await expect(page.getByTestId('my-work-count')).toContainText('(1)');
    await expect.poll(() => box.myReplies.at(-1)?.data.total).toBe(1);
    await page.getByTestId('bottom-nav-search').click();
    await page.getByTestId('external-feed-filter-origin').click();
    await page.getByTestId('external-feed-location-search').fill('Алматы');
    await page.getByTestId('external-feed-apply-filters').click();
    await expect.poll(() => box.feedQueries.at(-1)?.origin).toBe('Алматы');
    await page.getByTestId('external-feed-text-search').fill('документы');
    await page.getByTestId('external-feed-text-submit').click();
    await expect.poll(() => box.feedQueries.at(-1)?.body_query).toBe('документы');
    await expect(page.getByTestId('external-feed-filter-body')).toContainText('Кузов');
    await expect(page.getByTestId('external-feed-filter-body')).not.toContainText('документы');
    await page.getByTestId('external-feed-filter-body').click();
    await page.getByTestId('external-feed-filter-sheet').getByText('Тент', { exact: true }).click();
    await page.getByTestId('external-feed-apply-filters').click();
    await expect.poll(() => box.feedQueries.at(-1)?.body_type).toBe('tent');
    expect(box.feedQueries.at(-1)).toMatchObject({ origin: 'Алматы', body_query: 'документы' });
    await page.getByTestId('bottom-nav-feed').click();
    await page.getByTestId('bottom-nav-search').click();
    await expect(page.getByTestId('external-feed-text-search')).toHaveValue('документы');
    await page.getByTestId('external-feed-text-clear').click();
    await expect.poll(() => box.feedQueries.at(-1)?.body_query).toBeUndefined();
    expect(box.feedQueries.at(-1)).toMatchObject({ origin: 'Алматы', body_type: 'tent' });
    expect(box.businessWrites).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  test(`navigation ${role}: home favorites and network recovery`, async ({ page }) => {
    const box = await boot(page, role, { marketFail: true });
    const prefix = role === 'driver' ? 'cargo' : 'trip';
    const id = role === 'driver' ? 'home-cargo' : 'home-trip';
    await openProfileSection(page, 'catalog');
    const retry = page.getByTestId(role === 'driver' ? 'cargo-retry' : 'trip-feed-retry');
    await expect(retry).toBeVisible();
    box.marketFail = false;
    await retry.click();
    const card = page.getByTestId(`${prefix}-card-${id}`);
    const bookmark = page.getByTestId(`${prefix}-card-bookmark-${id}`);
    await expect(card).toBeVisible();
    await bookmark.click();
    await expect.poll(() => box.favorites.has(id)).toBe(true);
    await page.getByTestId(`${prefix}-filter-favorites`).click();
    await expect(card).toBeVisible();
    await bookmark.click();
    await expect.poll(() => box.favorites.has(id)).toBe(false);
    await page.getByTestId(`${prefix}-filter-favorites`).click();
    await expect(card).toBeVisible();
    await card.click();
    await expect(page.getByTestId(role === 'driver' ? 'cargo-price-value' : 'trip-price-value')).toBeVisible();
    await page.getByTestId('brand-back').click();
    await expect(card).toBeVisible();
    expect(box.marketQueries.some(q => q.saved_only === 'true')).toBe(true);
    expect(box.marketQueries.every(q => q.path.endsWith(role === 'driver' ? '/cargos' : '/trips'))).toBe(true);
    expect(box.errors).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  test(`006 ${role}: one role feed, direct plus, double tap and cancellation`, async ({ page }) => {
    const box = await boot(page, role, { firstVisit: true });
    const nav = page.getByTestId('bottom-nav');
    await expect(nav.getByRole('button')).toHaveCount(5);
    const screen = page.getByTestId('external-freight-feed-screen');
    await expect(screen).toHaveCount(1);
    await expect(page.getByTestId('external-feed-title')).toHaveText(role === 'driver' ? 'Лента грузов' : 'Лента машин');
    await page.getByTestId('bottom-nav-search').click();
    await expect(screen).toHaveCount(1);
    await expect(page.getByTestId('bottom-nav-search-indicator')).toBeVisible();
    await page.getByTestId('external-feed-text-search').fill('тент');
    await page.getByTestId('external-feed-text-submit').click();
    await expect.poll(() => box.feedQueries.at(-1)?.body_query).toBe('тент');
    const plus = page.getByTestId('bottom-nav-mywork');
    await expect(plus).toHaveAttribute('aria-label', role === 'driver' ? 'Разместить рейс' : 'Разместить груз');
    await plus.evaluate(button => { button.click(); button.click(); });
    await expect(page.getByTestId(role === 'driver' ? 'trip-submit-button' : 'cargo-submit-button')).toBeVisible();
    await page.getByTestId('brand-back').click();
    await expect(page.getByTestId('external-feed-text-search')).toHaveValue('тент');
    await expect(page.getByTestId('bottom-nav-search-indicator')).toBeVisible();
    expect(box.businessWrites).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}

for (const role of ['driver', 'client']) {
  test(`006 ${role}: independent chats, support, unread and deals`, async ({ page }) => {
    const inbox = [
      { id: 'direct', partner_id: 'peer', partner_name: 'Собеседник', last_message: 'Без сделки', unread_count: 2 },
      { id: 'support', partner_id: 'urtruck-support-bot', is_support: true, partner_name: 'Поддержка', last_message: 'Ответ поддержки', unread_count: 1 },
      { id: 'linked', partner_id: 'carrier', deal_id: 'd006', last_message: 'По сделке', unread_count: 0 },
    ];
    const deals = [{ id: 'd006', status: 'accepted', chat_room_id: 'linked', from_city: 'Алматы', to_city: 'Астана',
      driver_id: 'carrier', shipper_id: 'carrier', driver_name: 'Перевозчик', shipper_name: 'Отправитель' }];
    const box = await boot(page, role, { inbox, deals });
    const badge = page.getByTestId('bottom-nav-deals-badge');
    await expect(badge).toHaveText('3');
    await page.getByTestId('bottom-nav-deals').click();
    await page.getByTestId('deals-tab-active').click();
    await expect(page.getByTestId('deals-deal-card')).toBeVisible();
    await page.getByRole('button', { name: 'Чаты', exact: true }).click();
    const rows = page.getByTestId('deal-room-list-card');
    await expect(rows).toHaveCount(3);
    for (const room of inbox.slice(0, 2)) {
      const row = rows.filter({ hasText: room.last_message });
      await expect(row.getByTestId('deal-room-list-unread')).toHaveText(String(room.unread_count));
      await row.click();
      await expect(page.getByText('История ' + room.id, { exact: true })).toBeVisible();
      await expect(page.getByTestId('deal-header-map')).toHaveCount(0);
      await expect(page.getByTestId('deal-status-open')).toHaveCount(0);
      await page.getByTestId('deal-workspace-back').click();
      await expect(page.getByTestId('chats-header')).toBeVisible();
      await expect(row.getByTestId('deal-room-list-unread')).toHaveCount(0);
    }
    await page.getByTestId('chats-back').click();
    await expect(page.getByTestId('bottom-nav-deals-indicator')).toBeVisible();
    await expect(badge).toHaveCount(0);
    await page.getByTestId('deals-deal-card').click();
    await expect(page.getByText('История linked', { exact: true })).toBeVisible();
    await page.getByTestId('deal-workspace-back').click();
    await expect(page.getByTestId('deals-deal-card')).toBeVisible();
    expect(box.businessWrites).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}

test('006 missing room stays unavailable after leaving the inbox', async ({ page }) => {
  const inbox = [{ id: 'removed', partner_id: 'peer', partner_name: 'Собеседник', last_message: 'Удалённый диалог', unread_count: 0 }];
  const box = await boot(page, 'client', { inbox });
  await page.getByTestId('bottom-nav-deals').click();
  await page.getByTestId('deals-open-chats').click();
  const row = page.getByTestId('deal-room-list-card');
  await expect(row).toBeVisible();
  inbox.length = 0;
  await row.click();
  await expect(page.getByTestId('deal-chat-not-found')).toBeVisible();
  await expect(page.getByTestId('deal-status-open')).toHaveCount(0);
  expect(box.errors).toEqual([]);
});

for (const role of ['driver', 'client']) {
  for (const initialPath of ['/chats', '/chats/direct']) {
    test(`006 ${role}: legacy inbox link ${initialPath}`, async ({ page }) => {
      const inbox = [{ id: 'direct', partner_id: 'peer', partner_name: 'Собеседник', last_message: 'Без сделки', unread_count: 2 }];
      const box = await boot(page, role, { initialPath, inbox });
      if (initialPath === '/chats') {
        await expect(page.getByTestId('chats-header')).toBeVisible({ timeout: 25000 });
        await expect(page.getByTestId('deal-room-list-unread')).toHaveText('2');
        await page.getByTestId('deal-room-list-card').click();
      }
      await expect(page.getByText('История direct', { exact: true })).toBeVisible({ timeout: 25000 });
      await page.getByTestId('deal-workspace-back').click();
      await expect(page.getByTestId(initialPath === '/chats' ? 'chats-header' : 'bottom-nav')).toBeVisible();
      expect(box.errors).toEqual([]);
    });
  }
}

// Run against an export built with EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED=false.
for (const role of ['driver', 'client']) {
  test(`006 internal feed ${role}: one city filter across Search, Home and return`, async ({ page }) => {
    test.skip(process.env.EXPO_PUBLIC_EXTERNAL_FREIGHT_FEED_ENABLED !== 'false', 'Requires the internal feed export');
    const box = await boot(page, role, { internal: true, firstVisit: true });
    const kind = role === 'driver' ? 'cargo' : 'trip';
    const endpoint = '/api/v1/market/' + kind + 's';
    const from = page.getByTestId('feed-route-from');
    const to = page.getByTestId('feed-route-to');
    const home = page.getByTestId('bottom-nav-feed');
    const search = page.getByTestId('bottom-nav-search');
    const locate = async city => {
      await page.getByTestId('loc-search').fill(city);
      await page.getByTestId('loc-point-' + city).click();
      await expect(page.getByTestId('loc-search')).toBeHidden();
    };
    await expect(page.getByTestId('bottom-nav-feed-indicator')).toBeVisible();
    await expect(page.getByTestId(kind + '-card-home-' + kind)).toBeVisible();
    await expect(page.getByTestId('external-freight-feed-screen')).toHaveCount(0);
    await to.click();
    await locate('Ташкент');
    await expect.poll(() => box.marketQueries.at(-1)?.to_city).toBe('Ташкент');
    await search.click();
    await expect(page.getByTestId('bottom-nav-search-indicator')).toBeAttached();
    await expect(to).toHaveCount(1);
    await expect(to).toContainText('Ташкент');
    await locate('Алматы');
    await expect.poll(() => box.marketQueries.at(-1)).toMatchObject({ from_city: 'Алматы', to_city: 'Ташкент' });
    for (let i = 0; i < 2; i++) {
      await home.click();
      await home.click();
      if (i === 0) await search.click();
      else await search.evaluate(button => { button.click(); button.click(); });
      await expect(page.getByTestId('loc-search')).toHaveCount(1);
      await page.getByTestId('loc-close').click();
      await expect(page.getByTestId('bottom-nav-feed-indicator')).toBeVisible();
      await expect(from).toHaveCount(1);
      await expect(from).toContainText('Алматы');
      await expect(to).toContainText('Ташкент');
    }
    await page.getByTestId('bottom-nav-deals').click();
    await search.click();
    await page.getByTestId('loc-close').click();
    await expect(from).toContainText('Алматы');
    await expect(to).toContainText('Ташкент');
    await page.getByTestId(kind + '-filter-reset').click();
    await expect.poll(() => box.marketQueries.at(-1)).toMatchObject({ from_city: '', to_city: '' });
    await expect(page.getByTestId('feed-route-clear')).toHaveCount(0);
    expect([...new Set(box.marketQueries.map(q => q.path))]).toEqual([endpoint]);
    expect(box.businessWrites).toEqual([]);
    expect(box.errors).toEqual([]);
  });
}


for (const role of ['driver', 'client']) {
  test('публичный каталог отделён от внешней ленты: ' + role, async ({ page }) => {
    await boot(page, role, { firstVisit: true });
    const count = page.getByTestId('public-catalog-count');
    await expect(count).toContainText(role === 'driver' ? '2 345' : '6 789');
    await expect(page.getByTestId('external-feed-cargo-count').or(page.getByTestId('external-feed-count-breakdown'))).toContainText('100001');
    await count.click();
    await expect(count).toContainText(role === 'driver' ? '2 345' : '6 789');
  });
}
