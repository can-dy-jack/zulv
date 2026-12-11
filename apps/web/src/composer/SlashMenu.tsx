import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "../i18n/index.ts";
import type { SlashItem } from "./slashCommands.ts";
import styles from "./SlashMenu.module.css";

interface SlashMenuProps {
  readonly id: string;
  readonly items: ReadonlyArray<SlashItem>;
  readonly activeId: string | null;
  /** 第一次去取 agent 的命令、还没回来。 */
  readonly loading: boolean;
  readonly onHighlight: (id: string) => void;
  readonly onSelect: (item: SlashItem) => void;
}

export const slashOptionId = (menuId: string, itemId: string) =>
  `${menuId}-${encodeURIComponent(itemId)}`;

/**
 * 输入框上沿的 `/` 命令抽屉(照 Dispatch 的 ComposerCommandMenu):和输入框同宽(两边各收进一点),
 * 下沿压在输入框后面。键盘由输入框处理(焦点一直在输入框里),这里只管显示和鼠标。
 */
export function SlashMenu({ id, items, activeId, loading, onHighlight, onSelect }: SlashMenuProps) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (activeId === null) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-slash-item-id="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  return (
    <div className={styles.drawer} data-slash-menu>
      {items.length > 0 ? (
        <div
          ref={list}
          id={id}
          role="listbox"
          aria-label={t("composer.slash.label")}
          className={styles.list}
        >
          {items.map((item) => (
            <div
              key={item.id}
              id={slashOptionId(id, item.id)}
              role="option"
              aria-selected={item.id === activeId}
              className={styles.item}
              data-slash-item-id={item.id}
              // 别让输入框失焦(失焦会收起列表)
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => item.id !== activeId && onHighlight(item.id)}
              onClick={() => onSelect(item)}
            >
              <span className={styles.label}>/{item.name}</span>
              <span className={styles.description} title={item.description}>
                {item.description}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.empty}>
          {loading ? t("composer.slash.loading") : t("composer.slash.empty")}
        </p>
      )}
    </div>
  );
}
