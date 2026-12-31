import type { MessageParams, MessageRef, ServerMessageKey } from "@zulv/contracts";

type Format = (params: MessageParams) => string;

/** 英文兜底文案:界面按 key 翻译,这份给 MCP/agent 和不认识 key 的客户端用。 */
const ENGLISH: Record<ServerMessageKey, Format> = {
  "run.restarted": () =>
    "The server restarted; this run was interrupted and the provider's session context was reset.",
  "run.threadMissing": () => "The conversation or message no longer exists.",
  "run.worktreeFailed": (p) => `Failed to create the worktree: ${p.detail ?? ""}`,
  "run.cwdFailed": (p) => `Failed to create the working directory: ${p.detail ?? ""}`,
  "run.agentStartFailed": (p) => `Failed to start the provider: ${p.detail ?? ""}`,
  "run.agentMissing": (p) => `The provider "${p.agent ?? ""}" no longer exists.`,
  "run.agentDisabled": (p) =>
    `The provider "${p.agent ?? ""}" is turned off in settings. Turn it on, or switch this conversation to another provider.`,
  "run.thinkingLevelFailed": (p) =>
    `The provider did not accept the thinking level "${p.level ?? ""}"; continuing with its own setting: ${p.detail ?? ""}`,
  "run.contextWindowFailed": (p) =>
    `The provider did not accept the context size ${p.size ?? ""}; continuing with its own setting: ${p.detail ?? ""}`,
  "run.runtimeModeFailed": (p) =>
    `The provider did not accept the permission mode "${p.mode ?? ""}"; its own setting stays in effect, but zulv still answers permission requests by the mode: ${p.detail ?? ""}`,
  "run.runtimeModePersisted": (p) =>
    `Permission mode switched to "${p.mode ?? ""}". Note: this provider persists its permission mode globally, so the switch also changed its global setting — it applies when you use it directly in the terminal too.`,
  "run.planModeFailed": (p) =>
    `The provider did not switch ${p.on === "true" ? "into" : "out of"} plan mode: ${p.detail ?? ""}`,
  "run.planModeUnsupported": () =>
    "This provider has no plan mode, so plan mode was turned off for this conversation.",
  "run.attachmentMissing": (p) => `The attachment is gone: ${p.name ?? ""}`,
  "run.restoreFailed": (p) => `Could not restore the files to that turn: ${p.detail ?? ""}`,
  "run.filesRestored": (p) =>
    `Files restored: ${p.count ?? 0}, skipped: ${p.skipped ?? 0}. A snapshot from before the restore was kept; recover a file with: git restore --source=${p.backup ?? ""} -- <path>`,
  "run.speedFailed": (p) =>
    `The provider did not accept the speed "${p.speed ?? ""}"; continuing with its own setting: ${p.detail ?? ""}`,
  "run.ultracodeFailed": (p) =>
    `The provider did not switch Ultracode; continuing with its own setting: ${p.detail ?? ""}`,
  "run.agentInitiated": () =>
    "The provider kept working on its own (for example a goal or a background task).",
  "run.goalPaused": () => "The goal is paused. Resume or cancel it above the message box.",
  "run.goalCleared": () => "The goal was cancelled.",
  "run.goalStarted": (p) => `Goal started: ${p.objective ?? ""}`,
  "run.goalResumed": (p) => `Goal resumed: ${p.objective ?? ""}`,
  "run.goalPausedNamed": (p) => `Goal paused: ${p.objective ?? ""}`,
  "run.goalClearedNamed": (p) => `Goal cancelled: ${p.objective ?? ""}`,
  "run.goalStopFailed": () =>
    "The goal could not be stopped, so the provider may continue it after your next message. Send /goal clear to remove it.",
  "run.outputLimit": () => "The reply hit the model's output length limit and was cut off.",
  "run.requestLimit": () =>
    "The turn stopped because it reached the provider's limit on model requests per turn.",
  "run.retrying": (p) =>
    `The model request failed (${p.error ?? ""}); retrying in ${p.seconds ?? ""}s (attempt ${p.attempt ?? ""} of ${p.max ?? ""}).`,
  "run.retryingNow": (p) =>
    `The model request failed (${p.error ?? ""}); retrying (attempt ${p.attempt ?? ""} of ${p.max ?? ""}).`,
  "run.retrySucceeded": (p) =>
    `The model request failed (${p.error ?? ""}); it went through on retry ${p.attempt ?? ""}.`,
  "run.retryFailed": (p) =>
    `The model request failed (${p.error ?? ""}); automatic retries ran out (${p.attempt ?? ""} of ${p.max ?? ""}).`,
  "run.retryingUncapped": (p) =>
    `The model request failed (${p.error ?? ""}); retrying in ${p.seconds ?? ""}s (attempt ${p.attempt ?? ""}).`,
  "run.retryingUncappedNow": (p) =>
    `The model request failed (${p.error ?? ""}); retrying (attempt ${p.attempt ?? ""}).`,
  "run.retryFailedUncapped": (p) =>
    `The model request failed (${p.error ?? ""}); it still failed after ${p.attempt ?? ""} automatic retries.`,
  "run.agentNotice": (p) => p.text ?? "",
  "run.retryCancelled": (p) =>
    `The model request failed (${p.error ?? ""}); automatic retry was cancelled.`,
  "session.resumed": () => "Resumed the previous provider session.",
  "session.fresh": () =>
    "Started a new provider session; it does not remember the earlier conversation.",
  "session.handoff": () =>
    "Started a new provider session and handed it the earlier conversation as context.",
  "session.handoffDelta": () =>
    "Resumed the previous provider session and handed it the turns it missed as context.",
  "session.compacted": () =>
    "Started a new provider session from the compacted summary and the turns after it.",
  "session.planEntered": () => "The provider switched to plan mode.",
  "session.planExited": () => "The provider left plan mode and is carrying out the plan.",
  "session.planExitedMode": (p) =>
    `The provider left plan mode and is carrying out the plan; the permission mode is now "${p.mode ?? ""}".`,
  "project.missing": () => "The project no longer exists.",
  "storage.busy": () => "A conversation is running. Stop it before compacting the database.",
  "storage.badDirectory": (p) => `Not an existing directory on the server: ${p.path ?? ""}`,
  "storage.invalidBackup": (p) => `This is not a usable zulv backup: ${p.detail ?? ""}`,
  "storage.backupFailed": (p) => `Could not write the backup: ${p.detail ?? ""}`,
  "project.busy": () =>
    "Some threads in this project are still running or have queued messages; stop them first.",
  "project.notRemovable": () => '"No project" cannot be removed.',
  "git.busy": () =>
    "A conversation is running in this working directory. Stop it before switching branches.",
  "git.busyRestore": () =>
    "Another conversation is running in this working directory. Stop it before restoring files.",
  "project.iconInvalid": (p) =>
    `Not a usable icon (svg, png, ico, jpg or webp, up to 256 KB): ${p.path ?? ""}`,
  "directory.notFound": (p) => `Not a directory: ${p.path ?? ""}`,
  "directory.unreadable": (p) => `Cannot read the directory: ${p.path ?? ""}`,
  "terminal.openFailed": (p) => `Cannot open the terminal: ${p.detail ?? ""}`,
  "terminalResume.busy": () =>
    "This conversation is still running or has queued messages; wait or stop them first.",
  "terminalResume.noSession": () => "There is no session to resume yet; send a message here first.",
  "editor.notLocal": () =>
    "Apps can only be opened from a browser on the computer that runs the zulv server.",
  "editor.unavailable": (p) =>
    `This app is not installed on the server's computer: ${p.editor ?? ""}`,
  "editor.openFailed": (p) => `Could not open the app: ${p.detail ?? ""}`,
  "worktree.setupFailed": (p) =>
    `The worktree setup command failed; continuing anyway:\n${p.detail ?? ""}`,
  "title.generationFailed": (p) => `Could not generate a title: ${p.detail ?? ""}`,
  "plugin.notFound": (p) => `No plugin named "${p.name ?? ""}" is installed.`,
  "plugin.builtin": () => "The built-in zulv plugin cannot be changed or removed.",
  "plugin.previewExpired": () => "This preview has expired. Read the plugin again.",
  "plugin.invalid": (p) => `This is not a valid plugin: ${p.detail ?? ""}`,
  "plugin.sourceFailed": (p) => `Could not read the plugin source: ${p.detail ?? ""}`,
  "plugin.nameTaken": (p) => `The name "${p.name ?? ""}" is already used by another MCP server.`,
  "plugin.notManual": () => "Only MCP servers added in settings can be edited here.",
  "plugin.unknownServer": (p) => `This plugin has no MCP server named "${p.server ?? ""}".`,
  "plugin.promptDenied": (p) =>
    `A plugin hook (${p.plugin ?? ""}) blocked this message, so it was not sent: ${p.reason ?? ""}`,
  "plugin.hookFailed": (p) =>
    `The hook of the plugin ${p.plugin ?? ""} failed, and the plugin is set to block messages when that happens.`,
  "plugin.stopContinued": (p) =>
    `Plugin hooks (${p.plugins ?? ""}) asked the agent to keep going:\n${p.reasons ?? ""}`,
  "plugin.stopLimit": (p) =>
    `Plugin hooks asked the agent to keep going again, but zulv stops after ${p.limit ?? ""} continuations in a row.`,
  "plugin.stopQueued": () =>
    "Plugin hooks asked the agent to keep going, but a message you queued goes first.",
};

export const messageText = (ref: MessageRef): string => ENGLISH[ref.key](ref.params ?? {});

export const ref = (key: ServerMessageKey, params?: MessageParams): MessageRef =>
  params === undefined ? { key } : { key, params };
