// Общие helpers для полной e2e-регрессии на СОБРАННОМ веб-UI (dist/ через
// scripts/e2e-static-proxy.js). Backend :8001 в MOCK/BETA (dev) → код 0000.
//
// Живой стек входа: OnboardingV2 → AuthV2(Google/Email; Apple только на
// поддерживаемой native-платформе) → OtpV2 →
// (RoleV2 → ProfileV2) → Main. Phone больше не является login-каналом.
const { expect } = require('@playwright/test');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:4599';
const API = `${BASE}/api/v1`;
const BETA_CODE = process.env.E2E_BETA_CODE || '0000';
const SHOTS = 'qa/screenshots/e2e-web';

const tid = (id) => `[data-testid="${id}"]`;

function phoneForEmail(email) {
  let hash = 0;
  for (const char of String(email)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `+7701${String(hash % 10_000_000).padStart(7, '0')}`;
}

async function shot(page, name) {
  try { await page.screenshot({ path: `${SHOTS}/${name}.png` }); } catch {}
}

// Открыть общий экран входа Google/Email через начальный экран приложения.
// Apple скрыт на web и поэтому не является обязательным web E2E контрактом.
async function gotoPhoneScreen(page) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const email = page.locator(tid('email-v2-input'));
  if (!(await email.isVisible().catch(() => false))) {
    const login = page.getByRole('button', { name: 'Вход или регистрация' });
    if (await login.isVisible().catch(() => false)) await login.click();
  }
  await email.waitFor({ state: 'visible', timeout: 15000 });
  await expect(page.locator(tid('auth-google'))).toBeVisible();
  await expect(page.locator(tid('auth-legal-consent'))).toBeVisible();
}

// Первый вход штатно открывает внешнюю ленту поверх Main. Возвращаемся
// настоящей кнопкой, сохраняя все последующие проверки сделки/навигации.
async function dismissFirstVisit(page) {
  await expect(page.getByTestId('bottom-nav')).toBeAttached({ timeout: 20000 });
  const back = page.getByTestId('external-feed-back');
  if (await back.isVisible()) await back.click();
  await expect(page.getByTestId('bottom-nav')).toBeVisible({ timeout: 20000 });
}

// Ввести код на OtpV2 и, если новый юзер, пройти канонический профиль 2/2.
// Короткий onboarding собирает обязательные имя, телефон и компанию. Это
// реальный контракт ProfileV2: без компании роль не должна считаться
// сохранённой, поэтому E2E не подменяет его прямой записью в localStorage.
async function passOtpAndOnboard(page, role, { name = 'QA Tester', phone = '+77011234567' } = {}) {
  const cells = page.locator(tid('otp-v2-cells'));
  await cells.waitFor({ state: 'visible', timeout: 15000 });
  await cells.click();
  await page.locator(tid('otp-v2-input')).fill(BETA_CODE);

  const roleScreen = page.locator(tid('role-v2-screen'));
  const nav = page.locator(tid('bottom-nav'));
  await Promise.race([
    roleScreen.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {}),
    nav.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {}),
  ]);

  if (await roleScreen.isVisible().catch(() => false)) {
    await page.locator(tid(role === 'driver' ? 'role-v2-driver' : 'role-v2-client')).click();
    await page.locator(tid('role-v2-cta')).click();
    const profile = page.locator(tid('profile-v2-screen'));
    await Promise.race([
      profile.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {}),
      nav.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {}),
    ]);
    if (await profile.isVisible().catch(() => false)) {
      await page.locator(tid('profile-v2-name')).fill(name);
      const phoneInput = page.locator(tid('profile-v2-phone'));
      await phoneInput.waitFor({ state: 'visible', timeout: 8000 });
      await phoneInput.fill(phone);
      const company = page.locator(tid('profile-v2-company'));
      if (await company.isVisible()) await company.fill('UrTruck E2E');
      await expect(page.locator(tid('profile-v2-cta'))).toBeEnabled();
      await page.locator(tid('profile-v2-cta')).click();
    }
  }
  await dismissFirstVisit(page);
  await nav.waitFor({ state: 'visible', timeout: 20000 });
}

async function emailLogin(page, email, role, opts = {}) {
  await gotoPhoneScreen(page);
  await page.locator(tid('email-v2-input')).click();
  await page.locator(tid('email-v2-input')).fill(email);
  const cta = page.locator(tid('phone-v2-cta'));
  await expect(cta).toBeEnabled();
  await cta.click();
  await passOtpAndOnboard(page, role, { ...opts, phone: opts.phone || phoneForEmail(email) });
}

// Open the real web bundle with an already-issued local backend session.
// This is used for the cross-role marketplace setup: BETA email login itself
// intentionally provisions a driver demo role, whereas the shipper role is
// established through the same PATCH /users/me contract as ProfileV2.
async function openAuthenticated(page, token, role) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(({ sessionToken, sessionRole }) => {
    localStorage.setItem('ur_reg_token', sessionToken);
    localStorage.setItem('ur_verification_level', '2');
    localStorage.setItem('ur_session', JSON.stringify({ user: { id: null, role: sessionRole, phone: null } }));
  }, { sessionToken: token, sessionRole: role });
  await page.reload({ waitUntil: 'networkidle' });
  await dismissFirstVisit(page);
  await expect(page.locator(tid('bottom-nav'))).toBeVisible({ timeout: 20000 });
}

// ── API-хелперы (сид данных для C/D, подтверждение статусов) ──
async function apiEmailToken(request, email, role) {
  // BETA verification provisions an unassigned identity as a demo driver.
  // Start with a guest and select the intended immutable role first, then
  // upgrade that same identity through email verification. This mirrors the
  // real onboarding order and lets one disposable CI database host both roles.
  const profileData = {
    name: role === 'driver' ? 'E2E Driver' : 'E2E Shipper',
    phone: phoneForEmail(email),
    company_name: 'UrTruck E2E',
    role,
  };
  const guestResponse = await request.post(`${API}/register/guest`);
  const guestBody = await guestResponse.json();
  const guestToken = guestBody.token;
  if (!guestToken) throw new Error(`guest setup did not issue a token for ${email}`);
  const selectedRole = await request.patch(`${API}/users/me`, {
    headers: { Authorization: `Bearer ${guestToken}` },
    data: profileData,
  });
  if (selectedRole.status() >= 300) {
    throw new Error(`guest role setup failed: ${selectedRole.status()} ${await selectedRole.text()}`);
  }

  await request.post(`${API}/register/email/send`, {
    data: { email, consent: true, role },
  });
  const r = await request.post(`${API}/register/email/verify`, {
    data: { email, code: BETA_CODE, guest_token: guestToken },
  });
  const body = await r.json();
  const token = body.token;
  if (!token) throw new Error(`email verify did not issue a token for ${email}`);

  // Reapply the same role/profile after identity upgrade. The role write is
  // deliberately idempotent and therefore also exercises immutability.
  const profile = await request.patch(`${API}/users/me`, {
    headers: { Authorization: `Bearer ${token}` },
    data: profileData,
  });
  if (profile.status() >= 300) {
    throw new Error(`profile role setup failed: ${profile.status()} ${await profile.text()}`);
  }
  return token;
}

async function apiCreateCargo(request, token, overrides = {}) {
  const payload = {
    from_city: 'Алматы', to_city: 'Урумчи', from_country: 'KZ', to_country: 'CN', cargo_desc: 'Стройматериалы',
    cargo_type: 'tent', weight_tons: 20, volume_m3: 40,
    price: 420000, currency: 'KZT',
    pickup_date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    ...overrides,
  };
  const r = await request.post(`${API}/market/cargos`, {
    headers: { Authorization: `Bearer ${token}` }, data: payload,
  });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
}

async function apiCreateBid(request, token, cargoId, amount = 400000) {
  const r = await request.post(`${API}/market/bids`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { cargo_id: cargoId, amount, message: 'Готов взять' },
  });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
}

module.exports = {
  BASE, API, BETA_CODE, SHOTS, tid, shot,
  dismissFirstVisit, gotoPhoneScreen, passOtpAndOnboard, emailLogin, openAuthenticated,
  apiEmailToken, apiCreateCargo, apiCreateBid, phoneForEmail,
};
