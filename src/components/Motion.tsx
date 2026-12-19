// GSAP set up once for the app, and the page entrance built on it. Every animation runs inside
// useGSAP, so it is reverted when its component unmounts, and inside a reduced-motion media
// query, so people who ask for less motion get none.
import { useRef, type ReactNode } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

gsap.registerPlugin(useGSAP);

export const MOTION_OK = "(prefers-reduced-motion: no-preference)";
export { gsap, useGSAP };

/**
 * A page arriving: its top-level blocks (header, panels, tables) rise in one after another.
 * Rendered inside Suspense, so it runs once the page's code has loaded and its content exists.
 * Keyed on the route by the caller: a new click unmounts this one, which reverts its tweens,
 * so a quick second click never waits for the first.
 */
export function PageEnter({ children, full }: { children: ReactNode; full?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        const el = root.current;
        if (!el) return;
        // Edge-to-edge pages (files, terminal) fade as one; others stagger their first blocks.
        const page = el.firstElementChild;
        const blocks = full || !page ? [el] : Array.from(page.children).slice(0, 8);
        gsap.from(blocks, { autoAlpha: 0, y: full ? 0 : 6, duration: 0.28, stagger: 0.035, ease: "power2.out", clearProps: "opacity,visibility,transform" });
      });
    },
    { scope: root },
  );
  return (
    <div ref={root} className={full ? "h-full" : undefined}>
      {children}
    </div>
  );
}
