import { lazy, Suspense } from "react";
import { useGallery } from "./galleryStore.ts";

// 查看器(缩放、手势、缩略图条)第一次点开图片时才加载。
const GalleryViewer = lazy(() => import("./GalleryViewer.tsx"));

/** 挂在应用根上,订阅画廊状态,有图片要看时才渲染查看器。 */
export function GalleryHost() {
  const state = useGallery();
  return state === null ? null : (
    <Suspense fallback={null}>
      <GalleryViewer state={state} />
    </Suspense>
  );
}
