import { useTranslation } from "../i18n/index.ts";
import { RichText } from "../markdown/RichText.tsx";
import { MARKDOWN_PREVIEW_FULL, MARKDOWN_PREVIEW_STREAMING } from "./markdownPreviewSample.ts";
import styles from "./MarkdownPreviewPage.module.css";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

/**
 * Markdown 渲染预览:只在服务端开放诊断时出现(dev,或 ZULV_DIAGNOSTICS=1)。
 * 用对话里同款的 RichText(懒加载的 Markdown)渲染示例文档,覆盖目前支持的所有语法。
 * 给 Markdown 渲染组件新增任何支持,记得同步更新 markdownPreviewSample.ts 里的用例。
 */
export function MarkdownPreviewPage() {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("markdownPreview.title")}>
      <SettingsRow
        title={t("markdownPreview.fullTitle")}
        description={t("markdownPreview.fullDescription")}
      >
        <div className={styles.preview} data-preview="full">
          <RichText text={MARKDOWN_PREVIEW_FULL} />
        </div>
      </SettingsRow>
      <SettingsRow
        title={t("markdownPreview.streamingTitle")}
        description={t("markdownPreview.streamingDescription")}
      >
        <div className={styles.preview} data-preview="streaming">
          <RichText text={MARKDOWN_PREVIEW_STREAMING} streaming streamingId="markdown-preview" />
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
