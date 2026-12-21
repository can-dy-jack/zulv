import { File, Folder } from "lucide-react";
import { Fragment, useLayoutEffect, useRef } from "react";
import { useTranslation } from "../i18n/index.ts";
import { LanguageIcon } from "../icons/LanguageIcon.tsx";
import { languageIcon } from "../icons/languageIcons.ts";
import type { ComposerTrigger } from "./composerTrigger.ts";
import { fileExtension, type MentionItem } from "./fileMentions.ts";
import type { SlashItem } from "./slashCommands.ts";
import styles from "./ComposerMenu.module.css";

/** 抽屉里的一项:`/` 命令,或 `@` 引用的文件 / 文件夹(两边的 `kind` 不重叠)。 */
export type ComposerMenuItem = SlashItem | MentionItem;

export const isMentionItem = (item: ComposerMenuItem): item is MentionItem =>
  item.kind === "file" || item.kind === "directory";

interface ComposerMenuProps {
  readonly id: string;
  readonly kind: ComposerTrigger["kind"];
  readonly items: ReadonlyArray<ComposerMenuItem>;
  readonly activeId: string | null;
  /** 还在取(第一次取 agent 的命令,或这次的文件搜索还没回来)。 */
  readonly loading: boolean;
  /** 列表是按来源排好的(没有搜索词):命令按来源分组,各组前有标题。 */
  readonly grouped?: boolean;
  readonly onHighlight: (id: string) => void;
  readonly onSelect: (item: ComposerMenuItem) => void;
}

export const menuOptionId = (menuId: string, itemId: string) =>
  `${menuId}-${encodeURIComponent(itemId)}`;

function EntryIcon({ item }: { readonly item: MentionItem }) {
  if (item.kind === "directory")
    return <Folder size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />;
  const extension = fileExtension(item.name);
  return extension !== null && languageIcon(extension) !== null ? (
    <span className={styles.icon}>
      <LanguageIcon language={extension} />
    </span>
  ) : (
    <File size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />
  );
}

/**
 * 输入框上沿的抽屉:和输入框同宽(两边各收进一点),
 * 下沿压在输入框后面。键盘由输入框处理(焦点一直在输入框里),这里只管显示和鼠标。
 */
export function ComposerMenu({
  id,
  kind,
  items,
  activeId,
  loading,
  grouped = false,
  onHighlight,
  onSelect,
}: ComposerMenuProps) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (activeId === null) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-menu-item-id="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  const empty =
    kind === "slash"
      ? loading
        ? t("composer.slash.loading")
        : t("composer.slash.empty")
      : loading
        ? t("composer.mention.loading")
        : t("composer.mention.empty");
  return (
    <div className={styles.drawer} data-composer-menu={kind}>
      {items.length > 0 ? (
        <div
          ref={list}
          id={id}
          role="listbox"
          aria-label={kind === "slash" ? t("composer.slash.label") : t("composer.mention.label")}
          className={styles.list}
        >
          {items.map((item, index) => {
            const mention = isMentionItem(item);
            const description = mention ? item.parent : item.description;
            const hint = !mention && "hint" in item ? item.hint : undefined;
            const source = !mention && item.kind === "agent" ? item.source : undefined;
            const scope = !mention && item.kind === "agent" ? item.scope : undefined;
            const previous = items[index - 1];
            const previousSource =
              previous !== undefined && !isMentionItem(previous) && previous.kind === "agent"
                ? previous.source
                : undefined;
            // 来源一变就起一个新组的标题(zulv 自己的命令和没有来源的命令不带标题)
            const heading =
              grouped && source !== undefined && source !== previousSource ? source : null;
            return (
              <Fragment key={item.id}>
                {heading !== null && (
                  <div className={styles.group} role="presentation" data-menu-group={heading}>
                    {t(`composer.slash.group.${heading}`)}
                  </div>
                )}
                <div
                  id={menuOptionId(id, item.id)}
                  role="option"
                  aria-selected={item.id === activeId}
                  className={styles.item}
                  data-menu-item-id={item.id}
                  // 别让输入框失焦(失焦会收起列表)
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => item.id !== activeId && onHighlight(item.id)}
                  onClick={() => onSelect(item)}
                >
                  {mention && <EntryIcon item={item} />}
                  <span className={styles.label}>{mention ? item.name : `/${item.name}`}</span>
                  {hint !== undefined && (
                    <span className={styles.hint} title={hint}>
                      {hint}
                    </span>
                  )}
                  {scope === "project" && (
                    <span className={styles.scope}>{t("composer.slash.scopeProject")}</span>
                  )}
                  <span className={styles.description} title={mention ? item.path : description}>
                    {description}
                  </span>
                </div>
              </Fragment>
            );
          })}
        </div>
      ) : (
        <p className={styles.empty}>{empty}</p>
      )}
    </div>
  );
}
