export declare const SENSORS: readonly ["touch", "element", "screen", "navigation", "scroll", "session", "lifecycle", "network", "error", "performance", "device", "heartbeat"];
export type Sensor = (typeof SENSORS)[number];
export type ScreenPolicy = "full" | "restricted" | "excluded";
/** A validated remote configuration (declarative data only). */
export interface RemoteConfig {
    configVersion: number;
    enabled: boolean;
    /** Set by the server when the active version is an Emergency Stop. */
    emergencyStop: boolean;
    /** Full kill switch: the SDK detaches from the app and deletes its data (see killswitch.ts). */
    killSwitch: boolean;
    samplingRate: number;
    batchIntervalMs: number;
    batchSize: number;
    heartbeatIntervalMs: number;
    maxEventsPerMinute: number;
    sensors: Record<Sensor, boolean>;
    screenPolicies: Record<string, ScreenPolicy>;
    excludedScreens: string[];
    targeting: {
        platforms: string[];
        minAppVersion: string | null;
        maxAppVersion: string | null;
    } | null;
    issuedAt: number;
    expiresAt: number;
}
/** Built-in safe mode: nothing is collected. Used before the first valid config, on invalid or expired config. */
export declare const SAFE_CONFIG: RemoteConfig;
export type ParseResult = {
    ok: true;
    config: RemoteConfig;
} | {
    ok: false;
    reason: "invalid" | "unsupported" | "expired";
    version: number;
};
/**
 * Validates a server document. Any unknown key, wrong type or missing field → "invalid" (the SDK then stays in /
 * falls back to safe mode). Numeric values are clamped to the SDK hard limits, so a config can never make the SDK
 * collect or send more than built in.
 */
export declare function parseConfig(raw: unknown, now: number): ParseResult;
/** Numeric comparison of dotted versions ("1.0.12" > "1.0.9"); non-numeric parts compare as text. */
export declare function compareVersions(a: string, b: string): number;
export type CollectionState = "collecting" | "disabled" | "emergency_stop" | "not_sampled" | "not_targeted" | "safe_mode" | "killed";
/** Whether THIS installation collects under the config. Sampling is a stable hash of installation_id. */
export declare function collectionState(c: RemoteConfig, ctx: {
    platform: string;
    appVersion: string;
    installationId: string;
}): CollectionState;
export declare function inSample(installationId: string, rate: number): boolean;
