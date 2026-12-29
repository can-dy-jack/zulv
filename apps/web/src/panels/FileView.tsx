import type { BlameInfo, WorkspaceFile } from "@zulv/contracts";
import { RpcRequestError } from "@zulv/client-runtime/connection";
import { isSpecTasksPath } from "@zulv/shared/specs";
import { Eye, ListChecks, ListTree, RefreshCw, UserRound } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GalleryImage } from "../gallery/GalleryImage.tsx";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { SpecTaskList } from "../specs/SpecTaskList.tsx";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { renderFile } from "./fileRender.ts";
import { HtmlPreview } from "./HtmlPreview.tsx";
import styles from "./FileView.module.css";

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly file: WorkspaceFile };

interface FileViewProps {
  readonly threadId: string;
  readonly path: string;
  readonly line: number | null;
  /** 每次从对话里打开都变:同一个文件同一行再点一次也重新跳过去。 */
  readonly openedAt: number;
  /** 回到文件树。 */
  readonly onBack: () => void;
}

/**
 * 右侧面板里的文件(只读):顶栏是回到文件树 + 路径 + 刷新 + 复制路径,下面是带行号、语法高亮的内容,
 * 打开时跳到指定的行并把那一行标出来。HTML 文件不带行号打开时先显示预览,可以切回源码。
 * 懒加载(带着 highlight.js)。
 */
export default function FileView({ threadId, path, line, openedAt, onBack }: FileViewProps) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [reload, setReload] = useState(0);
  const [copied, copy] = useCopied();
  const [specTasksView, setSpecTasksView] = useState(true);
  // HTML:不带行号默认预览;手动切换只对这一次打开有效,联网许可对这个文件有效
  const fileKey = `${threadId}\n${path}`;
  const openKey = `${fileKey}\n${openedAt}`;
  const [previewChoice, setPreviewChoice] = useState<{ key: string; on: boolean } | null>(null);
  const [networkFor, setNetworkFor] = useState<string | null>(null);
  const isHtml = /\.html?$/i.test(path);
  const preview = isHtml && (previewChoice?.key === openKey ? previewChoice.on : line === null);
  const network = networkFor === fileKey;
  useEffect(() => {
    let live = true;
    setLoaded({ status: "loading" });
    setSpecTasksView(true);
    connection.request("readWorkspaceFile", { threadId, path }).then(
      (file) => live && setLoaded({ status: "ready", file }),
      (reason: unknown) =>
        live &&
        setLoaded({
          status: "error",
          message:
            reason instanceof RpcRequestError && reason.code === "not_found"
              ? t("fileView.notFound")
              : reason instanceof RpcRequestError && reason.code === "invalid"
                ? t("fileView.invalid")
                : errorText(reason),
        }),
    );
    return () => {
      live = false;
    };
  }, [threadId, path, reload, t]);
  const [blameOn, setBlameOn] = useState(false);
  const [blame, setBlame] = useState<BlameInfo | null>(null);
  const [blameError, setBlameError] = useState<string | null>(null);
  // 文件换了、刷新了就丢掉旧的 blame;开着的话重新读
  useEffect(() => {
    setBlame(null);
    setBlameError(null);
    if (!blameOn) return;
    let live = true;
    connection.request("getGitBlame", { threadId, path }).then(
      (info) => live && setBlame(info),
      (reason: unknown) => live && setBlameError(errorText(reason)),
    );
    return () => {
      live = false;
    };
  }, [blameOn, threadId, path, reload]);
  // 视频放不出来(编码浏览器不支持、临时地址失效)时记下是哪个地址
  const [failedVideo, setFailedVideo] = useState<string | null>(null);
  const file = loaded.status === "ready" ? loaded.file : null;
  const isSpecTasks = file !== null && isSpecTasksPath(file.path);
  const rendered = useMemo(
    () => (file === null || file.binary ? null : renderFile(file.path, file.content)),
    [file],
  );

  // 跳到指定的行:滚到视口上三分之一处,并在那一行下面垫一条底色
  const scroller = useRef<HTMLDivElement>(null);
  const [band, setBand] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (rendered === null || element === null) return setBand(null);
    if (line === null || line > rendered.lines) {
      element.scrollTop = 0;
      return setBand(null);
    }
    const marker = element.querySelector<HTMLElement>(`[data-line="${line}"]`);
    if (marker === null) return setBand(null);
    element.scrollTop = Math.max(0, marker.offsetTop - element.clientHeight / 3);
    setBand({ top: marker.offsetTop, height: marker.offsetHeight });
  }, [rendered, line, openedAt, preview]);

  // 工作目录外的是绝对路径,太长:顶栏只写文件名,完整路径在悬停提示里
  const fullPath = file?.path ?? path;
  const name = fullPath.split("/").at(-1)!;
  const shownPath = fullPath.startsWith("/") || /^[A-Za-z]:/.test(fullPath) ? name : fullPath;

  return (
    <div className={styles.root} data-file-view>
      <div className={styles.head}>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("fileView.backToTree")}
          title={t("fileView.backToTree")}
          onClick={onBack}
        >
          <ListTree size={13} strokeWidth={1.75} aria-hidden />
        </Button>
        <span className={styles.path} title={fullPath}>
          {shownPath}
          {line !== null && <span className={styles.line}>:{line}</span>}
        </span>
        {isSpecTasks && (
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("fileView.toggleSpecTasks")}
            title={t("fileView.toggleSpecTasks")}
            aria-pressed={specTasksView}
            onClick={() => setSpecTasksView((current) => !current)}
          >
            <ListChecks size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
        {isHtml && (
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("fileView.togglePreview")}
            title={t("fileView.togglePreview")}
            aria-pressed={preview}
            onClick={() => setPreviewChoice({ key: openKey, on: !preview })}
          >
            <Eye size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
        {!preview && file?.binary !== true && (
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("fileView.blame")}
            title={t("fileView.blame")}
            aria-pressed={blameOn}
            onClick={() => setBlameOn((current) => !current)}
          >
            <UserRound size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("fileView.refresh")}
          title={t("fileView.refresh")}
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("fileView.copyPath")}
          title={copied ? t("common.copied") : t("fileView.copyPath")}
          onClick={() => copy(file?.path ?? path)}
        >
          <CopyIcon copied={copied} size={13} />
        </Button>
      </div>
      {preview ? (
        <HtmlPreview
          key={`${fileKey}\n${reload}\n${network}`}
          threadId={threadId}
          path={path}
          network={network}
          onAllowNetwork={() => setNetworkFor(fileKey)}
        />
      ) : loaded.status === "loading" ? (
        <p className={styles.message}>{t("fileView.loading")}</p>
      ) : loaded.status === "error" ? (
        <p className={styles.message} role="alert">
          {loaded.message}
        </p>
      ) : loaded.file.image !== undefined ? (
        <div className={styles.image}>
          <GalleryImage
            src={`data:${loaded.file.image.mimeType};base64,${loaded.file.image.data}`}
            alt={name}
          />
        </div>
      ) : loaded.file.video !== undefined ? (
        <>
          {failedVideo === loaded.file.video.url && (
            <p className={styles.notice} role="alert">
              {t("fileView.videoUnplayable")}
            </p>
          )}
          <div className={styles.video}>
            <video
              src={loaded.file.video.url}
              controls
              playsInline
              preload="metadata"
              aria-label={name}
              onError={() => setFailedVideo(file?.video?.url ?? null)}
              onLoadedMetadata={() => setFailedVideo(null)}
            />
          </div>
        </>
      ) : loaded.file.binary ? (
        <p className={styles.message}>
          {t(loaded.file.truncated ? "fileView.imageTooLarge" : "fileView.binary")}
        </p>
      ) : isSpecTasks && specTasksView ? (
        <div className={styles.specTasksWrap}>
          <SpecTaskList content={loaded.file.content} />
        </div>
      ) : (
        <>
          {loaded.file.truncated && <p className={styles.notice}>{t("fileView.truncated")}</p>}
          {blameError !== null && <p className={styles.notice}>{blameError}</p>}
          <div ref={scroller} className={styles.scroller}>
            <div className={styles.code}>
              {band !== null && (
                <div className={styles.band} style={{ top: band.top, height: band.height }} />
              )}
              {blameOn && blame !== null && (
                <div className={styles.blame} data-blame>
                  {blame.lines.map((sha, index) => {
                    const first = index === 0 || blame.lines[index - 1] !== sha;
                    const info = blame.commits[sha];
                    const uncommitted = /^0+$/.test(sha);
                    return (
                      <span
                        key={index}
                        title={
                          uncommitted || info === undefined
                            ? t("fileView.notCommitted")
                            : `${info.summary}\n${info.author} · ${info.date.slice(0, 10)} · ${sha.slice(0, 7)}`
                        }
                      >
                        {first
                          ? uncommitted
                            ? "·"
                            : `${sha.slice(0, 7)} ${info?.author ?? ""}`
                          : "\u00a0"}
                      </span>
                    );
                  })}
                </div>
              )}
              <div className={styles.gutter} aria-hidden>
                {Array.from({ length: rendered?.lines ?? 0 }, (_, index) => (
                  <span key={index} data-line={index + 1}>
                    {index + 1}
                  </span>
                ))}
              </div>
              <pre className={styles.pre}>
                <code
                  className="hljs"
                  // highlight.js 的输出:文件文本已经转义,只多了它自己的 <span class="hljs-*">
                  // eslint-disable-next-line react/no-danger
                  dangerouslySetInnerHTML={{ __html: rendered?.html ?? "" }}
                />
              </pre>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
