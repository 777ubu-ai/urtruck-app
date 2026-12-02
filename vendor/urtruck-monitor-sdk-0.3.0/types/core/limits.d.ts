/** SDK version reported in app_open / sdk_status. */
export declare const SDK_VERSION = "0.3.0";
/**
 * Hard limits built into the SDK. Remote Config can only choose values INSIDE these bounds (values outside are
 * clamped); it can never raise them. All numbers are preliminary and are to be tuned after QA2 measurements.
 */
export declare const LIMITS: {
    /** Sending interval bounds (remote config: batch_interval_seconds). */
    readonly minBatchIntervalMs: 5000;
    readonly maxBatchIntervalMs: 300000;
    readonly defaultBatchIntervalMs: 15000;
    /** Events per HTTP batch (server accepts up to 200). */
    readonly maxBatchSize: 100;
    readonly defaultBatchSize: 50;
    /** Compressed request body; a larger batch is split. Server limit: 512 KB compressed / 2 MB raw. */
    readonly maxPayloadBytes: number;
    /** Local queue: oldest events are dropped beyond these limits. */
    readonly maxQueueEvents: 2000;
    readonly maxQueueBytes: 1000000;
    /** Events older than this are discarded instead of sent. */
    readonly maxEventAgeMs: number;
    /** Sending attempts per event before it is dropped. */
    readonly maxAttempts: 8;
    /** Exponential backoff with full jitter between failed sends. */
    readonly backoffBaseMs: 2000;
    readonly backoffMaxMs: number;
    /** Collection rate cap (remote config: max_events_per_minute). */
    readonly maxEventsPerMinute: 600;
    readonly defaultEventsPerMinute: 300;
    /** Heartbeat only while the app is in the foreground. */
    readonly minHeartbeatMs: 15000;
    readonly maxHeartbeatMs: 600000;
    /** Remote config: refreshed periodically and on foreground; TTL bounds. */
    readonly configRefreshMs: number;
    readonly minConfigTtlMs: number;
    readonly maxConfigTtlMs: number;
    /** Network timeouts for the SDK's own requests. */
    readonly requestTimeoutMs: 15000;
    /** A session ends after this long in the background (matches the Monitor default). */
    readonly sessionTimeoutMs: number;
    /** Persisting the queue is debounced. */
    readonly persistDebounceMs: 2000;
};
