/**
 * Classifies a single-finger touch sequence observed passively at the root (no responder is claimed, nothing is
 * prevented). Multi-touch is ignored. Thresholds are in dp/ms and preliminary.
 */
export declare const GESTURE: {
    readonly tapMaxMs: 500;
    readonly moveSlopDp: 10;
    readonly swipeMinDp: 30;
    readonly swipeMaxMs: 1000;
    readonly doubleTapMs: 300;
    readonly doubleTapDp: 30;
};
export interface TouchPoint {
    x: number;
    y: number;
    t: number;
}
export type Gesture = {
    type: "tap";
    start: TouchPoint;
} | {
    type: "double_tap";
    start: TouchPoint;
} | {
    type: "long_press";
    start: TouchPoint;
    durationMs: number;
} | {
    type: "swipe";
    start: TouchPoint;
    end: TouchPoint;
    direction: "up" | "down" | "left" | "right";
    durationMs: number;
} | {
    type: "scroll";
    start: TouchPoint;
    direction: "up" | "down" | "left" | "right";
};
export declare class GestureTracker {
    private start;
    private multi;
    private lastTap;
    onStart(p: TouchPoint, touches: number): void;
    onMove(touches: number): void;
    onCancel(): void;
    /** @param inScrollContainer the touch started inside a scrollable container: a drag there is a scroll. */
    onEnd(p: TouchPoint, inScrollContainer: boolean): Gesture | null;
}
