import type { RemoteConfig, ScreenPolicy } from "./config";
export declare function screenPolicy(screenId: string | null, config: RemoteConfig, builtin?: (id: string) => boolean): ScreenPolicy;
/** Token-based: "reg_otp", "vehicle_docs", "chats_list" are sensitive; "shipping", "design_preview" are not. */
export declare function isSensitiveScreen(screenId: string): boolean;
/** React Navigation route name → screen_id: "CargoDetail" → "cargo_detail", "OtpV2" → "otp_v2". */
export declare function toScreenId(routeName: string | null | undefined): string | null;
/**
 * testID / nativeID → element_id. Segments that look like data (long digit runs, hex/uuid chunks) become "id",
 * so "cargo-card-48213" and "cargo-card-91" … map to one element and ids of records never leave the device.
 */
export declare function toElementId(raw: string | null | undefined): string | null;
/**
 * URL → safe endpoint_id. Only the host label and path segments that look like route words are kept; ids, numbers,
 * emails, tokens become ":id"; the query string and fragment are never read. Example:
 * https://api.example.kz/v1/cargo/48213/bids?token=… → "api.v1.cargo.:id.bids".
 */
export declare function toEndpointId(url: string, hostLabels?: Record<string, string>): string;
/**
 * Error → stable error_code without the message (messages may contain user data):
 * "<name>.<hash of the top stack frames>", e.g. "typeerror.3fa2c1b0".
 */
export declare function toErrorCode(error: unknown): string;
/** Pseudonymous user id derived from the app's own user id; the original never leaves the device. */
export declare function pseudonymousUserId(hash: (s: string) => string, salt: string, appUserId: string): string;
/** Before sign-in the user is identified by the installation only. */
export declare function guestUserId(hash: (s: string) => string, installationId: string): string;
