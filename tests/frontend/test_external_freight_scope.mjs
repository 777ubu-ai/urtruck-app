import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const baseline = JSON.parse(readFileSync('tests/fixtures/external-freight-protected-baseline.json', 'utf8'));
const listingDates = JSON.parse(readFileSync('tests/fixtures/listing-dates-approved-scope.json', 'utf8'));
const feedCacheRetry = JSON.parse(readFileSync('tests/fixtures/feed-cache-retry-approved-scope.json', 'utf8'));
const profileSwitch = JSON.parse(readFileSync('tests/fixtures/profile-switch-approved-scope.json', 'utf8'));

// Исключения — явная кнопка, маршрут, отдельный API и одобренный первый показ Main.
function withoutFeedHooks(path, source) {
  if (path === 'src/navigation/AppNavigator.js') return source
    .replace("import withExternalFeedFirstVisit from '../components/externalFreight/withExternalFeedFirstVisit';\n", '')
    .replace("const FirstVisitMainTabs = withExternalFeedFirstVisit(MainTabs);\n\n", '')
    .replace('component={FirstVisitMainTabs}', 'component={MainTabs}')
    .replace("import ExternalFreightFeedScreen from '../screens/ExternalFreightFeedScreen';\n", '')
    .replace("import { EXTERNAL_FREIGHT_ENABLED } from '../utils/externalFreightFeed';\n", '')
    .replace(/^.*<Stack.Screen name="ExternalFreightFeed".*\n/m, '');
  if (['src/screens/CargoFeedScreen.js', 'src/screens/FeedScreen.js'].includes(path)) return source
    // Отдельная регрессия проверяет обновление при выборе нижней вкладки.
    .replace("  // При возврате на вкладку запрашиваем свежие объявления, не меняя возврат из карточки.\n  useEffect(() => navigation.addListener('tabPress', () => { load(); }), [navigation, load]);\n", '')
    .replace("import ExternalFreightEntry from '../components/externalFreight/ExternalFreightEntry';\n", '')
    .replace(/^      <ExternalFreightEntry[^\n]*\n/m, '')
    .replace(/^      <\/ExternalFreightEntry>\n/m, '')
    .replace(/^        <RootHeader/m, '      <RootHeader');
  if (path === 'backend/main.py') return source
    .replace('from api.external_freight import router as external_freight_router\n', '')
    .replace('app.include_router(external_freight_router, prefix="/api/v1/external-freight")\n', '')
    .replace('    from database.external_freight_dal import init_schema as init_external_freight_schema\n', '')
    .replace(/    if os\.getenv\("EXTERNAL_FREIGHT_FEED_ENABLED", "false"\)\.strip\(\)\.lower\(\) in \{"1", "true", "yes"\}:\n        # Владелец может закрепить снимок TEST без переписывания его строк при рестарте\.\n        preserve_snapshot = \(_ENV_NAME == "test" and os\.getenv\("ENV"\) == "test"\n                             and os\.getenv\("URTRUCK_PRESERVE_TEST_FEED_SNAPSHOT", ""\)\.lower\(\) == "true"\)\n        init_external_freight_schema\(reconcile_publication=not preserve_snapshot\)\n/, '')
    .replace('    if os.getenv("EXTERNAL_FREIGHT_FEED_ENABLED", "false").strip().lower() in {"1", "true", "yes"}:\n        init_external_freight_schema()\n', '');
  return source;
}
const gpsPause = JSON.parse(readFileSync('tests/fixtures/gps-paused-approved-scope.json', 'utf8'));
const listing30d = JSON.parse(readFileSync('tests/fixtures/listing30d-approved-scope.json', 'utf8'));
const ownedHistory = JSON.parse(readFileSync('tests/fixtures/owned-history-approved-scope.json', 'utf8'));
const sessionRecovery = JSON.parse(readFileSync('tests/fixtures/session-recovery-approved-scope.json', 'utf8'));
const feedFreshness = JSON.parse(readFileSync('tests/fixtures/feed-freshness-approved-scope.json', 'utf8'));
const publicationExpiry = JSON.parse(readFileSync('tests/fixtures/owned-publication-expiry-approved-scope.json', 'utf8'));
const expenseDiagnostics = JSON.parse(readFileSync('tests/fixtures/expense-diagnostics-approved-scope.json', 'utf8'));
const routeClarification = JSON.parse(readFileSync('tests/fixtures/route-country-clarification-approved-scope.json', 'utf8'));
const documentSecurity = JSON.parse(readFileSync('tests/fixtures/document-security-scope.json', 'utf8'));
const privateFileCapability = JSON.parse(readFileSync('tests/fixtures/private-file-capability-approved-scope.json', 'utf8'));
const feedCount = JSON.parse(readFileSync('tests/fixtures/feed-count-approved-scope.json', 'utf8'));
const fiveTabs = JSON.parse(readFileSync('tests/fixtures/navigation-five-tabs-approved-scope.json', 'utf8'));
const expenseWorkspace = JSON.parse(readFileSync('tests/fixtures/expense-workspace-approved-scope.json', 'utf8'));
const testflightIsolation = JSON.parse(readFileSync('tests/fixtures/testflight-isolation-approved-scope.json', 'utf8'));
const tripsExpenses = JSON.parse(readFileSync('tests/fixtures/trips-expenses-approved-scope.json', 'utf8'));
const activeCountScope = JSON.parse(readFileSync('tests/fixtures/active-count-approved-scope.json', 'utf8'));
for (const [path, expected] of Object.entries({ ...baseline.sha256, ...feedCacheRetry.sha256, ...profileSwitch.sha256, ...tripsExpenses.sha256, ...expenseWorkspace.sha256, ...activeCountScope.sha256 })) {
  test('сохранена согласованная реализация: ' + path, () => {
    const raw = readFileSync(path, 'utf8');
    const source = fiveTabs.sha256[path] ? raw : withoutFeedHooks(path, raw);
    assert.equal(createHash('sha256').update(source).digest('hex'), activeCountScope.sha256[path] || testflightIsolation.sha256[path] || expenseWorkspace.sha256[path] || tripsExpenses.sha256[path] || profileSwitch.sha256[path] || fiveTabs.sha256[path] || listingDates.sha256[path] || feedCacheRetry.sha256[path] || feedCount.sha256[path] || privateFileCapability.sha256[path] || documentSecurity.sha256[path] || expenseDiagnostics.sha256[path] || publicationExpiry.sha256[path] || routeClarification.sha256[path] || feedFreshness.sha256[path] || sessionRecovery.sha256[path] || ownedHistory.sha256[path] || listing30d.sha256[path] || gpsPause.sha256[path] || expected, activeCountScope.sha256[path] ? activeCountScope.reason : testflightIsolation.sha256[path] ? testflightIsolation.reason : expenseWorkspace.sha256[path] ? expenseWorkspace.reason : tripsExpenses.sha256[path] ? tripsExpenses.reason : profileSwitch.sha256[path] ? profileSwitch.reason : fiveTabs.sha256[path] ? fiveTabs.reason : listingDates.sha256[path] ? listingDates.reason : feedCacheRetry.sha256[path] ? feedCacheRetry.reason : feedCount.sha256[path] ? feedCount.reason : privateFileCapability.sha256[path] ? privateFileCapability.reason : documentSecurity.sha256[path] ? documentSecurity.reason : expenseDiagnostics.sha256[path] ? expenseDiagnostics.reason : publicationExpiry.sha256[path] ? publicationExpiry.reason : routeClarification.sha256[path] ? routeClarification.reason : feedFreshness.sha256[path] ? feedFreshness.reason : sessionRecovery.sha256[path] ? sessionRecovery.reason : ownedHistory.sha256[path] ? ownedHistory.reason : listing30d.sha256[path] ? listing30d.reason : gpsPause.sha256[path] ? gpsPause.reason : baseline.base_sha);
  });
}
