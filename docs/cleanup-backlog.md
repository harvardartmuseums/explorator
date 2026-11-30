# Cleanup backlog

Found during the November 2026 cleanup and deliberately left alone. That pass was
scoped to dead code, retiring the staging scaffolding, and repo hygiene — no
refactoring, and no changes outside `objects/` and `images/` beyond removing unused
identifiers. Everything below is real but out of that scope.

Nothing here is urgent. The ordering is roughly by how much trouble it is likely to
cause.

## Correctness

**Implicit globals in `exhibitions/routes/index.js`.** `objects`, `articles` and
`events` are assigned without declaration inside the `/:id` handler (lines ~171–179)
and again in `/:id/timeline` (~190–191). On a module in non-strict mode these become
properties of `global`, so two concurrent requests for different exhibitions can read
each other's data. This is the one item here worth treating as a bug.

**`images/views/image-details.hbs`** renders an `{{#if image.descriptions}}`
"Synthesized description" block that `images/routes/index.js` never populates. Dead
markup, but it reads like a feature that broke.

**`core/` and `color/` use plain `express.Router()`** while the other eight modules use
`express-promise-router`. Neither has async handlers today, so a rejected promise has
nothing to escape from — but the next async handler added to either one will fail
silently.

**`data/app.js`** sets a views path and view engine for a `data/views` directory that
does not exist. The module is JSON-only.

## Duplication

None of this is broken; it is all copy-paste that will drift.

| What | Where |
| --- | --- |
| `esc()`, byte-identical | `object-search.hbs`, `object-find.hbs`, `object-hooks.hbs`, `object-hook-fan.hbs` |
| `sanitizeEm()` | `object-search.hbs`, `object-find.hbs` |
| "first artist from `people[]`" — **two different algorithms** | `objects/routes/index.js` ×3 (lodash chain, honours `displayorder`); `object-search.hbs`, `object-find.hbs` (`_.find` with a `people[0]` fallback, ignores `displayorder`) |
| Colour scaling / gradient builder, including the same `// a stupid hack` comment | `objects/routes/index.js` (`processColors`), `objects/app.js` (`makeGradient`), `exhibitions/routes/index.js`, `magic/helpers/object-helper.js` |
| The hex→RGB regex | the three above plus `color/views/spectrum.hbs` |
| paginationjs setup, same seven options | `images/views/browse.hbs`, `people/views/people-index.hbs`, `exhibitions/views/browse.hbs`, `objects/views/object-browse.hbs`, plus three divergent variants |
| `decorate()` — same name, three different bodies | `object-search.hbs`, `object-find.hbs`, `object-hooks.hbs` |
| IIIF URL suffixes hardcoded, 14 distinct sizes | across views and routes; no shared builder |
| TimelineJS event builders | `exhibitions/routes/index.js`, `objects/routes/index.js` |
| Client-side hbs helpers `imageURL` / `imageURLMedium` / `colorPercentToWidth` | `piene-colors.hbs`, `piene-histogram.hbs` |
| Module `app.js` boilerplate | 11 near-identical files |

**No Handlebars partials are registered anywhere.** `registerPartial` is called zero
times, which is why the footer exists in 14 copies across three different wordings,
with 16 views carrying no footer at all. A `core/views/partials/footer.hbs` would
collapse all of it.

## Stale data and hardcoded values

- `sketchbooks/public/data/images.js` — 5.7 MB of frozen JSON on one line, shipped to
  the browser by `piene-histogram.hbs`.
- `sketchbooks/views/piene-images.hbs` — 1,992 lines, of which ~1,945 are hand-written
  rows with frozen `ids.lib.harvard.edu` image IDs. No data binding.
- `sketchbooks/views/piene-image-stack.hbs` — hardcoded ID range `772571`–`772688`.
- `exhibitions/views/timeline.hbs` — the year slider is capped at 2023 in three places.
- `magic/routes/index.js` — gallery `1220` hardcoded.

## Reachability

`/books/piene/histogram`, `/books/piene/images` and `/books/piene/stacks` are routed and
rendered but linked from nowhere. `sketchbooks/views/index.hbs` offers only
`/books/piene/colors` and `/books/archives/scrapbooks`.

`sketchbooks` is mounted at both `/sketchbooks` and `/books`; only `/books` is linked.

`core/app.js` serves `core/public` at the root before mounting the routers, so
`/images/ajax-loader.gif` is a file while `/images/1350744` is a route. It works, but
the two share a namespace by accident.

## Front end

- **D3 v4, v5 and v7 are all in use** — v4 in `color/views/spectrum.hbs`, v5 in
  `buildings/views/graphs.hbs` (which then layers seven standalone `d3-*@3/4` modules on
  top), v7 in the four newer pages.
- `core/views/layout.hbs` loads Alpine.js and TypeIt on **every** page. Alpine has four
  consumers; TypeIt has one.
- One CDN tag carries an SRI `integrity` attribute; the other 24 do not.
- `sketchbooks/views/archives-scrapbooks-details-page.hbs` pins OpenSeadragon and
  Annotorious to `@latest`.
- Four rendering approaches coexist: server-side hbs, client-side Handlebars with
  paginationjs, Alpine `x-data`, and raw jQuery DOM building.

## Dependencies and tooling

`express 4.14.1`, `body-parser 1.15.2`, `morgan 1.7.0`, `debug 2.2.0`,
`cookie-parser 1.4.3`, `dotenv 8.2.0`, `hbs 4.0.1` are the original 2017
express-generator pins, never touched, while `@langchain/*` and `nodemon` are current.
`express ~4.14` is the reason `body-parser` is still a direct dependency —
`express.json()` arrived in 4.16.

`handlebars-helpers` pulls a large transitive tree for three helpers actually used:
`{{length}}`, `{{date}}`, `{{markdown}}`.

`@langchain/aws`, `@langchain/core` and `@langchain/openai` load unconditionally at the
top of `magic/helpers/ai-writer.js` even though the feature is off by default.

Missing entirely: tests, a linter, CI, `.nvmrc`, `LICENSE`.

## Caching

`apicache` covers `/data` (12h) and one exhibitions route (20h). Everything else is
uncached except hand-rolled in-process caches: `hookIndexCache` in
`objects/routes/index.js` holds every hooked object for the life of the process — about
300 MB resident per its own comment, growing with the hook set — plus
`classificationBaseline`, `hookListCache`, and an unbounded never-evicted `cache = {}`
in `magic/helpers/object-helper.js`.
