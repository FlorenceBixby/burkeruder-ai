import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

/** Whether the element is on the screen of a tab that is being looked at. */
export function useInSight(ref: RefObject<Element | null>) {
  const [inSight, setInSight] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let onScreen = true;
    const tell = () => setInSight(onScreen && !document.hidden);
    const observer = new IntersectionObserver((entries) => {
      // Fast scrolling can bring several reports at once; the last one is how things are now.
      onScreen = entries.at(-1)!.isIntersecting;
      tell();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", tell);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", tell);
    };
  }, [ref]);
  return inSight;
}

/** Holds things that move all the time: they stop while they can't be seen. */
export default function Loops({ children, ...rest }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const inSight = useInSight(ref);
  return <div ref={ref} data-paused={inSight ? undefined : ""} {...rest}>{children}</div>;
}
