import {
  DndContext,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ReactNode } from "react";
import styles from "./Sortable.module.css";

const MODIFIERS = [restrictToVerticalAxis, restrictToParentElement];

interface SortableListProps {
  /** 当前顺序;每一项对应一个 `SortableItem`。 */
  readonly ids: ReadonlyArray<string>;
  /** 拖完松手时给出新的完整顺序。 */
  readonly onReorder: (ids: string[]) => void;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/**
 * 竖向可拖拽排序的列表(封装 dnd-kit,业务代码不直接 import)。整项就是拖拽把手:
 * 鼠标移动 5px 才算拖(点击照常),触屏要先按住 200ms(不挡滚动)。其余项让位时有位移动画,
 * 被拖的那项浮起;拖动范围限制在这个列表里。
 */
export function SortableList({ ids, onReorder, className, children }: SortableListProps) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    onReorder(arrayMove([...ids], from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={MODIFIERS}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={[...ids]} strategy={verticalListSortingStrategy}>
        <div className={[styles.list, className ?? ""].filter(Boolean).join(" ")}>{children}</div>
      </SortableContext>
    </DndContext>
  );
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface SortableItemProps {
  readonly id: string;
  readonly children: ReactNode;
}

export function SortableItem({ id, children }: SortableItemProps) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      className={styles.item}
      data-sortable-dragging={isDragging || undefined}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: prefersReducedMotion() ? undefined : transition,
      }}
      {...listeners}
    >
      {children}
    </div>
  );
}
