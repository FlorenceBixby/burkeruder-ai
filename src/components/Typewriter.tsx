import { useEffect, useState, useSyncExternalStore } from "react";
import { reducedMotion } from "@/lib/motion";

const never = () => () => {};

export default function Typewriter({ texts, speed = 60 }: { texts: string[]; speed?: number }) {
  const [displayed, setDisplayed] = useState("");
  const [idx, setIdx] = useState(0);
  const [charIdx, setCharIdx] = useState(0);
  const [deleting, setDeleting] = useState(false);
  // Asking for less motion shows everything at once. The built page can't know that, so the
  // first render matches it and the next one has the words.
  const still = useSyncExternalStore(never, () => reducedMotion, () => false);

  useEffect(() => {
    if (reducedMotion) return;
    const current = texts[idx];
    if (!deleting && charIdx < current.length) {
      const t = setTimeout(() => {
        setDisplayed(current.slice(0, charIdx + 1));
        setCharIdx((c) => c + 1);
      }, speed);
      return () => clearTimeout(t);
    } else if (!deleting && charIdx === current.length) {
      const t = setTimeout(() => setDeleting(true), 2000);
      return () => clearTimeout(t);
    } else if (deleting && charIdx > 0) {
      const t = setTimeout(() => {
        setDisplayed(current.slice(0, charIdx - 1));
        setCharIdx((c) => c - 1);
        // Nothing left to delete: on to the next one.
        if (charIdx === 1) {
          setDeleting(false);
          setIdx((i) => (i + 1) % texts.length);
        }
      }, speed / 2);
      return () => clearTimeout(t);
    }
  }, [charIdx, deleting, idx, texts, speed]);

  return (
    <span className="typewriter-cursor" style={{ color: "var(--seafoam-text)" }}>
      {still ? texts.join(" · ") : displayed}
    </span>
  );
}
