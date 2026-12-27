import type { ResponseStreaming } from "@zulv/contracts";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useServerInfo } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import {
  SEND_KEYS,
  sendKeyLabel,
  setSendKey,
  useSendKey,
  type SendKey,
} from "../composer/sendKey.ts";
import {
  altSendLabel,
  BUSY_SENDS,
  setBusySend,
  useBusySend,
  type BusySend,
} from "../composer/busySend.ts";
import {
  DETAILS_LAYOUTS,
  OUTLINE_SIDES,
  useThreadViewPrefs,
  threadViewPrefsController,
  type DetailsLayout,
  type OutlineSide,
} from "../thread/threadViewPrefs.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Alert } from "../ui/Alert.tsx";
import { Select } from "../ui/Select.tsx";
import { Switch } from "../ui/Switch.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import { useServerSettings } from "./useServerSettings.ts";

const PRESET_DAYS = [0, 1, 3, 7, 14, 30, 90];
const RESPONSE_STREAMINGS: ReadonlyArray<ResponseStreaming> = ["realtime", "paragraph"];
const PRESET_COMPACT_PERCENTS = [0, 70, 80, 85, 90, 95];

/**
 * 对话:输入框的发送键、界面上两个浮层(对话目录、回到底部按钮)的开关(本机偏好,人人可改),
 * 以及自动收纳的天数、回复的推送方式(这几项只有 admin 看得到)。
 */
export function ThreadsPage() {
  const info = useServerInfo();
  return (
    <>
      <SendKeySection />
      <ThreadViewSection />
      {info !== null && info.scopes.includes("admin") && <AutoSettleSection />}
    </>
  );
}

/** 对话界面上的浮层和入口,默认都开启。 */
function ThreadViewSection() {
  const { t } = useTranslation();
  const prefs = useThreadViewPrefs();
  return (
    <SettingsSection title={t("threadView.section")}>
      <SettingsRow
        title={t("threadView.outline")}
        description={t("threadView.outlineDescription")}
        control={
          <>
            {prefs.outline && (
              <SegmentedControl<OutlineSide>
                label={t("threadView.outlineSide")}
                value={prefs.outlineSide}
                options={OUTLINE_SIDES.map((value) => ({
                  value,
                  label: t(`threadView.outlineSide_${value}`),
                }))}
                onChange={(value) => threadViewPrefsController.setOutlineSide(value)}
              />
            )}
            <Switch
              checked={prefs.outline}
              onCheckedChange={(checked) => threadViewPrefsController.setOutline(checked)}
              aria-label={t("threadView.outline")}
              title={t("threadView.outline")}
            />
          </>
        }
      />
      <SettingsRow
        title={t("threadView.scrollToBottom")}
        description={t("threadView.scrollToBottomDescription")}
        control={
          <Switch
            checked={prefs.scrollToBottom}
            onCheckedChange={(checked) => threadViewPrefsController.setScrollToBottom(checked)}
            aria-label={t("threadView.scrollToBottom")}
            title={t("threadView.scrollToBottom")}
          />
        }
      />
      <SettingsRow
        title={t("threadView.usage")}
        description={t("threadView.usageDescription")}
        control={
          <Switch
            checked={prefs.usage}
            onCheckedChange={(checked) => threadViewPrefsController.setUsage(checked)}
            aria-label={t("threadView.usage")}
            title={t("threadView.usage")}
          />
        }
      />
      <SettingsRow
        title={t("threadView.details")}
        description={t("threadView.detailsDescription")}
        control={
          <>
            {prefs.details && (
              <SegmentedControl<DetailsLayout>
                label={t("threadView.detailsLayout")}
                value={prefs.detailsLayout}
                options={DETAILS_LAYOUTS.map((value) => ({
                  value,
                  label: t(`threadView.detailsLayout_${value}`),
                }))}
                onChange={(value) => threadViewPrefsController.setDetailsLayout(value)}
              />
            )}
            <Switch
              checked={prefs.details}
              onCheckedChange={(checked) => threadViewPrefsController.setDetails(checked)}
              aria-label={t("threadView.details")}
              title={t("threadView.details")}
            />
          </>
        }
      />
      <SettingsRow
        title={t("threadView.mascot")}
        description={t("threadView.mascotDescription")}
        control={
          <Switch
            checked={prefs.mascot}
            onCheckedChange={(checked) => threadViewPrefsController.setMascot(checked)}
            aria-label={t("threadView.mascot")}
            title={t("threadView.mascot")}
          />
        }
      />
    </SettingsSection>
  );
}

function SendKeySection() {
  const { t } = useTranslation();
  const sendKey = useSendKey();
  const mac = isMacPlatform();
  const mod = mac ? "⌘" : "Ctrl";
  const labels: Record<SendKey, string> = {
    enter: t("sendKey.enter"),
    "mod-enter-multiline": t("sendKey.modEnterMultiline", { mod }),
    "mod-enter": t("sendKey.modEnter", { mod }),
  };
  const busySend = useBusySend();
  const busyLabels: Record<BusySend, string> = {
    steer: t("sendKey.busySendSteer"),
    queue: t("sendKey.busySendQueue"),
  };
  // 描述是当前设置下的按键速记,跟着两个选择变
  const modSend = sendKeyLabel("mod-enter", mac, "");
  const sendLegends: Record<SendKey, string> = {
    enter: t("sendKey.legendEnter"),
    "mod-enter-multiline": t("sendKey.legendModEnterMultiline", { modSend }),
    "mod-enter": t("sendKey.legendModEnter", { modSend }),
  };
  const busyLegend = t(
    busySend === "queue" ? "sendKey.busySendLegendQueue" : "sendKey.busySendLegendSteer",
    { send: sendKey === "mod-enter" ? modSend : "↵", alt: altSendLabel(mac) },
  );
  return (
    <SettingsSection title={t("sendKey.section")}>
      <SettingsRow
        title={t("sendKey.title")}
        description={sendLegends[sendKey]}
        control={
          <SegmentedControl<SendKey>
            label={t("sendKey.title")}
            value={sendKey}
            options={SEND_KEYS.map((value) => ({ value, label: labels[value] }))}
            onChange={setSendKey}
          />
        }
      />
      <SettingsRow
        title={t("sendKey.busySendTitle")}
        description={busyLegend}
        control={
          <SegmentedControl<BusySend>
            label={t("sendKey.busySendTitle")}
            value={busySend}
            options={BUSY_SENDS.map((value) => ({ value, label: busyLabels[value] }))}
            onChange={setBusySend}
          />
        }
      />
    </SettingsSection>
  );
}

function AutoSettleSection() {
  const { t } = useTranslation();
  const { settings, error, save } = useServerSettings();
  const label = (value: number) =>
    value === 0 ? t("threadSettings.off") : t("threadSettings.days", { count: value });
  const days = settings?.autoSettleDays ?? null;
  const choices =
    days === null || PRESET_DAYS.includes(days) ? PRESET_DAYS : [...PRESET_DAYS, days];
  const streamingLabels: Record<ResponseStreaming, string> = {
    realtime: t("threadSettings.streamingRealtime"),
    paragraph: t("threadSettings.streamingParagraph"),
  };

  return (
    <>
      <SettingsSection title={t("threadSettings.section")}>
        <SettingsRow
          title={t("threadSettings.autoSettle")}
          description={t("threadSettings.autoSettleHint")}
          control={
            days !== null && (
              <Select
                label={t("threadSettings.autoSettle")}
                value={String(days)}
                options={choices.map((value) => ({ value: String(value), label: label(value) }))}
                onChange={(value) => void save({ autoSettleDays: Number(value) })}
              />
            )
          }
        />
        <SettingsRow
          title={t("threadSettings.streaming")}
          description={t("threadSettings.streamingHint")}
          control={
            settings !== null && (
              <SegmentedControl<ResponseStreaming>
                label={t("threadSettings.streaming")}
                value={settings.responseStreaming}
                options={RESPONSE_STREAMINGS.map((value) => ({
                  value,
                  label: streamingLabels[value],
                }))}
                onChange={(value) => void save({ responseStreaming: value })}
              />
            )
          }
        />
        <SettingsRow
          title={t("threadSettings.autoCompact")}
          description={t("threadSettings.autoCompactHint")}
          control={
            settings !== null && (
              <Select
                label={t("threadSettings.autoCompact")}
                value={String(settings.autoCompactPercent)}
                options={(PRESET_COMPACT_PERCENTS.includes(settings.autoCompactPercent)
                  ? PRESET_COMPACT_PERCENTS
                  : [...PRESET_COMPACT_PERCENTS, settings.autoCompactPercent].sort((a, b) => a - b)
                ).map((value) => ({
                  value: String(value),
                  label:
                    value === 0 ? t("threadSettings.off") : t("threadSettings.percent", { value }),
                }))}
                onChange={(value) => void save({ autoCompactPercent: Number(value) })}
              />
            )
          }
        />
        <SettingsRow
          title={t("threadSettings.promptSuggestions")}
          description={t("threadSettings.promptSuggestionsHint")}
          control={
            settings !== null && (
              <Switch
                checked={settings.promptSuggestions}
                onCheckedChange={(checked) => void save({ promptSuggestions: checked })}
                aria-label={t("threadSettings.promptSuggestions")}
                title={t("threadSettings.promptSuggestions")}
              />
            )
          }
        />
        <SettingsRow
          title={t("threadSettings.keepAwake")}
          description={t("threadSettings.keepAwakeHint")}
          control={
            settings !== null && (
              <Switch
                checked={settings.keepAwake}
                onCheckedChange={(checked) => void save({ keepAwake: checked })}
                aria-label={t("threadSettings.keepAwake")}
                title={t("threadSettings.keepAwake")}
              />
            )
          }
        />
      </SettingsSection>
      {error !== null && <Alert tone="danger" title={error} />}
    </>
  );
}
