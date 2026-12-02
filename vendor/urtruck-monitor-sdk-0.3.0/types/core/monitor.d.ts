import { type CollectionState, type RemoteConfig } from "./config";
import { type Insets } from "./contract";
import type { Gesture } from "./gestures";
import { type KeyValueStorage } from "./queue";
import { type FetchLike } from "./sender";
export interface MonitorOptions {
    /** Monitor base URL, e.g. https://monitor.example.kz (no trailing slash needed). */
    endpoint: string;
    /** Public ingest key of the dataset (identifies production vs synthetic; cannot do anything else). */
    ingestKey: string;
    appVersion: string;
    platform: "android" | "ios";
    osVersion?: string;
    storage: KeyValueStorage;
    /** The real fetch, captured before network instrumentation. */
    fetch: FetchLike;
    /** Salt for pseudonymizing the app's user id. */
    userIdSalt: string;
    /** Optional readable labels for API hosts, e.g. {"api.urtruck.kz": "api"}. */
    hostLabels?: Record<string, string>;
    now?: () => number;
    random?: () => number;
    debug?: (message: string) => void;
    /** Called once after the kill switch detached the SDK (the RN layer then removes its hooks). */
    onKill?: () => void;
    /** Called once after the circuit breaker switched the SDK off (the RN layer then removes its hooks). */
    onBreak?: () => void;
}
export interface Viewport {
    width: number;
    height: number;
    orientation: "portrait" | "landscape";
    insets: Insets;
}
export interface GestureTarget {
    elementId: string | null;
    targetType: "button" | "link" | "list_item" | "tab" | "icon" | "card" | "toggle" | "unknown";
    /** Text inputs and anything marked private: the touch is ignored completely. */
    sensitive: boolean;
    scrollContainerId: string | null;
}
export type NavigationMethod = "push" | "pop" | "replace" | "tab" | "back" | "deeplink" | "modal" | "unknown";
/**
 * The SDK core: platform-independent, single instance per app. Every public method is safe to call at any time
 * and never throws into the app (errors are counted and reported as sdk_status "error").
 */
export declare class Monitor {
    private readonly o;
    private readonly now;
    private readonly random;
    private readonly queue;
    private readonly sender;
    private readonly configUrl;
    private readonly ingestUrl;
    private installationId;
    private userId;
    private appUserId;
    private sessionId;
    private sequence;
    private sessionStartedAt;
    /** session_start / app_open of the current session not yet recorded (collection was off when it began). */
    private pendingAnnounce;
    private backgroundAt;
    private foregroundAt;
    private foreground;
    private config;
    private state;
    private ackedVersion;
    private configFailures;
    private nextConfigAttemptAt;
    private killed;
    private broken;
    private readonly errors;
    private lastRejected;
    private screen;
    private startedAt;
    private startupReported;
    private rateWindowStart;
    private rateCount;
    private droppedSinceStatus;
    private lastQueueDropped;
    private lastErrorStatusAt;
    private lastQueueFullAt;
    private sendTimer;
    private heartbeatTimer;
    private configTimer;
    private lagTimer;
    private lagMax;
    private lagWindowStart;
    private started;
    private sending;
    constructor(o: MonitorOptions);
    start(): Promise<void>;
    /** Stops timers (tests, hot reload). Queued events stay persisted. */
    shutdown(): Promise<void>;
    get collection(): CollectionState;
    get queueSize(): number;
    get currentConfig(): RemoteConfig;
    get installation(): string;
    /** Sets (or clears on sign-out) the app's user id; only its salted hash is used. */
    identify(appUserId: string | number | null | undefined): void;
    refreshConfig(): Promise<void>;
    private configFailed;
    /**
     * Kill switch: confirm once, then detach completely — timers stopped, queue and every stored key deleted, only the
     * kill marker kept. Behaviour collected before the switch is never sent.
     */
    private kill;
    /**
     * Circuit breaker: repeated internal errors switch the SDK off on this device. One status is sent (best effort),
     * timers stop, the open marker is stored, the RN layer detaches every hook. Queued events stay for later.
     */
    private tripBreaker;
    get isBroken(): boolean;
    /** For the RN layer: an error inside one of its hooks (touch observer, navigation listener, ...). */
    fault(err: unknown): void;
    get isKilled(): boolean;
    private checkExpiry;
    private applyConfig;
    /** config_received once per version per installation (also when disabled: it confirms an Emergency Stop). */
    private acknowledge;
    private newSession;
    /** Records session_start (and app_open on cold start) as soon as collection is on for this session. */
    private announceSession;
    /** The first screen usually opens before the config arrives: record it once collection is on. */
    private announceScreen;
    appState(state: "active" | "background" | "inactive" | string): void;
    /** Called with the focused route name after every navigation state change. */
    screenChanged(routeName: string | null | undefined, method?: NavigationMethod): void;
    /** Time from the navigation change until the screen became interactive (measured by the adapter). */
    screenLoaded(screenRouteName: string | null | undefined, durationMs: number, phase: "first_render" | "interactive" | "data_loaded"): void;
    /** @param x,y normalized to the safe content area (0..1); end for swipes. */
    gesture(g: Gesture, target: GestureTarget, viewport: Viewport, at: {
        x: number;
        y: number;
    }, end?: {
        x: number;
        y: number;
    }): void;
    /** Observed request of the app (never its body or URL — only a derived endpoint id). */
    network(r: {
        url: string;
        method: string;
        status: number | null;
        durationMs: number;
        failure?: "timeout" | "offline" | "cancelled" | "unknown";
    }): void;
    /** JS error seen by the global handler (or reported by an error boundary). The message is never sent. */
    error(e: unknown, fatal: boolean, category?: "js" | "render"): void;
    performance(metric: "fps" | "memory_mb" | "js_thread_lag_ms", value: number): void;
    private restartForegroundTimers;
    private scheduleSend;
    /** Sends what is queued (several batches while the server accepts). Returns the delay before the next run. */
    flush(): Promise<number>;
    private flushOnce;
    private status;
    private osMeta;
    /**
     * The single gate every event passes: collection state, sensor switch, screen policy, rate cap, contract check.
     * @param forScreen screen the event belongs to (defaults to the current one) for the policy check.
     */
    private emit;
    private sync;
    private safe;
    private internalError;
    private debug;
}
