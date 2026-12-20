import { useTheme } from "../index.ts";
import { ART } from "./art.tsx";
import type { DecorSlotName } from "./types.ts";
import styles from "./DecorSlot.module.css";

/**
 * 摆件的位置:当前主题在 `slot` 上声明了摆件就渲染,没有就什么都不渲染(不占位)。
 * 整块不拦截鼠标。布局按 `slot` 写在 `DecorSlot.module.css`,调用处只负责放在对的父元素里
 * (`sidebar-header` 的父元素要 `position: relative`)。
 */
export function DecorSlot({ slot }: { readonly slot: DecorSlotName }) {
  const ornaments = useTheme().resolved.decor?.ornaments?.filter((item) => item.slot === slot);
  if (ornaments === undefined || ornaments.length === 0) return null;
  return (
    <span className={styles.slot} data-slot={slot} aria-hidden="true">
      {ornaments.map((item, index) => {
        const art = ART[item.art];
        if (art === undefined) return null;
        return (
          <span
            key={index}
            className={styles.item}
            style={item.rotate === undefined ? undefined : { rotate: `${item.rotate}deg` }}
          >
            <art.Component size={item.size ?? art.size} />
          </span>
        );
      })}
    </span>
  );
}
