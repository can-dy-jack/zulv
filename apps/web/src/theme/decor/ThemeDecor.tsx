import { useTheme } from "../index.ts";
import { DecorSlot } from "./DecorSlot.tsx";
import { ParticleCanvas } from "./ParticleCanvas.tsx";

/** 整窗的主题装饰层(粒子 + 窗口顶边的摆件),挂在应用根上一次;主题没声明装饰时什么都不渲染。 */
export function ThemeDecor() {
  const decor = useTheme().resolved.decor;
  if (decor === undefined) return null;
  return (
    <>
      {decor.particles !== undefined && <ParticleCanvas decor={decor.particles} />}
      <DecorSlot slot="window-top" />
    </>
  );
}
