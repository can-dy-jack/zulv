import { describe, expect, it } from "vite-plus/test";
import { findSkill, skillToolDescription, type SkillEntry } from "./skillTool.ts";

const skill = (plugin: string, name: string, description = `${name} things`): SkillEntry => ({
  id: `${plugin}:${name}`,
  plugin,
  name,
  description,
  dir: `/store/${plugin}/skills/${name}`,
});

describe("skill tool", () => {
  it("lists skills by name, and by plugin:name when two plugins share one", () => {
    const text = skillToolDescription([
      skill("a", "review"),
      skill("b", "review"),
      skill("a", "deploy"),
    ]);
    expect(text).toContain("- a:review: review things");
    expect(text).toContain("- b:review: review things");
    expect(text).toContain("- deploy: deploy things");
  });

  it("caps long descriptions and long lists", () => {
    const many = Array.from({ length: 105 }, (_, index) =>
      skill("p", `s${index}`, "x".repeat(400)),
    );
    const text = skillToolDescription(many);
    expect(text).toContain(`- s0: ${"x".repeat(300)}…`);
    expect(text).toContain("(and 5 more;");
  });

  it("finds a skill by unique name or by its full id", () => {
    const skills = [skill("a", "review"), skill("b", "review"), skill("a", "deploy")];
    expect(findSkill(skills, "deploy")).toEqual(skills[2]);
    expect(findSkill(skills, "/deploy")).toEqual(skills[2]);
    expect(findSkill(skills, "review")).toBe("ambiguous");
    expect(findSkill(skills, "b:review")).toEqual(skills[1]);
    expect(findSkill(skills, "missing")).toBeNull();
  });
});
