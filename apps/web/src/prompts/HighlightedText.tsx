import { highlightSegments } from "./promptLibrary.ts";

interface HighlightedTextProps {
  readonly text: string;
  readonly query: string;
  readonly markClassName: string | undefined;
}

/** 将命中搜索词的片段包在 `<mark>` 里，未搜索时原样输出纯文本。 */
export function HighlightedText({ text, query, markClassName }: HighlightedTextProps) {
  if (query.trim() === "") return <>{text}</>;
  const segments = highlightSegments(text, query);
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark key={index} className={markClassName}>
            {segment.text}
          </mark>
        ) : (
          segment.text
        ),
      )}
    </>
  );
}
