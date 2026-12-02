export { Monitor, type MonitorOptions, type GestureTarget, type Viewport } from "./core/monitor";
export { parseConfig, collectionState, SAFE_CONFIG, SENSORS, type RemoteConfig } from "./core/config";
export { EventQueue, type KeyValueStorage } from "./core/queue";
export { Sender, encode } from "./core/sender";
export { GestureTracker, GESTURE } from "./core/gestures";
export { validateEvent, type MonitorEvent } from "./core/contract";
export * from "./core/privacy";
export { LIMITS, SDK_VERSION } from "./core/limits";
