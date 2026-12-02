import type { KeyValueStorage } from "./queue";
/**
 * Automatic circuit breaker for the SDK's OWN failures (docs/SENSOR_SDK.md, "Предохранитель").
 *
 * Every internal error is already caught and never reaches the app. The breaker adds a second line of defence:
 * when errors repeat — {@link BREAKER.threshold} within {@link BREAKER.windowMs} — the SDK assumes something is
 * wrong with it on this device and switches itself off. It detaches from the app the same way as the remote kill
 * switch, but it keeps its data, and it comes back by itself after a cooldown (1 h, doubling with every repeated
 * trip, up to 7 days). While the breaker is open, later launches do not hook into the app at all.
 * Nothing here needs the Monitor server: it works offline and when the server is broken.
 */
export declare const KEY_BREAKER = "urmonitor.breaker.v1";
export declare const BREAKER: {
    readonly threshold: 5;
    readonly windowMs: 60000;
    readonly baseCooldownMs: number;
    readonly maxCooldownMs: number;
    /** A trip longer than this after the previous one starts the doubling from scratch. */
    readonly forgetAfterMs: number;
};
export interface BreakerMarker {
    /** Consecutive trips (each doubles the cooldown). */
    trips: number;
    /** When the last trip happened. */
    at: number;
    /** Until when the SDK stays off. */
    openUntil: number;
}
/** Sliding-window error counter. Pure and synchronous. */
export declare class ErrorWindow {
    private times;
    /** Records one error; true when the threshold is reached inside the window. */
    record(now: number): boolean;
}
export declare function cooldownMs(trips: number): number;
/** The marker for a new trip, continuing the doubling only if the previous trip was recent. */
export declare function nextMarker(previous: BreakerMarker | null, now: number): BreakerMarker;
/**
 * Reads the marker. A damaged marker counts as one fresh trip from "now": the SDK stays off for the base cooldown
 * rather than risk hooking a broken SDK into the app (fail closed for the SDK, which is fail-open for the app).
 */
export declare function readBreaker(storage: KeyValueStorage, now: number): Promise<BreakerMarker | null>;
export declare function writeBreaker(storage: KeyValueStorage, marker: BreakerMarker): Promise<void>;
