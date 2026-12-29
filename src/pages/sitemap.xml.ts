/// <reference types="astro/client" />
// Every page a visitor can reach: the files in this folder, plus one page per album.
import type { APIRoute } from "astro";
import { albums } from "../lib/photos";

const HIDDEN = ["/404/", "/admin/"];

export const GET: APIRoute = ({ site }) => {
  const pages = Object.keys(import.meta.glob("./**/*.astro"))
    .filter((file) => !file.includes("["))
    .map((file) => file.slice(1).replace(/(index)?\.astro$/, "/").replace(/\/+$/, "/"))
    .concat(albums.map((album) => `/photos/${album.id}/`))
    .filter((path) => !HIDDEN.includes(path))
    .sort();
  const urls = pages.map((path) => `  <url><loc>${new URL(path, site).href}</loc></url>`).join("\n");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { "Content-Type": "application/xml" } },
  );
};
