// framer-motion, except that nothing moves for visitors who ask their device for less motion.
// Import from here, not from "framer-motion", so that is settled before anything renders.
import { MotionGlobalConfig } from "framer-motion";

export const reducedMotion =
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

if (reducedMotion) MotionGlobalConfig.skipAnimations = true;

export * from "framer-motion";
