import type { GestureTarget } from "../core/monitor";
/**
 * Finds what was touched by walking up from the touched host node: the nearest testID / nativeID gives element_id;
 * a text input anywhere on the path (or an explicit private marker) makes the touch sensitive → ignored entirely;
 * a scrollable ancestor turns drags into scroll events. If React internals are not available, the result is
 * "no element" — the SDK then falls back to screen_id + coordinates, as the spec allows.
 */
export declare function resolveTarget(event: unknown): GestureTarget;
