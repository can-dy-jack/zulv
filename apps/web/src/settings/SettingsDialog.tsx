import { Keyboard, Palette, Smartphone, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useScopes } from "../hooks.ts";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { AppearancePage } from "./AppearancePage.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { ShortcutsPage } from "./ShortcutsPage.tsx";
import styles from "./SettingsDialog.module.css";

type PageId = "appearance" | "shortcuts" | "devices";

interface PageDef {
  readonly id: PageId;
  readonly label: string;
  readonly icon: ReactNode;
  readonly adminOnly?: boolean;
  readonly render: () => ReactNode;
}

const GROUPS: ReadonlyArray<{ readonly title: string; readonly pages: ReadonlyArray<PageDef> }> = [
  {
    title: "通用",
    pages: [
      {
        id: "appearance",
        label: "外观",
        icon: <Palette size={15} strokeWidth={1.75} aria-hidden />,
        render: () => <AppearancePage />,
      },
      {
        id: "shortcuts",
        label: "快捷键",
        icon: <Keyboard size={15} strokeWidth={1.75} aria-hidden />,
        render: () => <ShortcutsPage />,
      },
    ],
  },
  {
    title: "连接",
    pages: [
      {
        id: "devices",
        label: "设备与配对",
        icon: <Smartphone size={15} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <DevicesPage />,
      },
    ],
  },
];

interface SettingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 设置:左侧分组导航,右侧是当前页面。新增一页 = 在 GROUPS 里加一项。 */
export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const scopes = useScopes();
  const [pageId, setPageId] = useState<PageId>("appearance");
  const groups = GROUPS.map((group) => ({
    ...group,
    pages: group.pages.filter((page) => page.adminOnly !== true || scopes.has("admin")),
  })).filter((group) => group.pages.length > 0);
  const page = groups.flatMap((group) => group.pages).find((item) => item.id === pageId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="设置" variant="settings">
      <div className={styles.root}>
        <nav className={styles.nav} aria-label="设置分类">
          {groups.map((group) => (
            <div key={group.title} className={styles.group}>
              <div className={styles.groupTitle}>{group.title}</div>
              {group.pages.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.navItem}
                  aria-current={item.id === pageId ? "page" : undefined}
                  onClick={() => setPageId(item.id)}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <section className={styles.main}>
          <header className={styles.header}>
            <span className={styles.crumbs}>
              <span className={styles.crumbRoot}>设置</span>
              <span className={styles.crumbSep}>/</span>
              <span>{page?.label}</span>
            </span>
            <DialogClose>
              <button type="button" className={styles.close} aria-label="关闭">
                <X size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </DialogClose>
          </header>
          <div className={styles.scroll}>
            <div className={styles.page}>{page?.render()}</div>
          </div>
        </section>
      </div>
    </Dialog>
  );
}
