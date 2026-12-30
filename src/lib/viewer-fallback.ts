/** When the viewer's copy of a picture fails to load, show the original in its place. */
export function showOriginal(img: Pick<HTMLImageElement, "hasAttribute" | "removeAttribute" | "src">, original: string): void {
  // Once: without its list of copies the picture already is the original.
  if (!img.hasAttribute("srcset")) return;
  img.removeAttribute("srcset");
  img.removeAttribute("sizes");
  img.src = original;
}
