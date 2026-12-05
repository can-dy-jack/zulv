import {
  Bot,
  Folder,
  FolderGit2,
  Keyboard,
  Languages,
  MessagesSquare,
  Palette,
  Smartphone,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useScopes } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { Button } from "../ui/Button.tsx";
import { AgentsPage } from "./AgentsPage.tsx";
import { AppearancePage } from "./AppearancePage.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { LanguagePage } from "./LanguagePage.tsx";
import { ShortcutsPage } from "./ShortcutsPage.tsx";
import { ProjectsPage } from "./ProjectsPage.tsx";
import { ThreadsPage } from "./ThreadsPage.tsx";
import { WorktreesPage } from "./WorktreesPage.tsx";
import type { SettingsPageId as PageId } from "./openSettings.ts";
import styles from "./SettingsDialog.module.css";

interface PageDef {
  readonly id: PageId;
  readonly icon: ReactNode;
  readonly adminOnly?: boolean;
  readonly render: () => ReactNode;
}

const GROUPS: ReadonlyArray<{
  readonly id: "general" | "connection";
  readonly pages: ReadonlyArray<PageDef>;
}> = [
  {
    id: "general",
    pages: [
      {
        id: "appearance",
        icon: <Palette size={15} strokeWidth={1.75} aria-hidden />,
        render: () => <AppearancePage />,
      },
      {
        id: "shortcuts",
        icon: <Keyboard size={15} strokeWidth={1.75} aria-hidden />,
        render: () => <ShortcutsPage />,
      },
      {
        id: "language",
        icon: <Languages size={15} strokeWidth={1.75} aria-hidden />,
        render: () => <LanguagePage />,
      },
    ],
  },
  {
    id: "connection",
    pages: [
      {
        id: "devices",
        icon: <Smartphone size={15} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <DevicesPage />,
      },
      {
        id: "agents",
        icon: <Bot size={15} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <AgentsPage />,
      },
      {
        id: "projects",
        icon: <Folder size={15} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <ProjectsPage />,
      },
      {
        id: "threads",
        icon: <MessagesSquare size={15} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <ThreadsPage />,
      },
      {
        id: "worktrees",
        icon: <FolderGit2 size={15} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <WorktreesPage />,
      },
    ],
  },
];

interface SettingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 打开时跳到这一页;没有就停在上次那页。 */
  readonly page?: PageId | null;
}

/** 设置:左侧分组导航,右侧是当前页面。新增一页 = 在 GROUPS 里加一项。 */
export function SettingsDialog({ open, onOpenChange, page: requestedPage }: SettingsDialogProps) {
  const { t } = useTranslation();
  const scopes = useScopes();
  const [pageId, setPageId] = useState<PageId>("appearance");
  useEffect(() => {
    if (open && requestedPage != null) setPageId(requestedPage);
  }, [open, requestedPage]);
  const groups = GROUPS.map((group) => ({
    ...group,
    pages: group.pages.filter((page) => page.adminOnly !== true || scopes.has("admin")),
  })).filter((group) => group.pages.length > 0);
  const page = groups.flatMap((group) => group.pages).find((item) => item.id === pageId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("settings.title")} variant="settings">
      <div className={styles.root}>
        <nav className={styles.nav} aria-label={t("settings.navLabel")}>
          {groups.map((group) => (
            <div key={group.id} className={styles.group}>
              <div className={styles.groupTitle}>{t(`settings.groups.${group.id}`)}</div>
              {group.pages.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.navItem}
                  aria-current={item.id === pageId ? "page" : undefined}
                  onClick={() => setPageId(item.id)}
                >
                  {item.icon}
                  {t(`settings.pages.${item.id}`)}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <section className={styles.main}>
          <header className={styles.header}>
            <span className={styles.crumbs}>
              <span className={styles.crumbRoot}>{t("settings.title")}</span>
              <span className={styles.crumbSep}>/</span>
              <span>{page === undefined ? "" : t(`settings.pages.${page.id}`)}</span>
            </span>
            <DialogClose>
              <Button variant="ghost" icon aria-label={t("common.close")}>
                <X size={16} strokeWidth={1.75} aria-hidden />
              </Button>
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
