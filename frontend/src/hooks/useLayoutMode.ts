import { useEffect, useState } from "react";

export type LayoutMode = "landscape" | "portrait";

export const PORTRAIT_MEDIA_QUERY =
  "(max-width: 767px), (max-width: 900px) and (orientation: portrait)";

function readMatchesPortrait(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(PORTRAIT_MEDIA_QUERY).matches;
}

/**
 * Subscribe to the responsive shell media query (`landscape` vs `portrait`).
 * Defaults to `"landscape"` when `window.matchMedia` is unavailable (SSR / jsdom).
 */
export function useLayoutMode(): LayoutMode {
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    readMatchesPortrait() ? "portrait" : "landscape",
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      setLayoutMode("landscape");
      return;
    }

    const mediaQueryList = window.matchMedia(PORTRAIT_MEDIA_QUERY);
    const syncLayoutMode = (matches: boolean) => {
      setLayoutMode(matches ? "portrait" : "landscape");
    };

    syncLayoutMode(mediaQueryList.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      syncLayoutMode(event.matches);
    };

    if (typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", handleChange);
      return () => {
        mediaQueryList.removeEventListener("change", handleChange);
      };
    }

    // Legacy Safari MediaQueryList listener fallback
    if (typeof mediaQueryList.addListener === "function") {
      mediaQueryList.addListener(handleChange);
      return () => {
        mediaQueryList.removeListener(handleChange);
      };
    }

    return undefined;
  }, []);

  return layoutMode;
}
