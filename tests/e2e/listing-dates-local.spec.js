// Только одноразовый локальный backend: роли и синтетические объявления.
const { test, expect } = require('@playwright/test');
const H = require('./helpers/webflow');
const fs = require('fs');
const stamp = Date.now().toString(36);
test('карточки обеих ролей показывают разные календарные даты публикации и выезда', async ({ page, request }) => {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(H.BASE)) throw new Error('Требуется изолированный локальный backend');
  const shipper = await H.apiEmailToken(request, `age-client-${stamp}@urtruck.qa`, 'client');
  const driver = await H.apiEmailToken(request, `age-driver-${stamp}@urtruck.qa`, 'driver');
  const timeZone = 'Asia/Almaty';
  const today = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', timeZone }).format(new Date());
  const date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const eventDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(date));
  const cargo = await H.apiCreateCargo(request, shipper, { pickup_date: date, cargo_desc: 'Проверка даты груза' });
  expect(cargo.status).toBe(200);
  const trip = await request.post(`${H.API}/market/trips`, { headers: { Authorization: `Bearer ${driver}` }, data: {
    from_city: 'Алматы', to_city: 'Урумчи', from_country: 'KZ', to_country: 'CN',
    truck_type: 'tent', price: 300000, currency: 'KZT', departure: date,
  }});
  expect(trip.status()).toBe(200);
  const tripId = (await trip.json()).id;
  await page.setViewportSize({ width: 390, height: 844 });
  fs.mkdirSync('/tmp/urtruck-740-screenshots', { recursive: true });
  await H.openAuthenticated(page, driver, 'driver');
  await page.getByTestId('bottom-nav-feed').click();
  const cargoCard = page.getByTestId(`cargo-card-${cargo.body.id}`);
  await expect(cargoCard).toBeVisible({ timeout: 20000 });
  await expect(cargoCard.getByTestId(`cargo-card-age-${cargo.body.id}`)).toContainText(`Размещено: ${today}`);
  await expect(cargoCard).toContainText(`Погрузка: ${eventDate}`);
  await cargoCard.screenshot({ path: '/tmp/urtruck-740-screenshots/cargo-web.png' });
  await H.openAuthenticated(page, shipper, 'client');
  await page.getByTestId('bottom-nav-feed').click();
  const tripCard = page.getByTestId(`trip-card-${tripId}`);
  await expect(tripCard).toBeVisible({ timeout: 20000 });
  await expect(tripCard.getByTestId(`trip-card-age-${tripId}`)).toContainText(`Размещено: ${today}`);
  await expect(tripCard).toContainText(`Выезд: ${eventDate}`);
  await tripCard.screenshot({ path: '/tmp/urtruck-740-screenshots/trip-web.png' });
});
