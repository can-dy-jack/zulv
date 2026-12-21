import { File } from "lucide-react";
import { LanguageIcon } from "../icons/LanguageIcon.tsx";
import { languageIcon } from "../icons/languageIcons.ts";
import { fileExtension } from "./fileMentions.ts";

/** 按扩展名的文件图标(认得的语言用它的图标,其它是通用的文件图标)。 */
export function FileTypeIcon({
  name,
  className,
}: {
  readonly name: string;
  readonly className?: string | undefined;
}) {
  const extension = fileExtension(name);
  return extension !== null && languageIcon(extension) !== null ? (
    <span className={className}>
      <LanguageIcon language={extension} />
    </span>
  ) : (
    <File size={14} strokeWidth={1.75} className={className} aria-hidden />
  );
}
