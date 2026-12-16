import { useCallback, useState } from "react";
import { insertIntoComposer } from "../composer/composerInsert.ts";
import { formatReview, type ReviewComment } from "./diffModel.ts";

export interface ReviewApi {
  readonly comments: ReadonlyArray<ReviewComment>;
  readonly add: (comment: Omit<ReviewComment, "id">) => void;
  readonly remove: (id: string) => void;
  readonly clear: () => void;
  /** 把评论整理成文字放进输入框(用户看过、改过再发);放完清空。 */
  readonly send: (source: string) => void;
}

/** 在 diff 上随手写的评审评论(只在这个面板里,不存);发给 agent 的方式是塞进输入框。 */
export function useReview(): ReviewApi {
  const [comments, setComments] = useState<ReadonlyArray<ReviewComment>>([]);
  const add = useCallback(
    (comment: Omit<ReviewComment, "id">) =>
      setComments((current) => [...current, { ...comment, id: crypto.randomUUID() }]),
    [],
  );
  const remove = useCallback(
    (id: string) => setComments((current) => current.filter((comment) => comment.id !== id)),
    [],
  );
  const clear = useCallback(() => setComments([]), []);
  const send = useCallback(
    (source: string) => {
      if (comments.length === 0) return;
      insertIntoComposer(formatReview(comments, source));
      setComments([]);
    },
    [comments],
  );
  return { comments, add, remove, clear, send };
}
