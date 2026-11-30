# Explorator

A collection of small R&D explorations built on the [Harvard Art Museums API](https://hvrd.art/api).

## Requirements

* Node 22.x (pinned in `package.json`)
* A [Harvard Art Museums API key](http://www.harvardartmuseums.org/collections/api)

## Setup

1. Run `npm install` to install the required packages.

2. Set environment variables.

    + Production: set `apikey` as a system environment variable.
    + Development: copy `.env-sample` to `.env` and fill it in.

    | Variable | Needed for |
    | --- | --- |
    | `apikey` | everything |
    | `apikey_owner` | `/exhibitions/know-your-exhibition` and `/books/archives/*`. These fail silently without it. |
    | `CROSSTALK_USE_AI_SERVICE` | set to `true` to let `/magic/crosstalk` call a language model. Off by default. |
    | `AZURE_OPENAI_*`, `BEDROCK_AWS_*` | only read when `CROSSTALK_USE_AI_SERVICE=true` |

3. Run `npm start`, or `npm run debug` to run under nodemon.

4. View http://localhost:3000 in your browser.

## Layout

`core/` is the entry point: `core/bin/www` loads `core/app.js`, which mounts each
feature area as its own small Express app. Every other top-level directory is one
of those areas, with its own `routes/` and `views/`, rendered through the single
shared layout at `core/views/layout.hbs`.

`data/` is the exception: it has no views. It is a cached JSON proxy at `/data/:endpoint`
that the client-side pages call, so the API key stays on the server.

## Known gaps

`/objects/find` and `/objects/search` drive a `search` entry point on `/object` that is
not deployed on production or staging. It lives on the unmerged `search-controls` branch
of `collection-api`. Both pages are reachable by URL but are not linked from `/objects`,
and they will stay dark until that branch ships.
