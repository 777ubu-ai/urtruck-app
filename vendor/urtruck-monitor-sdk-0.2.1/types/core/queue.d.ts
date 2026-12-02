import type { MonitorEvent } from "./contract";
/** Minimal async key–value storage (AsyncStorage in the app, a Map or a file in tests). */
export interface KeyValueStorage {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
}
export interface QueueLimits {
    maxEvents: number;
    maxBytes: number;
    maxAgeMs: number;
    maxAttempts: number;
}
export declare const QUEUE_KEY = "urmonitor.queue.v1";
/**
 * Bounded offline queue. Events are unique by event_id (duplicates are ignored), persisted with a debounce,
 * dropped when too old or after too many failed attempts, and the OLDEST are dropped when the queue is full.
 * Every drop is counted so the SDK can report it (sdk_status.dropped_events); nothing is ever silently kept forever.
 */
export declare class EventQueue {
    private readonly storage;
    private readonly now;
    private readonly limits;
    private entries;
    private ids;
    private bytes;
    private inFlight;
    private dirty;
    private timer;
    dropped: number;
    constructor(storage: KeyValueStorage, now: () => number, limits?: QueueLimits);
    get size(): number;
    get byteSize(): number;
    load(): Promise<void>;
    /** Adds an event; returns false when it was a duplicate. */
    add(e: MonitorEvent): boolean;
    private push;
    private removeAt;
    /** Drops expired events, then the oldest while over the size limits. */
    private enforce;
    purge(): void;
    /** Oldest events not already being sent. */
    take(max: number): MonitorEvent[];
    /** Confirmed by the server (accepted, duplicate or permanently rejected): removed for good. */
    ack(ids: string[]): void;
    /** Not delivered: back to the queue with one more attempt; dropped after the attempt limit. */
    release(ids: string[], countAttempt: boolean): void;
    /** Removes everything (Emergency Stop of an installation that must not keep data). */
    clear(): Promise<void>;
    private schedulePersist;
    persist(): Promise<void>;
}
