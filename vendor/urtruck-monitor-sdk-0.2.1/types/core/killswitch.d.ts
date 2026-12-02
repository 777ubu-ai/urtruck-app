import type { KeyValueStorage } from "./queue";
import { type FetchLike } from "./sender";
/**
 * Full remote kill switch (docs/SENSOR_SDK.md, "Откат"). Stronger than Emergency Stop: the SDK detaches from the app
 * (original fetch and error handler restored, timers stopped), deletes everything it stored, and on later launches
 * does not hook into the app at all. Only a marker stays, and at most once a day a single request checks whether
 * the switch was lifted.
 */
export declare const KEY_KILLED = "urmonitor.killed.v1";
export declare const KILL_RECHECK_MS: number;
/** When the Monitor cannot be reached for the re-check, try again later instead of every launch. */
export declare const KILL_RECHECK_OFFLINE_MS: number;
/** Everything the SDK may have stored; removed on kill. */
export declare const SDK_KEYS: string[];
export interface KilledMarker {
    version: number;
    at: number;
    nextCheckAt: number;
}
export declare function readKilled(storage: KeyValueStorage): Promise<KilledMarker | null>;
export declare function writeKilled(storage: KeyValueStorage, marker: KilledMarker): Promise<void>;
/** Removes every key the SDK ever wrote (the kill marker is written separately). */
export declare function wipeSdkData(storage: KeyValueStorage): Promise<void>;
export type ProbeResult = "killed" | "lifted" | "unknown";
/** One config request: is the kill switch still on? Network problems → "unknown" (stay killed). */
export declare function probeKillSwitch(fetchFn: FetchLike, configUrl: string, key: string): Promise<ProbeResult>;
/** Backoff for config refreshes while the Monitor is unreachable: after 3 failures 15 min, doubling up to 6 h. */
export declare function configRetryDelay(consecutiveFailures: number): number;
