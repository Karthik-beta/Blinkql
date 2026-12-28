import { type RefObject, useEffect, useRef } from "react";
import type { ChartData } from "./chart-data";

/** Draws `data`, filling the height left in a flex column. */
export function ChartCanvas({
  data,
  ref,
}: {
  data: ChartData;
  ref?: RefObject<HTMLDivElement | null>;
}) {
  const own = useRef<HTMLDivElement>(null);
  const container = ref ?? own;
  useEffect(() => {
    let cleanUp: (() => void) | undefined;
    let removed = false;
    void import("./draw-chart").then(({ drawChart }) => {
      if (!removed && container.current) cleanUp = drawChart(container.current, data);
    });
    return () => {
      removed = true;
      cleanUp?.();
    };
  }, [data, container]);
  return <div ref={container} className="min-h-0 flex-[1_0_14rem]" />;
}
