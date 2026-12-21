// The parts that stay on screen across page changes: theme, curtain, navbar, easter egg.
import { ThemeProvider } from "./ThemeProvider";
import Navbar from "./Navbar";
import CurtainReveal from "./CurtainReveal";
import ZissouEasterEgg from "./ZissouEasterEgg";

export default function Chrome({ pathname }: { pathname: string }) {
  return (
    <ThemeProvider>
      <CurtainReveal />
      <Navbar pathname={pathname} />
      <ZissouEasterEgg />
    </ThemeProvider>
  );
}
