/** One event in the Monitor contract v1 (docs/EVENT_SCHEMA.md). */
export interface MonitorEvent {
    schema_version: 1;
    event_id: string;
    user_id: string;
    installation_id: string;
    session_id: string;
    event_type: string;
    timestamp: number;
    sequence: number;
    app_version: string;
    platform: "android" | "ios";
    screen_id?: string;
    element_id?: string;
    layout_version?: string;
    viewport?: {
        width: number;
        height: number;
        orientation: "portrait" | "landscape";
        insets?: Insets;
    };
    coordinates?: {
        x: number;
        y: number;
    };
    metadata?: Record<string, string | number | boolean>;
}
export interface Insets {
    top: number;
    bottom: number;
    left: number;
    right: number;
}
export declare const IDENTIFIER: RegExp;
export declare const VERSION: RegExp;
export declare const EVENT_TYPES: string[];
/**
 * Client-side copy of the server validator. Returns null when the event is valid, else the reason.
 * The SDK drops (never sends) an invalid event: this is the last privacy gate — any field or metadata key that is
 * not in the contract cannot leave the device, whatever the integration code did.
 */
export declare function validateEvent(e: MonitorEvent): string | null;
