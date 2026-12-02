import type { MonitorEvent } from "./contract";
import type { EventQueue } from "./queue";
/** The fetch the SDK uses for its own requests — captured BEFORE network instrumentation, so it is never observed. */
export type FetchLike = (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body?: Uint8Array | string;
    signal?: unknown;
}) => Promise<{
    status: number;
    headers: {
        get(name: string): string | null;
    };
    text(): Promise<string>;
}>;
export type SendOutcome = {
    kind: "delivered";
    accepted: number;
    duplicates: number;
    rejected: number;
} | {
    kind: "retry";
    delayMs: number;
    reason: string;
} | {
    kind: "dropped";
    count: number;
    reason: string;
} | {
    kind: "blocked";
    reason: string;
} | {
    kind: "empty";
};
/**
 * Sends one batch from the queue. Never throws. Outcomes:
 * - 200: every event of the batch is removed (accepted, duplicates and permanently rejected alike);
 * - 400 / 422: the batch cannot become valid by retrying → dropped and counted;
 * - 413: the batch is split in half next time;
 * - 401 / 403: the key is wrong or revoked → sending pauses (events stay queued) until the next config refresh;
 * - 429 / 503 / 5xx / network: retry later with exponential backoff + full jitter, honouring Retry-After;
 *   only 5xx answers count an attempt per event (dropped after the attempt limit); offline and 429 never do —
 *   such events are bounded by the queue size and the maximum event age instead.
 */
export declare class Sender {
    private readonly fetchFn;
    private readonly url;
    private readonly key;
    private readonly queue;
    private readonly now;
    private readonly random;
    private failures;
    private batchLimit;
    private blockedUntil;
    constructor(fetchFn: FetchLike, url: string, key: string, queue: EventQueue, now: () => number, random?: () => number, batchSize?: number);
    setBatchSize(n: number): void;
    get consecutiveFailures(): number;
    isBlocked(): boolean;
    unblock(): void;
    backoffDelay(retryAfterMs?: number): number;
    sendOnce(): Promise<SendOutcome>;
}
export declare function encode(events: MonitorEvent[], sentAt: number): Uint8Array;
export declare function parseRetryAfter(value: string | null, now: number): number | undefined;
export declare function withTimeout<T>(p: Promise<T>, ms: number): Promise<T>;
