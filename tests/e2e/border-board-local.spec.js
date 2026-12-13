const { test, expect } = require('@playwright/test');
const H = require('./helpers/webflow');

test('online board searches beyond the current page and keeps the selected checkpoint', async ({ page }) => {
  const checkpoint = { id: 'bahty_pokitu', name: 'Бахты - Покиту', name_ru: 'Бахты - Покиту', country: 'CN' };
  await page.route('**/borders/catalog', route => route.fulfill({
    json: { checkpoints: [checkpoint], countries: [{ country: 'CN' }] },
  }));
  const requests = [];
  await page.route('**/borders/online-board?*', route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push({ checkpoint: query.get('checkpoint'), plate: query.get('plate'), page: query.get('page') });
    const current = Number(query.get('page'));
    const searching = Boolean(query.get('plate'));
    const plate = searching || current === 2 ? 'TEST222' : 'TEST111';
    return route.fulfill({ json: {
      rows: [{ plate, checkpoint: checkpoint.name, date: '25.11.2026', slot: '11:00–12:00', status: 'В очереди' }],
      statuses: [{ code: 'Pending', label: 'В очереди' }],
      total: searching ? 1 : 2,
      range_start: current,
      range_end: current,
      page: current,
      has_next: current === 1 && !searching,
      updated_at: '2026-11-25T12:00:00Z',
    } });
  });
  await H.emailLogin(page, 'board-' + Date.now() + '@urtruck.kz', 'driver');
  await page.locator(H.tid('bottom-nav-queue')).click();
  await page.getByTestId('border-tab-board').click();
  const board = page.getByTestId('border-board-screen');
  await board.getByTestId('border-board-checkpoint').click();
  await board.getByText(checkpoint.name, { exact: true }).click();
  await expect(board.getByText('TEST111', { exact: true })).toBeVisible();
  await expect(board.getByTestId('border-board-range')).toHaveText('1–1 из 2');
  await board.getByTestId('border-board-next').click();
  await expect(board.getByTestId('border-board-range')).toHaveText('2–2 из 2');
  await expect(board.getByText('TEST222', { exact: true })).toBeVisible();
  const search = board.getByTestId('border-board-search');
  await search.fill('TEST222');
  await search.press('Enter');
  await expect.poll(() => requests.at(-1)).toEqual({ checkpoint: checkpoint.id, plate: 'TEST222', page: '1' });
  await expect(board.getByText('TEST222', { exact: true })).toBeVisible();
  await expect(board.getByText('TEST111', { exact: true })).toHaveCount(0);
});

test('filters the full board and distinguishes zero from source failure', async ({ page }) => {
  const checkpoint = { id: 'kalzhat', name: 'Калжат - Дулаты', name_ru: 'Калжат - Дулаты', country: 'CN' };
  const statuses = [
    { code: 'Pending', label: 'В очереди' },
    { code: 'Called', label: 'Вызван на пункт пропуска' },
    { code: 'Revoked', label: 'Пропуск отозван' },
  ];
  const requests = [];
  let unavailable = false;
  await page.route('**/borders/catalog', route => route.fulfill({
    json: { checkpoints: [checkpoint], countries: [{ country: 'CN' }] },
  }));
  await page.route('**/borders/online-board?*', route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push({ statuses: params.getAll('statuses'), plate: params.get('plate'), page: params.get('page') });
    if (unavailable) return route.fulfill({ status: 502, json: { detail: 'Source unavailable' } });
    const rows = params.get('plate') ? [] : [
      { plate: 'QA0001', checkpoint: checkpoint.name, date: '25.11.2026', slot: '08:00–09:00', status: 'В очереди' },
    ];
    return route.fulfill({ json: { rows, statuses, total: rows.length, page: 1, has_next: false, updated_at: '2026-11-25T12:00:00Z' } });
  });

  await H.emailLogin(page, 'board-filter-' + Date.now() + '@urtruck.kz', 'driver');
  await page.locator(H.tid('bottom-nav-queue')).click();
  await page.getByTestId('border-tab-board').click();
  const board = page.getByTestId('border-board-screen');
  await board.getByTestId('border-board-checkpoint').click();
  await board.getByText(checkpoint.name, { exact: true }).click();
  await expect(board.getByText('QA0001', { exact: true })).toBeVisible();

  await board.getByTestId('border-board-statuses').click();
  await board.getByRole('checkbox', { name: 'Пропуск отозван' }).click();
  await board.getByTestId('border-board-apply').click();
  await expect.poll(() => requests.at(-1)).toEqual({ statuses: ['Pending', 'Called'], plate: '', page: '1' });

  unavailable = true;
  await board.getByRole('button', { name: 'Обновить' }).click();
  await expect(board.getByText('Не удалось получить данные CGR. Повторите.')).toBeVisible();
  await expect(board.getByText('QA0001', { exact: true })).toBeVisible();
  await expect(board.getByText('По этим фильтрам записей нет')).toHaveCount(0);

  unavailable = false;
  const search = board.getByTestId('border-board-search');
  await search.fill('MISSING0001');
  await search.press('Enter');
  await expect.poll(() => requests.at(-1)).toEqual({ statuses: ['Pending', 'Called'], plate: 'MISSING0001', page: '1' });
  await expect(board.getByText('По этим фильтрам записей нет')).toBeVisible();
  await expect(board.getByText('QA0001', { exact: true })).toHaveCount(0);
});

test('saves and removes a checked plate across reloads without adding a vehicle', async ({ page }) => {
  const plate = 'TEST7777';
  await page.route('**/borders/lookup?*', route => route.fulfill({
    json: { success: true, found: false, plate },
  }));
  await H.emailLogin(page, 'board-save-' + Date.now() + '@urtruck.kz', 'driver');
  const openBorder = () => page.locator(H.tid('bottom-nav-queue')).click();
  await openBorder();
  const lookup = page.getByTestId('border-plate-search');
  await expect(lookup.getByText('Поиск по госномеру', { exact: true })).toHaveCount(1);
  await expect(lookup.getByTestId('border-plate-check')).toHaveText('Найти');
  const input = page.getByTestId('border-plate-input');
  await input.fill(plate);
  await page.getByTestId('border-plate-check').click();
  const tracked = page.getByTestId('border-tracked-plates');
  await expect(tracked).toHaveCount(0);
  await page.getByRole('button', { name: 'Сохранить номер' }).click();
  await expect(tracked.getByText(plate, { exact: true })).toBeVisible();
  await expect(page.getByTestId('border-driver-vehicle-card').getByText(plate, { exact: true })).toHaveCount(0);
  await page.reload();
  await openBorder();
  await expect(tracked.getByText(plate, { exact: true })).toBeVisible();
  await tracked.getByRole('button', { name: 'Убрать сохранённый номер' }).click();
  await expect(tracked).toHaveCount(0);
  await page.reload();
  await openBorder();
  await expect(page.getByTestId('border-plate-input')).toBeVisible();
  await expect(tracked).toHaveCount(0);
});

test('calendar gives up within 15 seconds, recovers and ignores a previous checkpoint response', async ({ page }) => {
  const bakhty = { id: 'bahty_pokitu', name: 'Бахты - Покиту', country: 'CN' };
  const aisha = { id: 'aisha_bibi', name: 'Айша-Биби - Чон-Какпа', country: 'KG' };
  const calendarData = (checkpoint, standard, premium) => ({
    name: checkpoint.name,
    booking_calendar: [
      { date: '2026-12-31', standard_free: standard, premium_free: premium },
      { date: '2027-01-02', standard_free: standard + 1, premium_free: premium + 1 },
    ],
  });
  await page.route('**/borders/catalog', route => route.fulfill({
    json: { checkpoints: [bakhty, aisha], countries: [{ country: 'CN' }, { country: 'KG' }] },
  }));
  let bakhtyMode = 'slow';
  let resolveSlow;
  const slowReply = new Promise(resolve => { resolveSlow = resolve; });
  let slowRequestCount = 0;
  await page.route('**/borders/live/**', async route => {
    const isBakhty = new URL(route.request().url()).pathname.endsWith(bakhty.id);
    if (isBakhty && bakhtyMode === 'slow') {
      slowRequestCount += 1;
      await slowReply;
      await route.fulfill({ json: calendarData(bakhty, 85, 61) }).catch(() => {});
      return;
    }
    if (isBakhty && bakhtyMode === 'error') return route.fulfill({ status: 502, json: {} });
    if (isBakhty && bakhtyMode === 'offline') return route.abort('internetdisconnected');
    return route.fulfill({ json: isBakhty ? calendarData(bakhty, 45, 12) : calendarData(aisha, 28, 7) });
  });

  const openCheckpoints = async () => {
    await page.getByTestId('bottom-nav-queue').click();
    await page.getByTestId('border-tab-checkpoints').click();
    await page.getByTestId('border-country-ALL').click();
  };
  await H.emailLogin(page, 'calendar-' + Date.now() + '@urtruck.kz', 'driver');
  await openCheckpoints();
  const select = name => page.getByTestId('border-checkpoint-chip').filter({ hasText: name }).click();
  const retry = page.getByRole('button', { name: 'Повторить' });
  const loading = page.getByTestId('border-live-loading');
  const calendar = page.getByTestId('border-booking-calendar');

  try {
    await page.getByTestId('border-checkpoint-chip').filter({ hasText: 'Покиту' }).evaluate(node => {
      node.addEventListener('click', () => performance.mark('calendar-test-start'), { once: true, capture: true });
    });
    await select('Покиту');
    await expect(loading).toBeVisible();
    const elapsed = await retry.evaluate(node => performance.now() - performance.getEntriesByName('calendar-test-start')[0].startTime, null,
      { timeout: 15000 });
    expect(elapsed).toBeLessThanOrEqual(15000);
    console.log(`Бахты — ошибка за ${Math.round(elapsed)} мс`);
    await expect(loading).toHaveCount(0);

    bakhtyMode = 'error';
    const badResponse = page.waitForResponse(response => response.url().includes(`/live/${bakhty.id}`) && response.status() === 502);
    await retry.click();
    await badResponse;
    await expect(retry).toBeVisible();
    await expect(loading).toHaveCount(0);

    bakhtyMode = 'offline';
    const failedRequest = page.waitForEvent('requestfailed', req => req.url().includes(`/live/${bakhty.id}`));
    await retry.click();
    await failedRequest;
    await expect(retry).toBeVisible();
    await expect(loading).toHaveCount(0);

    bakhtyMode = 'good';
    await retry.click();
    await expect(calendar.getByText('45', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '100 МРП', exact: true }).click();
    await expect(calendar.getByText('12', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Все даты' }).click();
    await expect(calendar.getByText('13', { exact: true })).toBeVisible();

    bakhtyMode = 'slow';
    await select('Покиту');
    await expect.poll(() => slowRequestCount).toBe(2);
    await select('Чон-Какпа');
    await expect(calendar.getByText('7', { exact: true })).toBeVisible();
    resolveSlow();
    await page.getByRole('button', { name: '1 МРП', exact: true }).click();
    await expect(calendar.getByText('28', { exact: true })).toBeVisible();
    await expect(calendar.getByText('85', { exact: true })).toHaveCount(0);

    await page.reload();
    await openCheckpoints();
    await select('Чон-Какпа');
    await expect(calendar.getByText('28', { exact: true })).toBeVisible();
  } finally {
    resolveSlow();
  }
});
