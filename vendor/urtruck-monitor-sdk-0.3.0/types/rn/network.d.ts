import type { Monitor } from "../core/monitor";
type AnyFetch = (input: unknown, init?: {
    method?: string;
}) => Promise<{
    status: number;
}>;
/**
 * Observes the app's fetch calls (the app's API modules and Supabase all go through global fetch). Only the
 * method, status, duration and a derived endpoint id are recorded — never the URL, headers or bodies.
 * The app receives the very same promise as before; the observer runs on a separate branch and cannot change,
 * delay or fail the request. Returns the ORIGINAL fetch for the SDK's own traffic.
 */
export declare function instrumentFetch(monitor: Monitor): AnyFetch;
/**
 * Detaches the observer. The original fetch is put back when nobody wrapped it after us; if another library
 * (e.g. Sentry) wrapped our function meanwhile, ours stays in that chain as a pure pass-through.
 * @returns true when the original global fetch was restored.
 */
export declare function uninstallFetch(): boolean;
export {};
