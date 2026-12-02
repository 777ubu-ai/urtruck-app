import { type ReactNode } from "react";
import { type StyleProp, type ViewStyle } from "react-native";
import { UrMonitor } from "./UrMonitor";
/**
 * Passive touch observer around the app root. It only LISTENS to the capture phase of touch events: it never becomes
 * a responder, never calls preventDefault/stopPropagation and never changes props of children, so gestures, buttons,
 * scrolling and keyboard behave exactly as before. If anything inside the observer fails, the touch is ignored.
 */
export interface MonitorRootProps {
    children: ReactNode;
    style?: StyleProp<ViewStyle>;
    /**
     * Optional: the app's NavigationContainer ref. Same as calling UrMonitor.attachNavigation(ref); passing it here
     * keeps the whole integration in one place in the app.
     */
    navigationRef?: Parameters<typeof UrMonitor.attachNavigation>[0];
    /** Optional: the signed-in user's id (null when signed out). Same as UrMonitor.identify(); only a salted hash is used. */
    userId?: string | number | null;
}
export declare function MonitorRoot({ children, style, navigationRef, userId }: MonitorRootProps): import("react/jsx-runtime").JSX.Element;
