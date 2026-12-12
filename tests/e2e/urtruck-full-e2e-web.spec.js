// ПОЛНАЯ e2e-регрессия обеих ролей на СОБРАННОМ веб-UI (dist/ + прокси :4599,
// backend :8001 MOCK/BETA). Канонический web-вход: Google + Email.
// Apple — native-only entry и проверяется на соответствующей платформе;
// реальный provider OAuth проходит отдельно после настройки credentials.
const { test, expect } = require('@playwright/test');
const H = require('./helpers/webflow');
const { tid, shot } = H;

const RUN = Date.now().toString(36);
const clientEmail = `client-${RUN}@urtruck.kz`;
const driverEmail = `driver-${RUN}@urtruck.kz`;
const ownerEmail = `owner-${RUN}@urtruck.kz`;

test('Гость открывает публичные грузы из онбординга без доступа к деталям', async ({ page }) => {
  await page.route('**/api/v1/register/guest', route => route.fulfill({
    json: { token: 'guest-cargo-e2e', verification_level: 0 },
  }));
  await page.route('**/api/v1/register/me', route => route.fulfill({
    json: { id: 'guest-cargo-e2e', role: null, verification_level: 0 },
  }));
  await page.route('**/api/v1/market/cargos?*', route => route.fulfill({
    json: {
      cargos: [{ id: 'guest-public-cargo', from_city: 'Алматы', to_city: 'Астана',
        cargo_desc: 'Стройматериалы', cargo_type: 'tent', price: 250000, currency: 'KZT' }],
      total: 1, matching_total: 1, has_more: false, search_contract: 1,
    },
  }));
  await page.goto(H.BASE, { waitUntil: 'domcontentloaded' });
  const guest = page.locator(tid('onb-v2-cta-guest'));
  await guest.click();
  await expect(page.locator(tid('cargo-screen'))).toBeVisible();
  await expect(page.locator(tid('my-work-screen'))).toHaveCount(0);
  await expect(page.locator(tid('bottom-nav-queue'))).toBeVisible();
  await expect(page.locator(tid('external-freight-entry'))).toHaveCount(0);
  await page.locator(tid('cargo-feed-minimal-header-back')).click();
  await expect(guest).toBeVisible();
  await guest.click();
  const card = page.locator(tid('cargo-card-guest-public-cargo'));
  await expect(card).toBeVisible();
  let detailRequests = 0;
  await page.route('**/api/v1/market/cargos/guest-public-cargo', async route => {
    detailRequests += 1;
    await route.fulfill({ status: 403, json: { detail: 'auth_required' } });
  });
  await card.click();
  await expect(page.getByText(/Зарегистрируйтесь, чтобы открыть детали|Sign up to see the details/).first()).toBeVisible();
  expect(detailRequests).toBe(0);
});

// ─────────────────────────── БЛОК A — EMAIL ───────────────────────────
test.describe.serial('A. Вход по EMAIL', () => {
  test('A1. Email beta-вход → в приложении', async ({ page }) => {
    await H.gotoPhoneScreen(page);
    await shot(page, 'A1_01_auth_entry');
    await page.locator(tid('email-v2-input')).click();
    await page.locator(tid('email-v2-input')).fill(clientEmail);
    await shot(page, 'A1_02_email_entered');
    const cta = page.locator(tid('phone-v2-cta'));
    await expect(cta).toBeEnabled();
    await cta.click();
    await page.locator(tid('otp-v2-cells')).waitFor({ state: 'visible', timeout: 15000 });
    await shot(page, 'A1_03_otp_screen');
    await page.locator(tid('otp-v2-cells')).click();
    await page.locator(tid('otp-v2-input')).fill(H.BETA_CODE);
    const role = page.locator(tid('role-v2-screen'));
    const nav = page.locator(tid('bottom-nav'));
    await Promise.race([
      role.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {}),
      nav.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {}),
    ]);
    if (await role.isVisible().catch(() => false)) {
      await shot(page, 'A1_04_role_screen');
      await expect(page.locator(tid('role-v2-client'))).toBeVisible();
    } else {
      // Local beta deliberately supplies the ready demo driver profile.
      await expect(nav).toBeVisible();
    }
    await shot(page, 'A1_05_in_app');
    await expect(nav).toBeVisible();
  });

  test('A2. Водитель по email → роль водитель', async ({ page }) => {
    await H.emailLogin(page, driverEmail, 'driver', { name: 'QA Driver', city: 'Алматы' });
    await shot(page, 'A2_01_driver_in_app');
    await expect(page.locator(tid('bottom-nav-queue'))).toBeVisible();
    await expect(page.locator(tid('bottom-nav-publish'))).toHaveCount(0);
  });

  test('A3. Валидация: кривой email, неверный код, consent', async ({ page, request }) => {
    await H.gotoPhoneScreen(page);
    await page.locator(tid('email-v2-input')).click();
    await page.locator(tid('email-v2-input')).fill('abc@');
    await shot(page, 'A3_01_bad_email');
    await expect(page.locator(tid('phone-v2-cta'))).toBeDisabled();

    await page.locator(tid('email-v2-input')).fill(`bad-${RUN}@urtruck.kz`);
    await expect(page.locator(tid('phone-v2-cta'))).toBeEnabled();
    await page.locator(tid('phone-v2-cta')).click();
    await page.locator(tid('otp-v2-cells')).waitFor({ state: 'visible', timeout: 15000 });
    await page.locator(tid('otp-v2-cells')).click();
    await page.locator(tid('otp-v2-input')).fill('1357');
    await page.waitForTimeout(1500);
    await shot(page, 'A3_02_wrong_code');
    await expect(page.locator(tid('bottom-nav'))).toHaveCount(0);
    await expect(page.locator(tid('otp-v2-cells'))).toBeVisible();

    const r = await request.post(`${H.API}/register/email/send`, {
      data: { email: `noconsent-${RUN}@urtruck.kz`, consent: false },
    });
    expect(r.status()).toBe(400);
  });

  test('A4. Токен сохраняется: reload не требует повторного входа', async ({ page }) => {
    const persistEmail = `persist-${RUN}@urtruck.kz`;
    await H.emailLogin(page, persistEmail, 'client', { name: 'QA Persist', city: 'Астана' });
    await expect(page.locator(tid('bottom-nav'))).toBeVisible();
    const token = await page.evaluate(() => window.localStorage.getItem('ur_reg_token'));
    expect(token).toBeTruthy();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator(tid('bottom-nav'))).toBeVisible({ timeout: 20000 });
    await expect(page.locator(tid('onb-v2-cta-phone'))).toHaveCount(0);
    await shot(page, 'A4_01_after_reload');
  });

  test('A5. OtpV2: «Изменить e-mail» и повторная отправка', async ({ page }) => {
    await H.gotoPhoneScreen(page);
    await page.locator(tid('email-v2-input')).click();
    await page.locator(tid('email-v2-input')).fill(`resend-${RUN}@urtruck.kz`);
    await page.locator(tid('phone-v2-cta')).click();
    await page.locator(tid('otp-v2-cells')).waitFor({ state: 'visible', timeout: 15000 });
    await expect(page.locator(tid('otp-v2-change-phone'))).toBeVisible();
    await shot(page, 'A5_01_otp_resend_timer');
    await page.locator(tid('otp-v2-change-phone')).click();
    await expect(page.locator(tid('email-v2-input'))).toBeVisible({ timeout: 10000 });
    await shot(page, 'A5_02_back_to_email');
  });
});

// ─────────────────── БЛОК B — SOCIAL AUTH ENTRY ──────────────────────
test.describe('B. Web auth entry', () => {
  test('B1. Google и Email видимы, Apple и телефонный login отсутствуют на web', async ({ page }) => {
    await H.gotoPhoneScreen(page);
    await expect(page.locator(tid('auth-google'))).toBeVisible();
    await expect(page.locator(tid('email-v2-input'))).toBeVisible();
    await expect(page.locator(tid('auth-apple'))).toHaveCount(0);
    await expect(page.locator(tid('auth-tab-phone'))).toHaveCount(0);
    await expect(page.locator(tid('phone-v2-input'))).toHaveCount(0);
    await expect(page.locator(tid('auth-legal-consent'))).toBeVisible();
    await shot(page, 'B1_01_social_auth_entry');
  });
});

// ─────────────────────── БЛОК C — ВОДИТЕЛЬ ────────────────────────────
test.describe.serial('C. Водитель — регрессия', () => {
  test('C2. Таб-бар: текущие 4 вкладки, без Chats/Publish/Profile', async ({ page }) => {
    await H.emailLogin(page, `drv-tabs-${RUN}@urtruck.kz`, 'driver');
    for (const t of ['feed', 'mywork', 'deals', 'queue']) {
      await expect(page.locator(tid(`bottom-nav-${t}`))).toBeVisible();
    }
    await expect(page.locator(tid('bottom-nav-publish'))).toHaveCount(0);
    await expect(page.locator(tid('bottom-nav-chats'))).toHaveCount(0);
    await expect(page.locator(tid('bottom-nav-profile'))).toHaveCount(0);
    await shot(page, 'C2_01_driver_tabs');
  });

  test('C3+C5. Feed открывается, Queue открывается', async ({ page }) => {
    await H.emailLogin(page, `drv-nav-${RUN}@urtruck.kz`, 'driver');
    await page.locator(tid('bottom-nav-feed')).click();
    await page.waitForTimeout(800);
    await shot(page, 'C3_01_feed');
    await page.locator(tid('bottom-nav-queue')).click();
    await expect(page.locator(tid('border-screen-v2'))).toBeVisible({ timeout: 10000 });
    await page.getByTestId('border-tab-checkpoints').click();
    await expect(page.locator(tid('border-country-filter'))).toBeVisible();
    await shot(page, 'C5_01_queue');
  });
});

// ─────────────────────── БЛОК D — КЛИЕНТ + кросс-роль ─────────────────
test.describe.serial('D. Клиент — регрессия + кросс-роль ставка', () => {
  let clientToken = null;
  let cargoId = null;

  test('D1. Клиент публикует груз (API, валюта KZT/₸) и видит его в «Мои грузы»', async ({ page, request }) => {
    clientToken = await H.apiEmailToken(request, ownerEmail, 'client');
    expect(clientToken).toBeTruthy();
    await H.openAuthenticated(page, clientToken, 'client');
    const res = await H.apiCreateCargo(request, clientToken, {
      cargo_desc: 'QA Груз ₸', price: 420000, currency: 'KZT',
    });
    expect(res.status).toBeLessThan(300);
    cargoId = res.body.id || res.body.cargo_id || (res.body.cargo && res.body.cargo.id);
    expect(cargoId).toBeTruthy();
    await page.locator(tid('bottom-nav-mywork')).click();
    await page.waitForTimeout(1000);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator(tid('bottom-nav-mywork')).click();
    await page.waitForTimeout(1200);
    await shot(page, 'D1_01_my_cargo');
    await expect(page.locator(tid('my-cargo-card')).first()).toBeVisible({ timeout: 10000 });
  });

  test('D2. Водитель ставит ставку (API) → владелец видит оффер (₸) и принимает через UI → deal', async ({ page, request }) => {
    expect(cargoId).toBeTruthy();
    const driverToken = await H.apiEmailToken(request, `drv-bid-${RUN}@urtruck.kz`, 'driver');
    const bid = await H.apiCreateBid(request, driverToken, cargoId, 400000);
    expect(bid.status).toBeLessThan(300);

    await H.openAuthenticated(page, clientToken, 'client');
    await page.locator(tid('bottom-nav-mywork')).click();
    await page.waitForTimeout(1200);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator(tid('bottom-nav-mywork')).click();
    await page.waitForTimeout(1500);
    const offersCta = page.locator(tid('cargo-offers-cta')).first();
    await offersCta.waitFor({ state: 'visible', timeout: 10000 });
    await offersCta.click();
    await page.waitForTimeout(1500);
    await shot(page, 'D2_01_offer_in_cargodetail');

    // Current Deals is a two-step flow: MyWork opens the Offers tab, then
    // the concrete offer card opens the actionable bid detail.
    await page.locator(tid('deals-driver-bid')).first().click();

    const acceptedPrice = page.locator(tid('cargo-price-value'));
    await expect(acceptedPrice).toContainText('₸');
    await expect(acceptedPrice).toContainText(/420\s?000/);
    await expect(acceptedPrice).not.toContainText('$');
    await expect(page.getByRole('button', { name: /Принять.*₸400\s?000/ })).toBeVisible();

    const accept = page.locator(tid('bid-accept')).first();
    await accept.waitFor({ state: 'visible', timeout: 10000 });
    await accept.click();
    const confirm = page.locator(tid('cargo-confirm-modal-confirm'));
    await confirm.waitFor({ state: 'visible', timeout: 10000 });
    await confirm.click();
    await page.waitForTimeout(2000);
    await shot(page, 'D2_02_after_accept_ui');

    const deals = await request.get(`${H.API}/market/deals`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    const dj = await deals.json().catch(() => ({}));
    const darr = Array.isArray(dj) ? dj : (dj.deals || []);
    expect(darr.length).toBeGreaterThan(0);
  });

  test('D4. Клиентский таб-бар: размещение внутри MyWork, без legacy tabs', async ({ page, request }) => {
    const token = await H.apiEmailToken(request, `cli-tabs-${RUN}@urtruck.kz`, 'client');
    await H.openAuthenticated(page, token, 'client');
    for (const t of ['mywork', 'feed', 'deals', 'queue']) {
      await expect(page.locator(tid(`bottom-nav-${t}`))).toBeVisible();
    }
    await expect(page.locator(tid('bottom-nav-publish'))).toHaveCount(0);
    await expect(page.locator(tid('bottom-nav-chats'))).toHaveCount(0);
    await expect(page.locator(tid('bottom-nav-profile'))).toHaveCount(0);
    await page.locator(tid('bottom-nav-mywork')).click();
    const placeCargo = page.locator(tid('mytrips-place-cargo'));
    await expect(placeCargo).toHaveCount(1);
    await expect(placeCargo).toBeVisible({ timeout: 10000 });
    await placeCargo.click();
    await expect(page.locator(tid('cargo-desc-input'))).toBeVisible({ timeout: 10000 });
    await shot(page, 'D4_01_client_mywork');
  });
});
