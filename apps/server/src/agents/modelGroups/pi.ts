import { providerModelGroup } from "./providerNames.ts";
import type { ModelRule } from "./rule.ts";

export const piModelGroup = (modelId: string): string | undefined => providerModelGroup(modelId);

export const piRule: ModelRule = {
  matches: (agent) => agent.kind === "pi",
  groupOf: (model) => piModelGroup(model.id),
};
