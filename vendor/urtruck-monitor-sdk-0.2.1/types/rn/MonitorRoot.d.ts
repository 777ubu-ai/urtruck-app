import { type ReactNode } from "react";
import { type StyleProp, type ViewStyle } from "react-native";
/**
 * Passive touch observer around the app root. It only LISTENS to the capture phase of touch events: it never becomes
 * a responder, never calls preventDefault/stopPropagation and never changes props of children, so gestures, buttons,
 * scrolling and keyboard behave exactly as before. If anything inside the observer fails, the touch is ignored.
 */
export declare function MonitorRoot({ children, style }: {
    children: ReactNode;
    style?: StyleProp<ViewStyle>;
}): import("react/jsx-runtime").JSX.Element;
