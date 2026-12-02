import '@expo/metro-runtime';
import { registerRootComponent } from 'expo';
import App from './App';
import { startMonitor } from './src/utils/monitor';

// UrTruck Monitor: off unless the build sets EXPO_PUBLIC_MONITOR_URL/KEY (production: https only, see src/utils/monitor.js).
// Runs after App's module (and Sentry.init) so the SDK chains into Sentry's global error handler.
startMonitor();

registerRootComponent(App);
