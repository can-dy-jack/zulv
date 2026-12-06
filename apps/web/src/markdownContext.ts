import { createContext } from "react";

/** 当前这一块的 Markdown 源码,以及它是不是流式输出中的最后一块(代码块据此判断围栏是否写完)。 */
export const MarkdownBlockContext = createContext<{
  readonly text: string;
  readonly live: boolean;
}>({ text: "", live: false });
