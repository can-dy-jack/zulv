import {
  Bell,
  Globe,
  HardDrive,
  Bot,
  Code2,
  FileText,
  FlaskConical,
  Folder,
  FolderGit2,
  Keyboard,
  Languages,
  MessagesSquare,
  Palette,
  Puzzle,
  Scale,
  Search,
  Smartphone,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { useScopes, useServerInfo } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { Button } from "../ui/Button.tsx";
import { CodeIconsPage } from "./CodeIconsPage.tsx";
import { MarkdownPreviewPage } from "./MarkdownPreviewPage.tsx";
import { AppearancePage } from "./AppearancePage.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { EffortLabPage } from "./EffortLabPage.tsx";
import { LanguagePage } from "./LanguagePage.tsx";
import { BrowserPage } from "./BrowserPage.tsx";
import { StoragePage } from "./StoragePage.tsx";
import { OpenSourcePage } from "./OpenSourcePage.tsx";
import { NotificationsPage } from "../notifications/NotificationsPage.tsx";
import { ShortcutsPage } from "./ShortcutsPage.tsx";
import { ProjectsPage } from "./ProjectsPage.tsx";
import { ThreadsPage } from "./ThreadsPage.tsx";
import { WorktreesPage } from "./WorktreesPage.tsx";
import type { SettingsPageId as PageId } from "./openSettings.ts";
import styles from "./SettingsDialog.module.css";

// 提供商管理包含安装、登录和模型配置等界面,进入这一页时才加载。
const AgentsPage = lazy(() => import("./AgentsPage.tsx").then((m) => ({ default: m.AgentsPage })));
const PluginsPage = lazy(() =>
  import("./PluginsPage.tsx").then((m) => ({ default: m.PluginsPage })),
);

interface PageDef {
  readonly id: PageId;
  readonly icon: ReactNode;
  readonly adminOnly?: boolean;
  /** 撑满内容区、不带标题和边距,内部自己处理滚动(主从布局的页面)。 */
  readonly fill?: boolean;
  readonly render: () => ReactNode;
}

interface GroupDef {
  readonly id: "general" | "agent" | "code" | "connection" | "about" | "lab" | "diagnostics";
  /** 只在 dev 渠道出现。 */
  readonly devOnly?: true;
  /** 标题只给读屏用,屏幕上靠留白与上一组分开。 */
  readonly headingHidden?: true;
  readonly pages: ReadonlyArray<PageDef>;
}

const GROUPS: ReadonlyArray<GroupDef> = [
  {
    id: "general",
    headingHidden: true,
    pages: [
      {
        id: "appearance",
        icon: <Palette size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <AppearancePage />,
      },
      {
        id: "shortcuts",
        icon: <Keyboard size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <ShortcutsPage />,
      },
      {
        id: "language",
        icon: <Languages size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <LanguagePage />,
      },
      {
        id: "notifications",
        icon: <Bell size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <NotificationsPage />,
      },
      {
        id: "browser",
        icon: <Globe size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <BrowserPage />,
      },
      {
        id: "storage",
        icon: <HardDrive size={16} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <StoragePage />,
      },
    ],
  },
  {
    id: "agent",
    pages: [
      {
        id: "agents",
        icon: <Bot size={16} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        fill: true,
        render: () => <AgentsPage />,
      },
      {
        id: "plugins",
        icon: <Puzzle size={16} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <PluginsPage />,
      },
      {
        id: "threads",
        icon: <MessagesSquare size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <ThreadsPage />,
      },
    ],
  },
  {
    id: "code",
    pages: [
      {
        id: "projects",
        icon: <Folder size={16} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <ProjectsPage />,
      },
      {
        id: "worktrees",
        icon: <FolderGit2 size={16} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <WorktreesPage />,
      },
    ],
  },
  {
    id: "connection",
    devOnly: true,
    pages: [
      {
        id: "devices",
        icon: <Smartphone size={16} strokeWidth={1.75} aria-hidden />,
        adminOnly: true,
        render: () => <DevicesPage />,
      },
    ],
  },
  {
    id: "about",
    pages: [
      {
        id: "openSource",
        icon: <Scale size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <OpenSourcePage />,
      },
    ],
  },
  {
    id: "lab",
    pages: [
      {
        id: "effortLab",
        icon: <FlaskConical size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <EffortLabPage />,
      },
    ],
  },
  {
    id: "diagnostics",
    devOnly: true,
    pages: [
      {
        id: "codeIcons",
        icon: <Code2 size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <CodeIconsPage />,
      },
      {
        id: "markdownPreview",
        icon: <FileText size={16} strokeWidth={1.75} aria-hidden />,
        render: () => <MarkdownPreviewPage />,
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
  // 开发专用的页面只在 dev 渠道出现
  const dev = useServerInfo()?.channel === "dev";
  const [pageId, setPageId] = useState<PageId>("appearance");
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (open && requestedPage != null) setPageId(requestedPage);
    if (!open) setQuery("");
  }, [open, requestedPage]);
  const allowed = GROUPS.filter((group) => group.devOnly !== true || dev)
    .map((group) => ({
      ...group,
      pages: group.pages.filter((item) => item.adminOnly !== true || scopes.has("admin")),
    }))
    .filter((group) => group.pages.length > 0);
  const page = allowed.flatMap((group) => group.pages).find((item) => item.id === pageId);
  const needle = query.trim().toLowerCase();
  const groups =
    needle === ""
      ? allowed
      : allowed
          .map((group) => {
            const groupMatches = t(`settings.groups.${group.id}`).toLowerCase().includes(needle);
            return {
              ...group,
              pages: group.pages.filter(
                (item) =>
                  groupMatches ||
                  item.id.includes(needle) ||
                  t(`settings.pages.${item.id}`).toLowerCase().includes(needle),
              ),
            };
          })
          .filter((group) => group.pages.length > 0);
  const firstMatch = groups[0]?.pages[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("settings.title")} variant="settings">
      <div className={styles.root}>
        <nav className={styles.nav} aria-label={t("settings.navLabel")}>
          <label className={styles.search}>
            <Search size={16} strokeWidth={1.75} className={styles.searchIcon} aria-hidden />
            <input
              className={styles.searchInput}
              type="text"
              value={query}
              placeholder={t("settings.search")}
              aria-label={t("settings.search")}
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                if (firstMatch !== undefined) setPageId(firstMatch.id);
              }}
            />
            {query !== "" && (
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("settings.clearSearch")}
                onClick={() => setQuery("")}
              >
                <X size={12} strokeWidth={1.75} aria-hidden />
              </Button>
            )}
          </label>
          {needle !== "" && groups.length === 0 && (
            <div className={styles.empty} role="status">
              {t("settings.noResults")}
            </div>
          )}
          {groups.map((group) => (
            <div
              key={group.id}
              role="group"
              aria-labelledby={`settings-group-${group.id}`}
              className={styles.group}
            >
              <div
                id={`settings-group-${group.id}`}
                className={
                  group.headingHidden === true && needle === "" ? styles.srOnly : styles.groupTitle
                }
              >
                {t(`settings.groups.${group.id}`)}
              </div>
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
          <ErrorBoundary
            resetKeys={[pageId]}
            fallback={({ error, componentStack, reset }) => (
              <PanelCrash error={error} componentStack={componentStack} onRetry={reset} />
            )}
          >
            <Suspense fallback={<div className={styles.empty}>{t("common.loading")}</div>}>
              {page?.fill === true ? (
                <div className={styles.fill}>{page.render()}</div>
              ) : (
                <div className={styles.scroll}>
                  <div className={styles.page}>{page?.render()}</div>
                </div>
              )}
            </Suspense>
          </ErrorBoundary>
        </section>
      </div>
    </Dialog>
  );
}
