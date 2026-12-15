import { describe, expect, it } from "vite-plus/test";
import {
  agentBusyOf,
  autonomousOnAutoEnd,
  autonomousOnBusy,
  autonomousOnPromptEnd,
  autonomousOnPromptStart,
  freshAutonomous,
  type AutonomousState,
} from "./acpAutonomous.ts";

const status = (type: string) => ({
  sessionUpdate: "session_info_update",
  _meta: { codex: { threadStatus: { type, activeFlags: [] } } },
});

describe("agentBusyOf", () => {
  it("认 codex 的 threadStatus:active 是忙,idle / notLoaded / systemError 是闲", () => {
    expect(agentBusyOf(status("active"))).toBe(true);
    expect(agentBusyOf(status("idle"))).toBe(false);
    expect(agentBusyOf(status("notLoaded"))).toBe(false);
    expect(agentBusyOf(status("systemError"))).toBe(false);
  });

  it("别的更新、没有状态、不认识的状态都是 null", () => {
    expect(agentBusyOf({ sessionUpdate: "session_info_update", title: "x" } as never)).toBeNull();
    expect(
      agentBusyOf({ sessionUpdate: "usage_update", _meta: status("active")._meta }),
    ).toBeNull();
    expect(agentBusyOf(status("whatever"))).toBeNull();
    expect(agentBusyOf({ sessionUpdate: "session_info_update", _meta: null })).toBeNull();
  });
});

describe("autonomous turns state machine", () => {
  const busy = (state: AutonomousState, value: boolean) => autonomousOnBusy(state, value);

  it("没有 prompt 时来 active:开自发回合;再来 active 是继续,idle 是倒计时", () => {
    const started = busy(freshAutonomous(), true);
    expect(started.action).toBe("start");
    expect(started.state.auto).toBe(true);
    expect(busy(started.state, true).action).toBe("resume");
    expect(busy(started.state, false).action).toBe("settle");
    expect(autonomousOnAutoEnd(started.state).auto).toBe(false);
  });

  it("普通 prompt:自己的 active / idle 都不开自发回合", () => {
    let state = autonomousOnPromptStart(freshAutonomous());
    expect(busy(state, true).action).toBeNull();
    state = busy(state, false).state;
    expect(autonomousOnPromptEnd(state)).toEqual(freshAutonomous());
  });

  it("顺序一:idle → prompt 响应 → active(codex 实测的顺序):响应之后的 active 开自发回合", () => {
    let state = autonomousOnPromptStart(freshAutonomous());
    state = busy(busy(state, true).state, false).state;
    state = autonomousOnPromptEnd(state);
    expect(busy(state, true).action).toBe("start");
  });

  it("顺序二:idle → active → prompt 响应:active 一到就交接,不等响应", () => {
    let state = autonomousOnPromptStart(freshAutonomous());
    state = busy(busy(state, true).state, false).state;
    const next = busy(state, true);
    expect(next.action).toBe("handoff");
    expect(next.state).toEqual({ prompt: false, auto: true, idleSeen: false });
    // 迟到的响应不会把 auto 弄丢
    expect(autonomousOnPromptEnd(next.state).auto).toBe(true);
    expect(busy(autonomousOnPromptEnd(next.state), true).action).toBe("resume");
  });

  it("prompt 响应之后迟到的 idle 不做事", () => {
    const end = autonomousOnPromptEnd(autonomousOnPromptStart(freshAutonomous()));
    expect(busy(end, false)).toEqual({ state: end, action: null });
  });
});
