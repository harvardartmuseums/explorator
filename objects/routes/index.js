var router = require("express-promise-router")();
const ham  = require('@harvardartmuseums/ham');
const _ = require('lodash');

const {redactApiKey} = require('../../core/helpers/api-key');

let HAM = new ham(process.env.apikey);

const API_BASE_URL = 'https://api.harvardartmuseums.org';

/* The `search` entry point that /objects/search and /objects/find drive is not
   deployed anywhere right now -- neither host lists a search block on the objects
   endpoint, and /object?search=... is silently ignored. It lives on the unmerged
   `search-controls` branch of collection-api. The constant stays pointed at staging
   because that is where it will land first. */
const STAGING_BASE_URL = 'https://staging.api.harvardartmuseums.org';

/* Labels for the signals /object/:id/similar reports: visual, plus the three
   discovery hook types. All four are matches on text, not on pixels -- `visual` runs
   on an AI's description of what the image shows, the other three on the object's
   hooks -- so an object can be reached by what it depicts or by any of the three ways
   its hooks describe it. (`semantic` and `color` are the image endpoint's signals, not
   these; this `visual` is the counterpart of that `semantic`.) The endpoint is free to
   add more, so read whatever groups come back rather than assuming a fixed set. */
const SIMILARITY_LABELS = {
  visual: {label: 'Visual', description: 'Objects that depict something similar'},
  concrete: {label: 'Concrete', description: 'Objects with a similar thing to see'},
  interpretive: {label: 'Interpretive', description: 'Objects that feel or suggest something similar'},
  mixed: {label: 'Mixed', description: 'Objects whose detail and reading of it are similar'}
};

const SIMILARITY_ORDER = Object.keys(SIMILARITY_LABELS);

function formatSimilarObject(record) {
  // People is absent on roughly half the records, and when present it also
  // carries previous and alternative attributions we do not want to show.
  let artist = _(record.people || [])
    .filter(p => p.role === 'Artist')
    .sortBy('displayorder')
    .first();

  return {
    ...record,
    artist: artist ? artist.displayname : null,
    score: _.round(record._score, 3)
  };
}

/* Lay the hooks out concrete, interpretive, mixed rather than in whatever order the
   array arrives in, and drop any type this record happens to be missing. */
function orderHooks(hooks) {
  let byType = _.keyBy(hooks, 'type');

  return HOOK_TYPES
    .filter(t => byType[t.key] && byType[t.key].text)
    .map(t => ({
      key: t.key,
      label: t.label,
      description: t.description,
      text: byType[t.key].text
    }));
}

/* One attribution line for the set, in the same shape the summaries use. A record's
   hooks have shared a model and prompt version in every sample checked, but nothing
   in the data guarantees it, so say so plainly when they differ. */
function describeHooks(hooks) {
  if (!hooks.length) return null;

  let models = _.uniq(hooks.map(h => h.model).filter(Boolean));
  let versions = _.uniq(hooks.map(h => h.promptversion).filter(Boolean));

  return [
    models.length === 1 ? models[0] : models.join(', '),
    versions.length === 1 ? `prompt ${versions[0]}` : `prompts ${versions.join(', ')}`
  ].filter(Boolean).join(' \u00b7 ');
}

async function getSimilarObjects(id) {
  let url = `${API_BASE_URL}/object/${encodeURIComponent(id)}/similar?apikey=${process.env.apikey}&size=30`;

  let response = await fetch(url);
  if (!response.ok) return [];

  // The endpoint answers 200 with {error: "Not found"} for an unknown object.
  let results = await response.json();
  if (!results || results.error) return [];

  let rank = key => {
    let i = SIMILARITY_ORDER.indexOf(key);
    return i < 0 ? SIMILARITY_ORDER.length : i;
  };

  return Object.keys(results)
    .filter(key => Array.isArray(results[key]) && results[key].length > 0)
    .sort((a, b) => rank(a) - rank(b))
    .map(key => ({
      key: key,
      label: (SIMILARITY_LABELS[key] || {}).label || _.startCase(key),
      description: (SIMILARITY_LABELS[key] || {}).description || '',
      records: results[key].map(formatSimilarObject)
    }));
}

const SEARCHIN_LABELS = {
  identifiers: 'Identifiers',
  people: 'People',
  titles: 'Titles',
  catalog: 'Catalog',
  history: 'History',
  ai: 'AI descriptions'
};

const SEARCH_SORTS = ['dated', 'pageviews', 'lastupdate', 'accession', 'rank'];

/* The search interface publishes its own control vocabulary through /info. Read it
   rather than hardcoding six field groups that will drift out of date. */
async function getSearchContract() {
  try {
    let response = await fetch(`${STAGING_BASE_URL}/info?apikey=${process.env.apikey}`);
    if (!response.ok) return null;

    let info = await response.json();
    let objects = (info.endpoints || []).find(e => e.name === 'objects');
    return objects ? objects.search : null;
  } catch (e) {
    return null;
  }
}

/* The group names drive the searchin checkboxes; the field lists become tooltips, so
   the page can say exactly what each group searches. Falls back to the documented
   group names alone when /info is unreachable. */
function buildFieldGroups(contract) {
  let groups = contract && contract.searchin && contract.searchin.groups;
  let names = groups ? Object.keys(groups) : Object.keys(SEARCHIN_LABELS);

  return names.map(name => ({
    name: name,
    label: SEARCHIN_LABELS[name] || _.startCase(name),
    fields: groups ? (groups[name] || []).join(', ') : ''
  }));
}

/* Discovery hooks are short phrases written to encourage new ways of looking at a
   work. They live on the object record as `discoveryhooks` -- one entry per phrase,
   carrying its type, the model that wrote it and the image annotations it was drawn
   from -- and again as `discoveryhookssemantic`, an object keyed by type.

   Two things shape the page built on them. The hooks are not reachable from either
   query interface: `q` cannot see inside the array (discoveryhooks.text matches
   nothing) and the `search` entrypoint's `ai` group covers summaries.text alone, so
   an exact hook phrase will not retrieve its own object. And they cover part of the
   collection rather than all of it, unevenly across departments. So /objects/hooks
   reads and samples rather than searches, and says out loud how much it is looking
   at. */
const HOOKED = '_exists_:discoveryhookssemantic';

/* The three types the generator writes to. The descriptions are read off the data,
   not documented by the API, so they describe the pattern rather than define it. */
const HOOK_TYPES = [
  {key: 'concrete', label: 'Concrete', description: 'What is literally there to see'},
  {key: 'interpretive', label: 'Interpretive', description: 'What the work feels like or suggests'},
  {key: 'mixed', label: 'Mixed', description: 'A detail, and what to make of it'}
];

const HOOK_FIELDS = [
  'objectid', 'objectnumber', 'title', 'dated', 'people', 'classification',
  'department', 'culture', 'primaryimageurl', 'discoveryhooks'
].join(',');

/* Aggregation keys come back lowercased, and _.startCase would drop the punctuation
   that several department names depend on -- "busch-reisinger museum" loses its
   hyphen, "islamic & later indian art" loses its ampersand. Capitalise in place
   instead, leaving joining words alone. */
const SMALL_WORDS = ['of', 'and', 'the', 'for', 'in', 'on', 'at', 'to', '&'];

function titleCase(name) {
  return String(name).split(' ').map((word, i) => {
    if (i > 0 && SMALL_WORDS.indexOf(word) >= 0) return word;
    return word.replace(/(^|[^a-z])([a-z])/g, (match, before, letter) => before + letter.toUpperCase());
  }).join(' ');
}

/* The page leads with how much of the collection this covers, so the numbers are
   fetched at render rather than hardcoded -- the set is still being generated. */
async function getHookCoverage() {
  let agg = o => 'aggregation=' + encodeURIComponent(JSON.stringify(o));

  let ask = async path => {
    let response = await fetch(`${API_BASE_URL}/object?apikey=${process.env.apikey}&${path}`);
    if (!response.ok) return null;
    let body = await response.json();
    return body && !body.error ? body : null;
  };

  let [hooked, everything] = await Promise.all([
    ask(`size=0&q=${encodeURIComponent(HOOKED)}&` + agg({
      dept: {terms: {field: 'department', size: 25}},
      cls: {terms: {field: 'classification.exact', size: 60}},
      hooks: {nested: {path: 'discoveryhooks'}, aggs: {
        type: {terms: {field: 'discoveryhooks.type', size: 10}},
        version: {terms: {field: 'discoveryhooks.promptversion', size: 10}},
        model: {terms: {field: 'discoveryhooks.model', size: 10}}
      }}
    })),
    ask('size=0&q=accesslevel:1&' + agg({dept: {terms: {field: 'department', size: 25}}}))
  ]);

  if (!hooked) return null;

  let buckets = path => _.get(hooked.aggregations, path + '.buckets', []);
  let totals = _.keyBy(_.get(everything, 'aggregations.dept.buckets', []), 'key');

  let objects = hooked.info.totalrecords;
  let collection = _.get(everything, 'info.totalrecords', 0);
  let biggest = _.max(_.map(_.get(everything, 'aggregations.dept.buckets', []), 'doc_count')) || 1;

  return {
    objects: objects.toLocaleString(),
    collection: collection.toLocaleString(),
    share: collection ? Math.round((objects / collection) * 100) : 0,
    hooks: _.get(hooked.aggregations, 'hooks.doc_count', 0).toLocaleString(),
    model: _.get(buckets('hooks.model'), '[0].key', ''),
    types: buckets('hooks.type').map(b => ({key: b.key, count: b.doc_count.toLocaleString()})),
    versions: buckets('hooks.version').map(b => ({key: b.key, count: b.doc_count.toLocaleString()})),

    /* One row per department, read two ways: the track is as wide as the department
       is large, and the fill is the part of it that has hooks. So a short full bar
       and a long empty one are both visible for what they are. Names come back
       lowercased from the aggregation, and the `department` filter accepts them that
       way, so the title-casing is for display only. */
    departments: buckets('dept').map(b => {
      let total = _.get(totals, [b.key, 'doc_count'], 0);
      return {
        name: b.key,
        label: titleCase(b.key),
        countString: b.doc_count.toLocaleString(),
        totalString: total.toLocaleString(),
        share: total ? Math.round((b.doc_count / total) * 100) : 0,
        track: Math.round((total / biggest) * 100),
        fill: total ? Math.round((b.doc_count / total) * 100) : 0
      };
    }),

    classifications: buckets('cls').map(b => ({
      name: b.key,
      label: titleCase(b.key),
      count: b.doc_count.toLocaleString()
    }))
  };
}

/**
 * Processes color data on a record, adding scaled/rounded percents,
 * RGB components, and a CSS linear-gradient string as `record.gradient`.
 * Mutates the record in-place. Does nothing if `record.colors` is absent.
 */
function processColors(record) {
  if (!record.colors) return;

  let max = 0;
  record.colors.forEach(c => {
    c.percentScaled = Math.floor(c.percent * 1000000);
    max += c.percentScaled;
  });

  record.colors.forEach(c => {
    c.percentRounded = Math.floor(Math.abs((((c.percentScaled - 0) * (100 - 1)) / (max - 0)) + 1));
    let result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c.color);
    c.r = parseInt(result[1], 16);
    c.g = parseInt(result[2], 16);
    c.b = parseInt(result[3], 16);
  });

  let steps = [];
  let stop = 0;
  record.colors.forEach((c, i) => {
    if (i > 0) stop += Math.round(record.colors[i - 1].percentRounded);
    if (stop >= 90) stop = stop - (stop - 100 + (record.colors.length - i)) + 1;
    steps.push(`rgba(${c.r},${c.g},${c.b},1) ${stop}%`);
  });
  record.gradient = `linear-gradient(90deg, ${steps.toString()})`;
}

/* GET the objects explorer index.

   The acquisitions link used to hardcode 2020-2024 and quietly went stale. It is a
   rolling five-year window ending this year instead. */
router.get('/', function(req, res, next) {
  let thisYear = new Date().getFullYear();

  res.render('index', {
    layout: '../../core/views/layout.hbs',
    title: 'Objects Explorer | Explorator | Harvard Art Museums',
    visualizefrom: thisYear - 4,
    visualizeto: thisYear
  });
});

/* GET the object browse page. */
router.get('/browse', function(req, res, next) {
    res.render('object-browse', {layout: '../../core/views/layout.hbs', title: 'Browse | Object Explorer | Explorator | Harvard Art Museums'});
});

/* GET the search interface test harness.

   The `search` entry point on /object is a different interface from `keyword`, not
   an extra parameter: its defaults are derived from `precision`, and it answers with
   one of two result contracts depending on the controls. The page drives the whole
   control surface and renders the transparency data the API returns.

   It is not deployed on either host today, so the contract read decides whether the
   page announces itself as dark. That is read off /info rather than hardcoded, so the
   banner disappears by itself the day the interface ships. */
router.get('/search', async function(req, res, next) {
    let contract = await getSearchContract();

    res.render('object-search', {
        layout: '../../core/views/layout.hbs',
        title: 'Search Harness | Object Explorer | Explorator | Harvard Art Museums',
        stagingurl: STAGING_BASE_URL,
        deployed: !!contract,
        fieldgroups: buildFieldGroups(contract),
        sorts: SEARCH_SORTS,
        precisiondefault: (contract && contract.precision && contract.precision.default) || 0.5
    });
});

/* GET the visitor-facing search page.

   Same API as the harness, opposite audience. The controls here are expressed as
   questions a visitor can answer -- do you know what you are after, and are you
   searching what a work IS or what it LOOKS LIKE -- rather than as the eight
   parameters underneath them. It shares /objects/search/data, and the same /info
   read tells it whether there is anything on the other end. */
router.get('/find', async function(req, res, next) {
    let contract = await getSearchContract();

    res.render('object-find', {
        layout: '../../core/views/layout.hbs',
        title: 'Find | Object Explorer | Explorator | Harvard Art Museums',
        deployed: !!contract
    });
});

/* Every hooked object, in memory.

   The object endpoint caps a page at 100 records, so this is one request per hundred
   -- 2,264 of them at the set's current size, about thirty seconds at a dozen at a
   time. Far too slow to do per request, so the whole set is held for the life of the
   process and every caller after the first gets it for free. Concurrent first callers
   share the one in-flight promise rather than each starting their own run.

   It carries all three hooks and enough of the record to show the work, because the
   pages built on it want to open a row without going back to the API. That currently
   costs around three hundred megabytes resident, and it grows with the hook set --
   the first thing to revisit if these pages need to run anywhere smaller. */
let hookIndexCache = null;

function readHookIndex() {
  if (hookIndexCache) return hookIndexCache;

  hookIndexCache = (async () => {
    let fields = 'objectid,title,dated,classification,people,primaryimageurl,discoveryhookssemantic';

    let page = async n => {
      let url = `${API_BASE_URL}/object?apikey=${process.env.apikey}` +
                `&q=${encodeURIComponent(HOOKED)}&size=100&page=${n}&fields=${fields}`;
      let response = await fetch(url);
      if (!response.ok) throw new Error(`The API answered ${response.status}.`);
      return response.json();
    };

    let entries = [];
    let collect = body => (body.records || []).forEach(record => {
      let artist = _(record.people || [])
        .filter(p => p.role === 'Artist')
        .sortBy('displayorder')
        .first();

      // Keep only what a row and its opened panel show; `people` in particular is
      // large and nothing downstream reads the rest of it.
      entries.push({
        id: record.objectid,
        title: record.title,
        artist: artist ? artist.displayname : null,
        dated: record.dated,
        cls: record.classification,
        img: record.primaryimageurl,
        hooks: record.discoveryhookssemantic || {}
      });
    });

    let first = await page(1);
    collect(first);

    let pages = _.get(first, 'info.pages', 1);
    let next = 2;

    // Twelve at a time: the whole run lands in a few seconds without leaning on the
    // API any harder than a person clicking through the browse page would.
    await Promise.all(_.times(12, async () => {
      while (next <= pages) {
        collect(await page(next++));
      }
    }));

    return entries;
  })();

  // A failed run must not be cached, or the pages stay broken until a restart.
  hookIndexCache.catch(() => { hookIndexCache = null; });

  return hookIndexCache;
}

/* The hooked collection leans heavily on a few classifications, so a raw breakdown of
   any word is mostly a picture of that skew. Holding each share against the share the
   classification has of the whole interpretive set is what separates "this word is
   everywhere" from "this word belongs to coins". Computed once over the whole index
   and kept. */
let classificationBaseline = null;

function hookBaseline(entries) {
  if (!classificationBaseline) {
    let hooked = entries.filter(e => e.hooks.interpretive);
    classificationBaseline = {
      total: hooked.length,
      counts: _.countBy(hooked, e => e.cls || 'Unclassified')
    };
  }

  return classificationBaseline;
}

/* One window of the A-Z list. There are 216,000 unique interpretive phrases and
   10MB of text behind this page, so it ships a window at a time rather than the
   whole array. */
const HOOK_WINDOW = 200;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/* Anything not starting with a plain letter -- two phrases at present -- goes under
   '#' rather than being dropped, so the offsets still cover the whole array. */
function hookBucket(text) {
  let c = String(text).trim().charAt(0).toUpperCase();
  return c >= 'A' && c <= 'Z' ? c : '#';
}

/* Where each letter begins in the sorted array. The A-Z bar seeks to an offset
   instead of the page holding every row, which is the whole reason this list can be
   browsed at all. Counts come from the same pass. */
function indexLetters(sorted) {
  let offsets = {};
  let counts = {};

  sorted.forEach((text, i) => {
    let key = hookBucket(text);
    if (!(key in offsets)) offsets[key] = i;
    counts[key] = (counts[key] || 0) + 1;
  });

  return ['#'].concat(ALPHABET)
    .filter(key => key in offsets)
    .map(key => ({
      letter: key,
      offset: offsets[key],
      countString: counts[key].toLocaleString()
    }));
}

/* The unique phrases of one type, A to Z. Sorting that many strings is not free, so
   the answer is memoised per type on top of the shared index. */
let hookListCache = {};

function readHookList(type) {
  if (hookListCache[type]) return hookListCache[type];

  hookListCache[type] = (async () => {
    let entries = await readHookIndex();
    let texts = entries.map(e => e.hooks[type]).filter(Boolean);

    // Hooks start in both cases, so an exact sort would split the alphabet in two.
    // One Collator reused as the comparator rather than a localeCompare call per
    // comparison: same ordering, and the sort drops from seconds to a tenth of one.
    let collator = new Intl.Collator('en', {sensitivity: 'base'});
    let sorted = _.uniq(texts).sort(collator.compare);

    return {
      total: texts.length,
      unique: sorted.length,
      sorted: sorted,
      letters: indexLetters(sorted)
    };
  })();

  hookListCache[type].catch(() => { delete hookListCache[type]; });

  return hookListCache[type];
}

/* GET the discovery hooks page. */
router.get('/hooks', async function(req, res, next) {
    let coverage = await getHookCoverage().catch(e => null);

    res.render('object-hooks', {
        layout: '../../core/views/layout.hbs',
        title: 'Discovery Hooks | Object Explorer | Explorator | Harvard Art Museums',
        coverage: coverage,
        types: HOOK_TYPES
    });
});

/* GET the fan.

   One word in the middle and the interpretive hooks that contain it fanning out to
   either side, every phrase aligned on the word itself. The alignment is the point:
   read down the column and you see the same word doing different work -- what it
   sits next to, what it is made to mean.

   The list is the cached one the A-Z page builds, so the only cost per keystroke is
   a substring scan over the short strings in it. The warm-up is kicked off here without
   being awaited: the page paints at once and the cache fills while the visitor is
   still reaching for the keyboard. */
router.get('/hooks/fan', function(req, res, next) {
    readHookIndex().catch(e => {});

    res.render('object-hook-fan', {
        layout: '../../core/views/layout.hbs',
        title: 'Hooks in Context | Object Explorer | Explorator | Harvard Art Museums'
    });
});

router.get('/hooks/fan/data', async function(req, res, next) {
    res.set('Cache-Control', 'no-store');

    let word = String(req.query.q || '').trim().toLowerCase();
    if (!word) return res.json({total: 0, rows: []});

    let limit = Math.min(parseInt(req.query.limit, 10) || 300, 600);

    let entries;
    try {
        entries = await readHookIndex();
    } catch (e) {
        return res.status(503).json({error: `Could not read the hooks: ${e.message}`});
    }

    // One row per object rather than per phrase: plenty of interpretive hooks are
    // worded identically for more than one work, and each is its own row to open.
    let matches = entries.filter(e =>
        e.hooks.interpretive && e.hooks.interpretive.toLowerCase().indexOf(word) >= 0);

    // More matches than the page can hold, so take a random handful rather than the
    // first -- which would be whatever the index happens to list first. Re-running
    // the same word deals a different hand.
    let picked = matches.length > limit ? _.sampleSize(matches, limit) : _.shuffle(matches);

    let base = hookBaseline(entries);
    let counts = _.countBy(matches, e => e.cls || 'Unclassified');

    // Shares are of the whole match set, not of the handful being shown, so the
    // breakdown does not change when the sample is reshuffled.
    let classifications = _.map(counts, (count, name) => {
        let share = count / matches.length;
        let baseline = (base.counts[name] || 0) / base.total;

        return {
            name: name,
            count: count,
            countString: count.toLocaleString(),
            share: _.round(share * 100, 1),
            baseline: _.round(baseline * 100, 1),
            lift: baseline ? _.round(share / baseline, 1) : null
        };
    }).sort((a, b) => b.count - a.count);

    res.json({
        total: matches.length,
        classifications: classifications,
        rows: picked.map(e => ({
            id: e.id,
            text: e.hooks.interpretive,
            title: e.title,
            artist: e.artist,
            dated: e.dated,
            cls: e.cls,
            img: e.img,
            // The same object said two other ways. Carried with the row so opening
            // one costs nothing.
            concrete: e.hooks.concrete || null,
            mixed: e.hooks.mixed || null
        }))
    });
});

/* GET every interpretive hook, A to Z. */
/* GET the A-Z list.

   The first window is rendered server side so the page is readable before any script
   runs; everything after it is fetched as the visitor scrolls. */
router.get('/hooks/interpretive', async function(req, res, next) {
    let list;

    try {
        list = await readHookList('interpretive');
    } catch (e) {
        return res.render('object-hook-list', {
            layout: '../../core/views/layout.hbs',
            title: 'Interpretive Hooks | Object Explorer | Explorator | Harvard Art Museums',
            loaderror: `Could not read the hooks from the API: ${e.message}`
        });
    }

    res.render('object-hook-list', {
        layout: '../../core/views/layout.hbs',
        title: 'Interpretive Hooks | Object Explorer | Explorator | Harvard Art Museums',
        rows: list.sorted.slice(0, HOOK_WINDOW),
        letters: list.letters,
        windowsize: HOOK_WINDOW,
        uniquecount: list.unique,
        uniqueString: list.unique.toLocaleString(),
        totalString: list.total.toLocaleString(),
        repeats: list.total !== list.unique
    });
});

/* One window of the sorted list, by offset. Used both by the scroll and by the A-Z
   bar, which jumps by seeking to the offset the index recorded for that letter. */
router.get('/hooks/interpretive/data', async function(req, res, next) {
    res.set('Cache-Control', 'no-store');

    let list;

    try {
        list = await readHookList('interpretive');
    } catch (e) {
        return res.status(503).json({error: `Could not read the hooks: ${e.message}`});
    }

    let offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    let limit = Math.min(Math.max(parseInt(req.query.limit, 10) || HOOK_WINDOW, 1), 500);

    res.json({
        offset: offset,
        total: list.unique,
        rows: list.sorted.slice(offset, offset + limit)
    });
});

/* A draw of hook-bearing objects.

   Separate from /data because the records need reshaping before the page can use
   them. The `q` is fixed here rather than accepted from the caller so the route can
   only ever return records that have hooks. */
router.get('/hooks/data', async function(req, res, next) {
    res.set('Cache-Control', 'no-store');

    let params = new URLSearchParams();
    params.set('q', HOOKED);
    params.set('fields', HOOK_FIELDS);
    params.set('size', Math.min(parseInt(req.query.size, 10) || 24, 100));
    params.set('sort', req.query.sort === 'rank' ? 'rank' : 'random');

    // Only the facets the page offers, so a stray parameter cannot widen the query.
    for (let name of ['department', 'classification', 'century', 'page']) {
        if (req.query[name]) params.set(name, req.query[name]);
    }

    let body;
    let status;

    try {
        let response = await fetch(`${API_BASE_URL}/object?${params.toString()}&apikey=${process.env.apikey}`);
        status = response.status;

        let text = await response.text();
        try {
            body = JSON.parse(text);
        } catch (e) {
            body = {error: 'The API did not return JSON.', body: text.slice(0, 2000)};
        }
    } catch (e) {
        status = 502;
        body = {error: `Could not reach the API: ${e.message}`};
    }

    redactApiKey(body);

    if (status === 200 && body && Array.isArray(body.records)) {
        body.records.forEach(record => {
            let artist = _(record.people || [])
                .filter(p => p.role === 'Artist')
                .sortBy('displayorder')
                .first();

            record.artist = artist ? artist.displayname : null;
            delete record.people;

            // Keyed by type so the card can lay the three out in a fixed order
            // rather than in whatever order the array happens to arrive in.
            record.hooks = _.keyBy(record.discoveryhooks || [], 'type');
            delete record.discoveryhooks;
        });
    }

    res.status(status).json(body);
});

/* The annotations a hook was drawn from.

   Hooks carry `sourceannotationids`, which is the only way to check whether a phrase
   is grounded in the picture or invented. The annotation record also carries the
   entire model response under `raw`, which is large and of no use here, so this
   returns the handful of fields the page shows. */
router.get('/hooks/evidence', async function(req, res, next) {
    res.set('Cache-Control', 'no-store');

    let ids = String(req.query.ids || '')
        .split(',')
        .map(id => parseInt(id, 10))
        .filter(id => id > 0)
        .slice(0, 10);

    if (!ids.length) return res.json({records: []});

    let q = `annotationid:(${ids.join(' OR ')})`;
    let url = `${API_BASE_URL}/annotation?apikey=${process.env.apikey}` +
              `&q=${encodeURIComponent(q)}&size=${ids.length}`;

    try {
        let response = await fetch(url);
        if (!response.ok) return res.status(response.status).json({error: 'Could not load the annotations.'});

        let body = await response.json();
        let records = (body.records || []).map(a => ({
            annotationid: a.annotationid,
            body: a.body,
            source: a.source,
            model: a.model,
            type: a.type,
            feature: a.feature
        }));

        res.json({records: records});
    } catch (e) {
        res.status(502).json({error: `Could not reach the API: ${e.message}`});
    }
});

/* The JSON pass-through behind the harness.

   It does not go through /data for three reasons: the ham client resolves undefined
   on a non-ok response, so the API's 400s would arrive empty and provoking those 400s
   is half the point here; /data caches for 12 hours, which would freeze
   info.search.performance while controls are being tuned; and cascade responses carry
   no totalrecords, which is all that route's callers read. */
router.get('/search/data', async function(req, res, next) {
    res.set('Cache-Control', 'no-store');

    let params = new URLSearchParams();
    for (let [name, value] of Object.entries(req.query)) {
        // Drop the caller's own apikey so nobody can swap the server's key, and
        // jQuery's cache buster so it does not show up in info.search.requested.
        if (name === 'apikey' || name === '_') continue;

        for (let one of [].concat(value)) {
            params.append(name, one);
        }
    }
    params.append('apikey', process.env.apikey);

    let body;
    let status;

    try {
        let response = await fetch(`${STAGING_BASE_URL}/object?${params.toString()}`);
        status = response.status;

        // Not response.json(): an upstream 502 is HTML, and letting that throw would
        // hand the client an HTML error page where it expects JSON.
        let text = await response.text();
        try {
            body = JSON.parse(text);
        } catch (e) {
            body = {error: 'The API did not return JSON.', body: text.slice(0, 2000)};
        }
    } catch (e) {
        status = 502;
        body = {error: `Could not reach the staging API: ${e.message}`};
    }

    redactApiKey(body);

    // paginationjs throws on a missing locator path, so never let one through.
    if (status === 200 && body && typeof body === 'object' && !Array.isArray(body.records)) {
        body.records = [];
    }

    res.status(status).json(body);
});

router.get('/stats', async function(req, res, next) {
    let criteria = {
        size: 0,
        q: 'accesslevel:1'
    }
    
    if (req.query.department) {
      criteria.q += ` AND department:"${req.query.department}"`;  
    }

    if (req.query.year) {
      criteria.q += ` AND accessionyear:>=${req.query.year}`;
    } else {
      criteria.q += ' AND accessionyear:>=2000';
    }

    if (req.query.exclude) {
      criteria.q += ` AND !(accessionmethod: ${req.query.exclude})`;
    }

    if (req.query.include) {
      criteria.q += ` AND accessionmethod: "${req.query.include}"`;
    }

    let aggs = {
        "by_year": {
          "terms": {
            "field": "accessionyear",
            "size": 100,
            "order": { "_key": "desc" }     
          },
          "aggs": {
            "colors": {
              "nested": {
                "path": "colors"
              },
              "aggs": {
                "by_color": {
                "terms": {
                  "field": "colors.color",
                  "size": 100,
                }
              }
              }
            },
            "by_division": {
              "terms": {
                "field": "division",
                "size": 10
              }
            }, 
            "by_department": {
              "terms": {
                "field": "department",
                "size": 20
              }
            },                        
            "by_accessionmethod": {
              "terms": {
                "field": "accessionmethod",
                "size": 20
              }
            },
            "by_classification": {
              "terms": {
                "field": "classification.exact",
                "size": 100
              }
            }
          }
        }

    };

    let data = await HAM.Objects.search(criteria, aggs);
    data.info.totalrecordsString = data.info.totalrecords.toLocaleString();

    res.render('stats', {layout: '../../core/views/layout.hbs', title: 'Acquisitions Explorer | Explorator | Harvard Art Museums', stats: data });
});

router.get('/visualize/:yearfrom-:yearto', async function(req, res, next) {
  let criteria = {
    q: `accesslevel:1 AND accessionyear:>=${req.params.yearfrom} AND accessionyear:<=${req.params.yearto}`,
    size: 100,
    fields: 'title,images,colors,classification,accessionyear,dated,datebegin,dateend,objectnumber,rank,totalpageviews,gallery',
    sort: 'objectnumber.exact',
    page: 1
  };

  let objects = [];
  let data;

  do {
    data = await HAM.Objects.search(criteria);
    objects = objects.concat(data.records)
    criteria.page += 1;
  } while (criteria.page <= data.info.pages);

  let now = new Date();
    
  for (let r of objects) {

      // calculate the age of the object
      if (r.datebegin && r.dateend) {
        r.age = now.getFullYear() - ((r.datebegin + r.dateend)/2);
      }
  
      processColors(r);
  };

  // objects = _.orderBy(objects, "accessionyear", "desc");
  let groups = _.groupBy(objects, "accessionyear");
  
  let output = {
    acquisitioncount: objects.length.toLocaleString(),
    yearrange: {
      start: req.params.yearfrom,
      end: req.params.yearto
    },
    groups: groups,
    years: _.keys(groups)
  };

  res.render('year', {layout: '../../core/views/layout.hbs', title: 'Acquisitions Explorer | Explorator | Harvard Art Museums', data:output });
});

router.get('/ancient', async function(req, res, next) {
    let params = {
        q: `accesslevel:1 AND department:"Department of Ancient and Byzantine Art & Numismatics"`,
        size:100,
        sort: 'random'
    }
    let aggs = {
      'by_floor': {
          "terms": {
            "field": "gallery.floor",
            "size": 10,
            "order": { "_key": "asc" }     
        }
      },
      "by_accessionmethod": {
        "terms": {
          "field": "accessionmethod",
          "size": 20
        }
      },
      "by_classification": {
        "terms": {
          "field": "classification.exact",
          "size": 100
        }
      }, 
      "by_pageviews": {
        "range": {
          "field": "totalpageviews",
          "keyed": true,
          "ranges": [
            { "key": "None", "to": 1 },
            { "key": "Some", "from": 1, "to": 10 },
            { "key": "Many", "from": 10, "to": 1000 },
            { "key": "Very Many", "from": 1000, "to": 5000 },
            { "key": "A Lot", "from": 5000 },
          ]
        }                
      },
      "by_exhibitioncount": {
        "range": {
          "field": "exhibitioncount",
          "keyed": true,
          "ranges": [
            { "key": "None", "to": 1 },
            { "key": "Some", "from": 1, "to": 10 },
            { "key": "Many", "from": 10 }
          ]
        }
      },
      // "by_exhibitioncount": {
      //   "histogram": {
      //       "field": "exhibitioncount",
      //       "interval": 1,
      //       "order": {"_key": "desc"},
      //       "extended_bounds": {
      //         "min": 0.0,
      //         "max": 20.0
      //       }
      //   }
      // }
    }
    let objects = await HAM.Objects.search(params, aggs);

    objects.info.totalrecordsString = objects.info.totalrecords.toLocaleString();

    for (let r of objects.records) {
      if (r.primaryimageurl === undefined) {
        r.primaryimageurl = '/images/Image-Unavailable.jpg';
      } else {
        r.primaryimageurl += '/square/!150,150/0/default.jpg';	
      }
      processColors(r);
      r.primarycolor = r.colors ? r.colors[0].color : '#000000';
    }

    res.render('ancient', {layout: '../../core/views/layout.hbs',  title: 'Objects Explorer | Explorator | Harvard Art Museums', objects: objects});
})

/* Summaries are an AI synthesis of the whole object record and discovery hooks are
   short phrases written to encourage new ways of looking. Both ride along on the
   object record itself, so the page reads them off what it already has. */
router.get('/:id', async function(req, res, next) {
  let [object, similar] = await Promise.all([
    HAM.Objects.get(req.params.id),
    getSimilarObjects(req.params.id).catch(e => [])
  ]);

  processColors(object);

  let hooks = object.discoveryhooks || [];

  res.render('object-details', {
    layout: '../../core/views/layout.hbs',
    title: 'Object Explorer | Explorator | Harvard Art Museums',
    object: object,
    similar: similar,
    multipleSimilarityGroups: similar.length > 1,
    summaries: object.summaries || [],
    hooks: orderHooks(hooks),
    hooksmeta: describeHooks(hooks)
  });
});

router.get('/:id/timeline', async function(req, res, next) {
  let object = await HAM.Objects.get(req.params.id);

  let timeline_events = [];

  // Creation event
  if (object.datebegin) {
    let startYear = object.datebegin;
    let endYear   = object.dateend || object.datebegin;
    let e = {
      unique_id: `${object.id}-creation`
    };
    e.text = {
      headline: 'Created',
      text: object.dated || ''
    };
    e.start_date = { year: startYear };
    e.end_date   = { year: endYear };
    e.group = 'Creation';
    timeline_events.push(e);
  }

  // Acquisition event
  if (object.accessionyear) {
    let e = {
      unique_id: `${object.id}-acquisition`
    };
    e.text = {
      headline: 'Acquired by Harvard Art Museums',
      text: object.creditline || ''
    };
    e.start_date = { year: object.accessionyear };
    e.group = 'Acquisition';
    timeline_events.push(e);
  }

  // Exhibition events
  if (object.exhibitions && object.exhibitions.length > 0) {
    object.exhibitions.forEach(d => {
      if (!d.begindate && !d.enddate) return;

      let rawStart = d.begindate || d.enddate;
      let startDate = new Date(rawStart);
      let e = {
        unique_id: `${object.id}-ex-${d.id}`
      };
      e.text = {
        headline: d.title,
        text: ''
      };
      if (d.venues && d.venues.length > 0) {
        e.text.text = d.venues
          .map(v => `<div>${v.name}${v.city ? ', ' + v.city : ''}</div>`)
          .join('');
      }
      e.start_date = {
        year:  startDate.getFullYear(),
        month: startDate.getMonth() + 1,
        day:   startDate.getDate()
      };
      if (d.enddate) {
        let endDate = new Date(d.enddate);
        e.end_date = {
          year:  endDate.getFullYear(),
          month: endDate.getMonth() + 1,
          day:   endDate.getDate()
        };
      }
      e.group = 'Exhibition';
      timeline_events.push(e);
    });
  }

  // Publication events
  if (object.publications && object.publications.length > 0) {
    object.publications.forEach((d, i) => {
      const year = parseInt(d.publicationyear, 10);
      if (!d.publicationyear || isNaN(year) || year <= 0) return;

      let e = {
        unique_id: `${object.id}-pub-${d.publicationid || i}`
      };
      const textParts = [];
      if (d.citation)          textParts.push(d.citation);
      if (d.format)            textParts.push(`<em>${d.format}</em>`);
      if (d.volumetitle || d.volumenumber) {
        const volParts = [d.volumetitle, d.volumenumber].filter(Boolean);
        textParts.push(volParts.join(', '));
      }
      if (d.publicationdate)   textParts.push(`Date: ${d.publicationdate}`);
      if (d.publicationplace)  textParts.push(`Published: ${d.publicationplace}`);
      if (d.pagenumbers)       textParts.push(`Pages: ${d.pagenumbers}`);
      if (d.citationremarks)   textParts.push(d.citationremarks);

      e.text = {
        headline: d.title || 'Publication',
        text: textParts.join('<br>')
      };
      e.start_date = { year };
      e.group = 'Publication';
      timeline_events.push(e);
    });
  }

  res.json(timeline_events);
});

module.exports = router;
