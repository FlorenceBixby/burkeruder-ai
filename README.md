# burkeruder.ai

A static [Astro](https://astro.build) site with React islands, hosted on Cloudflare Pages.

- `src/pages/` routes, `src/views/` page content, `src/components/` shared pieces
- `functions/` the API (Pages Functions, D1, R2)

```bash
npm ci
npm run dev
npm test
npm run build   # writes out/
```

Deploy from a clean `main`:

```bash
npx wrangler pages deploy out --project-name burkeruder-ai
```
