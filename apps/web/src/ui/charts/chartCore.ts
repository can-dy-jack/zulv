import { BarChart, PieChart, type BarSeriesOption, type PieSeriesOption } from "echarts/charts";
import {
  DataZoomSliderComponent,
  GridComponent,
  TooltipComponent,
  type DataZoomComponentOption,
  type GridComponentOption,
  type TooltipComponentOption,
} from "echarts/components";
import { init, use, type ComposeOption } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

use([BarChart, PieChart, GridComponent, TooltipComponent, DataZoomSliderComponent, SVGRenderer]);

export type ChartOption = ComposeOption<
  | BarSeriesOption
  | PieSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | DataZoomComponentOption
>;

export const createChart = (element: HTMLElement) => init(element, undefined, { renderer: "svg" });
