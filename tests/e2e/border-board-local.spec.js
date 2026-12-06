const { test, expect } = require('@playwright/test');
const H = require('./helpers/webflow');

async function loginDriver(page, label) {
  if (process.env.E2E_BORDER_TOKEN) return H.openAuthenticated(page, process.env.E2E_BORDER_TOKEN, 'driver');
  return H.emailLogin(page, `${label}-${Date.now()}@urtruck.kz`, 'driver');
}

test('driver can retry an unavailable vehicle list without seeing an empty garage', async ({ page }) => {
  let vehiclesAvailable = false;
  await page.route('**/borders/context', route => route.fulfill({
    json: { context_version: 1, role: 'driver', vehicles: [], vehicles_available: vehiclesAvailable, deals: [], trips: [] },
  }));

  await loginDriver(page, 'border-vehicles-retry');
  await page.locator(H.tid('bottom-nav-queue')).click();
  const error = page.getByTestId('border-driver-vehicles-error');
  const empty = page.getByTestId('border-driver-empty-vehicle');
  const addVehicle = page.getByTestId('border-add-vehicle');
  await expect(error.getByRole('alert')).toHaveText('Не удалось загрузить машины');
  await expect(empty).toHaveCount(0);
  await expect(addVehicle).toHaveCount(0);

  vehiclesAvailable = true;
  await error.getByRole('button').click();
  await expect(error).toHaveCount(0);
  await expect(empty).toBeVisible();
  await expect(addVehicle).toBeVisible();
});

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
  await loginDriver(page, 'board');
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

  // A draft plate must not silently become an applied filter when changing status.
  await board.getByTestId('border-board-search').fill('DRAFT123');
  await board.getByTestId('border-board-statuses').click();
  await board.getByRole('checkbox', { name: 'Пропуск отозван' }).click();
  await board.getByTestId('border-board-apply').click();
  await expect.poll(() => requests.at(-1)).toEqual({ statuses: ['Pending', 'Called'], plate: '', page: '1' });

  unavailable = true;
  await board.getByRole('button', { name: 'Обновить' }).click();
  await expect(board.getByText('Не удалось получить данные CGR. Повторите.')).toBeVisible();
  await expect(board.getByText('QA0001', { exact: true })).toBeVisible();
  await expect(board.getByText('На онлайн-табло пока нет записи')).toHaveCount(0);

  unavailable = false;
  const search = board.getByTestId('border-board-search');
  await search.fill('MISSING0001');
  await search.press('Enter');
  await expect.poll(() => requests.at(-1)).toEqual({ statuses: ['Pending', 'Called'], plate: 'MISSING0001', page: '1' });
  await expect(board.getByText('На онлайн-табло пока нет записи')).toBeVisible();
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
  await tracked.getByRole('button', { name: 'Убрать из сохранённых' }).click();
  await expect(tracked).toHaveCount(0);
  await page.reload();
  await openBorder();
  await expect(page.getByTestId('border-plate-input')).toBeVisible();
  await expect(tracked).toHaveCount(0);
});

test('booking details hide the global nav without breaking hooks, then reminders return to details', async ({ page }) => {
  let useSingleBooking = false;
  const bookings = [
    { booking_id: 'local-booking-a', plate: 'TEST335', checkpoint: 'Нур Жолы - Хоргос', queue_datetime: '2099-12-06T10:00:00+05:00', status: 'in_queue' },
    { booking_id: 'local-booking-b', plate: 'TEST335', checkpoint: 'Калжат - Дулаты', queue_datetime: '2099-12-08T11:00:00+05:00', status: 'called' },
  ];
  await page.route('**/borders/catalog', route => route.fulfill({
    json: { checkpoints: [
      { id: 'nur_zholy', name: 'Нур Жолы - Хоргос', name_ru: 'Нур Жолы - Хоргос', country: 'CN' },
      { id: 'kalzhat', name: 'Калжат - Дулаты', name_ru: 'Калжат - Дулаты', country: 'CN' },
    ], countries: [{ country: 'CN' }] },
  }));
  await page.route('**/borders/lookup?*', route => route.fulfill({ json: {
    success: true, found: true, plate: 'TEST335', ...bookings[0], bookings: useSingleBooking ? [bookings[0]] : bookings,
  } }));
  let watched = false;
  let watchWrites = 0;
  await page.route('**/borders/watch', async route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { watches: watched ? [{ plate: 'TEST335', checkpoint: bookings[0].checkpoint, queue_datetime: bookings[0].queue_datetime }] : [] } });
    }
    watchWrites += 1;
    if (watchWrites === 1) {
      await new Promise(resolve => setTimeout(resolve, 250));
      return route.fulfill({ status: 503, json: { detail: 'Temporary source failure' } });
    }
    watched = route.request().method() === 'POST';
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/borders/booking-reminders/**', route => route.fulfill({ json: {
    booking_id: bookings[0].booking_id, plate: bookings[0].plate,
    checkpoint: bookings[0].checkpoint, queue_datetime: bookings[0].queue_datetime,
    status: bookings[0].status,
    options: [10080, 2880, 1440, 720, 120, 60].map(minutes => ({ minutes, enabled: false, status: 'disabled', due_at: null })),
  } }));

  await loginDriver(page, 'border-detail');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(H.tid('bottom-nav-queue')).click();
  for (const name of ['vehicles', 'checkpoints', 'board']) {
    const tab = page.getByTestId(`border-tab-${name}`);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toHaveCSS('background-color', 'rgb(0, 122, 77)');
    await expect(tab.locator('text=/Мои машины|Пункты пропуска|Табло/')).toHaveCSS('color', 'rgb(255, 255, 255)');
  }
  await page.getByTestId('border-tab-vehicles').click();
  const vehicleCard = page.getByTestId('border-driver-vehicle-card');
  await expect(vehicleCard.getByTestId('border-refresh-all')).toBeVisible();
  await expect(vehicleCard.getByTestId('border-manage-vehicles')).toBeVisible();
  const titleBox = await vehicleCard.getByText(/Мои машины|My vehicles/).first().boundingBox();
  const actionsBox = await vehicleCard.getByTestId('border-refresh-all').boundingBox();
  expect(actionsBox.y).toBeGreaterThan(titleBox.y);
  await page.getByTestId('border-plate-input').fill('TEST335');
  await page.getByTestId('border-plate-check').click();
  const lookupBookings = page.getByTestId('border-lookup-bookings');
  await expect(lookupBookings).toBeVisible();
  await lookupBookings.getByText(/Открыть бронь|Open booking/).first().click();

  const detail = page.getByTestId('border-booking-detail');
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId('border-booking-countdown')).toHaveText(/\d+\s*(д|ч|мин)/);
  await expect(page.getByTestId('bottom-nav')).toBeHidden();
  await detail.getByRole('button', { name: /Следить за изменением статуса|Track status changes/ }).click();

  const reminders = page.getByTestId('border-notifications-screen');
  await expect(reminders).toBeVisible();
  await expect(reminders.getByText(/^Следить за изменением статуса\./)).toBeVisible();
  const watchSwitch = reminders.getByTestId('border-notification-booking-watch');
  await expect(watchSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(watchSwitch).toBeEnabled();
  expect(watchWrites).toBe(0);
  const failedWatchRequest = watchSwitch.click();
  await expect(watchSwitch).toBeDisabled();
  await watchSwitch.click({ force: true });
  await failedWatchRequest;
  await expect(page.getByTestId('border-watch-update-error')).toBeVisible();
  await expect(watchSwitch).toHaveAttribute('aria-checked', 'false');
  expect(watchWrites).toBe(1);
  await watchSwitch.click();
  await expect(watchSwitch).toHaveAttribute('aria-checked', 'true');
  await expect(watchSwitch).toContainText(/Уведомления включены|Notifications on/);
  expect(watchWrites).toBe(2);
  for (const minutes of [10080, 2880, 1440, 720, 120, 60]) {
    await expect(reminders.getByTestId(`border-reminder-${minutes}`)).toBeVisible();
  }
  await reminders.getByRole('button', { name: /Назад|Back/ }).click();
  await expect(detail).toBeVisible();
  await expect(page.getByTestId('bottom-nav')).toBeHidden();
  await detail.getByRole('button', { name: /Назад|Back/ }).click();
  await expect(page.getByTestId('bottom-nav')).toBeVisible();
  useSingleBooking = true;
  await page.getByTestId('border-plate-check').click();
  await page.getByTestId('border-manual-open-booking').click();
  await expect(detail).toBeVisible();
  await expect(detail.getByText('TEST335', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: /Следить за изменением статуса|Track status changes/ }).click();
  await expect(reminders.getByTestId('border-reminder-10080')).toBeVisible();
  await reminders.getByRole('button', { name: /Назад|Back/ }).click();
  await detail.getByRole('button', { name: /Назад|Back/ }).click();
  await page.getByTestId('border-tab-checkpoints').click();
  const china = page.getByTestId('border-country-CN');
  const all = page.getByTestId('border-country-ALL');
  await china.click();
  await expect(china).toHaveCSS('background-color', 'rgb(232, 246, 239)');
  await expect(china.locator('text=Китай')).toHaveCSS('color', 'rgb(20, 34, 28)');
  await all.click();
  await expect(all).toHaveCSS('background-color', 'rgb(232, 246, 239)');
});
