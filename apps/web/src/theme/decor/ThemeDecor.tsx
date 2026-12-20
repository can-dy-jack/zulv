import { useTheme } from "../index.ts";
import { useDecor } from "./controller.ts";
import { DecorSlot } from "./DecorSlot.tsx";
import { ParticleCanvas } from "./ParticleCanvas.tsx";

/** 整窗的装饰层(粒子 + 窗口顶边/边角摆件),挂在应用根上一次;和主题无关,没选装饰时什么都不渲染。 */
export function ThemeDecor() {
  const decor = useDecor();
  const scheme = useTheme().resolved.colorScheme;
  if (decor === undefined) return null;
  return (
    <>
      {decor.particles !== undefined && <ParticleCanvas decor={decor.particles} scheme={scheme} />}
      <DecorSlot slot="window-top" />
      <DecorSlot slot="window-top-right" />
      <DecorSlot slot="window-side-right" />
      <DecorSlot slot="window-bottom-right" />
    </>
  );
}
