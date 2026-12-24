import type { NotificationKind } from "./detector.ts";

/**
 * 通知的提示音由页面自己放(Web Audio 现合成,不带音频文件),不交给系统:
 * 系统通知带不带声音要看系统对这个应用的通知设置、专注模式,Chrome 在 macOS 上的网页通知通常干脆不响,
 * 用户只看到横幅听不到声音。自己放的话桌面版和网页版都一样,每种事件还能分得出来。
 */

/** 一个音:频率(Hz)、相对开始的时间和时长(秒)。 */
export interface ChimeNote {
  readonly frequency: number;
  readonly at: number;
  readonly duration: number;
}

/** 回复完成:上行的两个音;需要审批:同一个音响两下;失败:下行。音量都很轻。 */
export const CHIMES: Readonly<Record<NotificationKind, ReadonlyArray<ChimeNote>>> = {
  completed: [
    { frequency: 659.25, at: 0, duration: 0.22 },
    { frequency: 987.77, at: 0.11, duration: 0.42 },
  ],
  approval: [
    { frequency: 880, at: 0, duration: 0.18 },
    { frequency: 880, at: 0.2, duration: 0.3 },
  ],
  failed: [
    { frequency: 587.33, at: 0, duration: 0.22 },
    { frequency: 392, at: 0.14, duration: 0.42 },
  ],
};

const PEAK_GAIN = 0.12;
const ATTACK_S = 0.012;

/** 这个模块用到的那部分 `AudioContext`,方便测试时换成假的。 */
export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  createOscillator(): {
    type: string;
    frequency: { setValueAtTime(value: number, at: number): unknown };
    connect(target: unknown): unknown;
    start(at: number): void;
    stop(at: number): void;
  };
  createGain(): {
    gain: {
      setValueAtTime(value: number, at: number): unknown;
      linearRampToValueAtTime(value: number, at: number): unknown;
      exponentialRampToValueAtTime(value: number, at: number): unknown;
    };
    connect(target: unknown): unknown;
  };
}

export type PlayChime = (kind: NotificationKind) => void;

/**
 * 造一个放提示音的函数。`AudioContext` 第一次要放时才建,放完就挂起(不一直占着音频设备),下次再恢复。
 * 浏览器只在页面被用户操作过之后才让它出声(发消息总要先操作),`resume()` 被拒就这一次不响,不抛错。
 */
export function createChimePlayer(
  createContext: () => AudioContextLike | null,
  timers: {
    readonly setTimeout: (run: () => void, ms: number) => unknown;
    readonly clearTimeout: (handle: unknown) => void;
  } = {
    setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): PlayChime {
  let context: AudioContextLike | null = null;
  let idle: unknown = null;
  const schedule = (ctx: AudioContextLike, notes: ReadonlyArray<ChimeNote>) => {
    const start = ctx.currentTime + 0.01;
    let last = 0;
    for (const note of notes) {
      const at = start + note.at;
      const end = at + note.duration;
      last = Math.max(last, note.at + note.duration);
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(note.frequency, at);
      // 起音很快、指数衰减,听起来像敲了一下,不是持续的蜂鸣
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(PEAK_GAIN, at + ATTACK_S);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(at);
      oscillator.stop(end + 0.02);
    }
    if (idle !== null) timers.clearTimeout(idle);
    idle = timers.setTimeout(
      () => {
        idle = null;
        void ctx.suspend().catch(() => {});
      },
      Math.ceil(last * 1000) + 500,
    );
  };
  return (kind) => {
    try {
      context ??= createContext();
      const ctx = context;
      if (ctx === null) return;
      if (ctx.state === "suspended")
        void ctx.resume().then(
          () => schedule(ctx, CHIMES[kind]),
          () => {},
        );
      else schedule(ctx, CHIMES[kind]);
    } catch {
      // 放不出来就算了,通知本身照常
    }
  };
}

/** 浏览器(含桌面版)里的提示音;没有 Web Audio 时是 undefined(交给系统通知自己的声音)。 */
export function browserChimePlayer(): PlayChime | undefined {
  if (typeof window === "undefined") return undefined;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (Ctor === undefined) return undefined;
  return createChimePlayer(() => {
    try {
      return new Ctor() as unknown as AudioContextLike;
    } catch {
      return null;
    }
  });
}
