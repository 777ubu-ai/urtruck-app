import type { Gesture } from "../core/gestures";
import { Monitor, type GestureTarget } from "../core/monitor";
import type { KeyValueStorage } from "../core/queue";
export interface UrMonitorOptions {
    /** Monitor base URL. */
    endpoint: string;
    /** Public ingest key (production or synthetic dataset). */
    ingestKey: string;
    /** App version as shown in the store, e.g. "1.0.12". */
    appVersion: string;
    /** Salt for the pseudonymous user id. Constant per app; not a secret, but not shared with other apps. */
    userIdSalt: string;
    /** Readable labels for API hosts (endpoint ids), e.g. {"api.urtruck.kz": "api"}. */
    hostLabels?: Record<string, string>;
    /** Defaults to AsyncStorage (the app already uses it). */
    storage?: KeyValueStorage;
    /** Observe the app's fetch calls (default true). */
    observeNetwork?: boolean;
    /** Chain into the global JS error handler (default true). */
    observeErrors?: boolean;
    debug?: (message: string) => void;
    /**
     * TESTING ONLY: lets the browser test harness (react-native-web) report as android/ios.
     * Ignored unless Platform.OS === "web".
     */
    platformOverride?: "android" | "ios";
}
type NavRefLike = {
    current?: NavContainer | null;
} & Partial<NavContainer>;
interface NavContainer {
    addListener(event: string, cb: (e: {
        data?: {
            action?: {
                type?: string;
            };
        };
    }) => void): () => void;
    getCurrentRoute(): {
        name?: string;
    } | undefined;
    isReady?(): boolean;
}
/**
 * The public facade. Integration in the app (docs/SENSOR_SDK.md): UrMonitor.init(…) once in index.js,
 * <MonitorRoot> around the root, UrMonitor.attachNavigation(navRef), UrMonitor.identify(userId) on sign-in/out.
 * Every call is a no-op before init, on unsupported platforms and after an internal failure.
 */
export declare const UrMonitor: {
    init(options: UrMonitorOptions): void;
    /** Accepts a NavigationContainerRef (createNavigationContainerRef) or a React ref to <NavigationContainer>. */
    attachNavigation(ref: NavRefLike): void;
    /** App user id on sign-in, null on sign-out. Only a salted hash is used. */
    identify(appUserId: string | number | null | undefined): void;
    /** For an error boundary: reports a render error (message is never sent). */
    captureError(error: unknown, options?: {
        fatal?: boolean;
    }): void;
    /** Sends queued events now (e.g. before an expected app exit). */
    flush(): void;
    /** @internal an error inside one of the SDK hooks: counted by the circuit breaker, never rethrown */
    _fault(err: unknown): void;
    /** @internal used by <MonitorRoot> */
    _gesture(g: Gesture, target: GestureTarget, pageX: number, pageY: number, endX?: number, endY?: number): void;
    /** @internal tests */
    _instance(): Monitor | null;
    /** @internal tests / hot reload */
    _reset(): Promise<void>;
    /** @internal true while the SDK is hooked into the app */
    _active(): boolean;
};
export {};
