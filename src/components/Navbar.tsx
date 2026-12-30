import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "@/lib/motion";
import { useTheme } from "./ThemeProvider";
import { afterCurtain } from "./CurtainReveal";

function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const [spinning, setSpinning] = useState(false);

  const handleClick = () => {
    setSpinning(true);
    toggle();
    setTimeout(() => setSpinning(false), 500);
  };

  return (
    <button
      onClick={handleClick}
      aria-label="Toggle theme"
      style={{
        background: "none",
        border: "2px solid var(--border)",
        borderRadius: "50%",
        width: "36px",
        height: "36px",
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "1.1rem",
        transition: "border-color 0.3s",
        color: "var(--fg)",
        flexShrink: 0,
      }}
      className={spinning ? "spin-once" : ""}
    >
      {theme === "light" ? "☀️" : "🌙"}
    </button>
  );
}

const links = [
  { href: "/", label: "Home" },
  { href: "/projects/", label: "Projects" },
  { href: "/agents/", label: "Agents" },
  { href: "/photos/", label: "Photos" },
  { href: "/books/", label: "Books" },
  { href: "/log/", label: "The Log" },
  { href: "/crew/", label: "Join the Crew" },
  { href: "/updates/", label: "Updates" },
];

const trim = (p: string) => p.replace(/(.)\/$/, "$1");

export default function Navbar({ pathname: current }: { pathname: string }) {
  const pathname = trim(current);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [menuOpen]);

  return (
    <>
      <motion.nav
        initial={{ y: -60, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={afterCurtain({ duration: 0.6, delay: 1.4, ease: "easeOut" as const })}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1000,
          background: "var(--bg)",
          borderBottom: "2px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "12px 24px",
          backdropFilter: "blur(8px)",
        }}
      >
        <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "3px", background: "var(--red-zissou)" }} />

        <a href="/" style={{ textDecoration: "none" }}>
          <span style={{
            fontFamily: "Georgia, serif",
            fontStyle: "italic",
            fontSize: "1.1rem",
            color: "var(--fg)",
            letterSpacing: "0.05em",
          }}>
            B. Ruder
          </span>
        </a>

        {/* Desktop links */}
        <div className="nav-links-desktop" style={{ display: "flex", alignItems: "center", gap: "28px" }}>
          {links.map(({ href, label }) => (
            <a key={href} href={href} aria-current={trim(href) === pathname ? "page" : undefined} style={{ textDecoration: "none" }}>
              <span style={{
                fontSize: "0.72rem",
                letterSpacing: "0.18em",
                textTransform: "uppercase",
                color: trim(href) === pathname ? "var(--accent-text)" : "var(--fg)",
                borderBottom: trim(href) === pathname ? "2px solid var(--accent)" : "2px solid transparent",
                paddingBottom: "2px",
                transition: "color 0.2s, border-color 0.2s",
                fontWeight: trim(href) === pathname ? "700" : "400",
                whiteSpace: "nowrap",
              }}>
                {label}
              </span>
            </a>
          ))}
          <ThemeToggle />
        </div>

        {/* Mobile: theme + hamburger */}
        <div className="nav-mobile-controls" style={{ display: "none", alignItems: "center", gap: "12px" }}>
          <ThemeToggle />
          <button
            ref={menuButton}
            onClick={() => setMenuOpen(!menuOpen)}
            aria-label="Toggle menu"
            aria-expanded={menuOpen}
            style={{
              background: "none",
              border: "2px solid var(--border)",
              width: "36px",
              height: "36px",
              cursor: "pointer",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "5px",
              padding: "0",
            }}
          >
            <span style={{ display: "block", width: "16px", height: "2px", background: "var(--fg)", transition: "all 0.2s", transform: menuOpen ? "rotate(45deg) translate(5px, 5px)" : "none" }} />
            <span style={{ display: "block", width: "16px", height: "2px", background: "var(--fg)", transition: "all 0.2s", opacity: menuOpen ? 0 : 1 }} />
            <span style={{ display: "block", width: "16px", height: "2px", background: "var(--fg)", transition: "all 0.2s", transform: menuOpen ? "rotate(-45deg) translate(5px, -5px)" : "none" }} />
          </button>
        </div>
      </motion.nav>

      {/* Mobile dropdown */}
      <AnimatePresence>
        {menuOpen && (
          <motion.div
            key="mobile-menu"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="nav-mobile-menu"
            style={{
              display: "none",
              position: "fixed",
              top: "65px",
              left: 0,
              right: 0,
              zIndex: 999,
              background: "var(--bg)",
              borderBottom: "2px solid var(--border)",
              flexDirection: "column",
            }}
          >
            {links.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                aria-current={trim(href) === pathname ? "page" : undefined}
                onClick={() => setMenuOpen(false)}
                style={{ textDecoration: "none" }}
              >
                <div style={{
                  padding: "14px 24px",
                  borderBottom: "1px solid var(--border)",
                  fontFamily: "Courier New, monospace",
                  fontSize: "0.72rem",
                  letterSpacing: "0.2em",
                  textTransform: "uppercase",
                  color: trim(href) === pathname ? "var(--accent-text)" : "var(--fg)",
                  fontWeight: trim(href) === pathname ? "700" : "400",
                  background: trim(href) === pathname ? "var(--card-bg)" : "transparent",
                }}>
                  {trim(href) === pathname ? "→ " : ""}{label}
                </div>
              </a>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
