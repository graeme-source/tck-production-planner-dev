/**
 * Every chart's hover pop-up (Graeme, 2 Dec 2026): it sat on top of the point
 * under the cursor, so you couldn't see which hour you were on. Now it sits
 * ABOVE the chart, beside the cursor, so the line and the cursor stay in
 * view — and it's dark (charcoal, white words, green figures) so it reads as
 * something apart from the chart. Each chart keeps its own pop-up content;
 * this only places and dresses it.
 *
 *   <Tooltip {...LIFTED_TIP} content={liftTip(<TipBox … />)} cursor={…} />
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

/** Recharts Tooltip props: pinned to the chart's top edge, allowed out of it. */
export const LIFTED_TIP = {
  position: { y: 0 },
  allowEscapeViewBox: { x: false, y: true },
  isAnimationActive: false,
  wrapperStyle: { zIndex: 60, pointerEvents: "none" as const, outline: "none" },
};

type Content = ReactElement | ((props: Record<string, unknown>) => ReactNode);

/** Wrap a chart's pop-up content: lifted above the chart, dark. */
export function liftTip(content: Content) {
  return function LiftedTip(props: Record<string, unknown>) {
    const inner = isValidElement(content) ? cloneElement(content as ReactElement<Record<string, unknown>>, props) : (content as (p: Record<string, unknown>) => ReactNode)(props);
    if (inner == null || inner === false) return null;
    return <div className="chart-tip-lift chart-tip-dark">{inner}</div>;
  };
}
