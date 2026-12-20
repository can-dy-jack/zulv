import type { ThemeDefinition } from "./tokens.ts";
import { zulvDark } from "./presets/zulv-dark.ts";
import { zulvLight } from "./presets/zulv-light.ts";
import { catppuccinMocha } from "./presets/catppuccin-mocha.ts";
import { catppuccinLatte } from "./presets/catppuccin-latte.ts";
import { tokyoNight } from "./presets/tokyo-night.ts";
import { githubDark } from "./presets/github-dark.ts";
import { githubLight } from "./presets/github-light.ts";
import { solarizedDark } from "./presets/solarized-dark.ts";
import { solarizedLight } from "./presets/solarized-light.ts";
import { retroTerminal } from "./presets/retro-terminal.ts";
import { swiss } from "./presets/swiss.ts";
import { editorial } from "./presets/editorial.ts";
import { clay } from "./presets/clay.ts";
import { nord } from "./presets/nord.ts";
import { everforest } from "./presets/everforest.ts";
import { gruvbox } from "./presets/gruvbox.ts";
import { rosePineDawn } from "./presets/rose-pine-dawn.ts";
import { inkWashDark } from "./presets/ink-wash-dark.ts";
import { inkWashLight } from "./presets/ink-wash-light.ts";

export { zulvDark, zulvLight };

/** 内置主题。新增主题:在 presets/ 下加一个文件,再登记到这里。顺序即设置里的显示顺序。 */
export const BUILTIN_THEMES: readonly ThemeDefinition[] = [
  zulvDark,
  zulvLight,
  catppuccinMocha,
  tokyoNight,
  githubDark,
  solarizedDark,
  nord,
  everforest,
  gruvbox,
  inkWashDark,
  retroTerminal,
  catppuccinLatte,
  githubLight,
  solarizedLight,
  rosePineDawn,
  inkWashLight,
  swiss,
  editorial,
  clay,
];

export const DEFAULT_LIGHT_THEME = zulvLight.id;
export const DEFAULT_DARK_THEME = zulvDark.id;
