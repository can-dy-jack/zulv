import { createContext } from "react";

export { findOccurrences, hasOccurrence, stepIndex } from "@zulv/shared/textFind";

/** 正在生效的查找词;"" = 没在查找。被收起的内容(长消息、长代码块)有命中时据此展开。 */
export const FindQueryContext = createContext("");
