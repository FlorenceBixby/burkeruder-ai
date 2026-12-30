# burkeruder.ai

A static [Astro](https://astro.build) site with React islands, hosted on Cloudflare Pages.

- `src/pages/` routes, `src/views/` page content, `src/components/` shared pieces
- `functions/` the API (Pages Functions, D1, R2)
- `reunion-site/` the Worker behind reunion.burkeruder.ai
- `workers/backup/` the nightly copy of the database and photos ([docs/RESTORE.md](docs/RESTORE.md))

```bash
npm ci
npm run dev
npm test
npm run build   # writes out/
```

## Releases

Merging to `main` releases the site, while the repository variable `RELEASES` is `on`:

1. CI checks the commit and builds the pages with a stamp: the commit, the run and the attempt (`<meta name="x-deploy-sha">`).
2. The release job publishes that same build, waits until the live pages show the new stamp, and reads the main pages, each against the content policy it came with, and `/api/count`.
3. If that fails, it puts the previous deployment back and the run turns red. If only something added to the live pages after the build doesn't fit the content policy, the run turns red and the release stays.
4. The reunion page follows, when the live one isn't from the last commit that changed it, or doesn't answer.

Database changes are never part of a release: run migrations by hand, and make them work with the code on both sides.

**What is live?**

```bash
curl -s https://burkeruder.ai/ | grep -o 'x-deploy-sha" content="[^"]*'
curl -sI https://reunion.burkeruder.ai/ | grep -i x-deploy-sha
```

**Put a release back by hand:** the reunion page first, then the site, because the page calls the site's API. For the site, in the Cloudflare dashboard open Workers & Pages, then `burkeruder-ai`, Deployments, and choose "Rollback" on the deployment you want. For the reunion page, run `npx wrangler rollback --name reunion-gazette`. Then revert the commit on `main`, or the next release brings it back.

**Only report what the content policy would block, instead of blocking it:** in `public/_headers`, rename the second `Content-Security-Policy` to `Content-Security-Policy-Report-Only` and merge; until that is live, roll the site back as above.

**Pause releases:** set `RELEASES` to `off`.
