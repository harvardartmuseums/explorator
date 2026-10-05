var router = require("express-promise-router")();
var ham = require('@harvardartmuseums/ham');
var _ = require('lodash');

let HAM = new ham(process.env.apikey);

const STAGING_BASE_URL = 'https://staging.api.harvardartmuseums.org';

let HAM_STAGING = new ham(process.env.apikey);
HAM_STAGING.baseurl = STAGING_BASE_URL;

/* The keys the staging /image/:id/similar endpoint returns, in the order we
   want to show them. Each one is a different notion of "similar", so their
   scores are on their own scales and are not comparable across groups. */
const SIMILARITY_GROUPS = [
  {key: 'semantic', label: 'Semantic', description: 'Images that depict something similar'},
  {key: 'perceptual', label: 'Perceptual', description: 'Images with a similar composition and structure'},
  {key: 'color', label: 'Color', description: 'Images with a similar palette'}
];

async function getSimilarImages(id) {
  let url = `${STAGING_BASE_URL}/image/${encodeURIComponent(id)}/similar?apikey=${process.env.apikey}`;

  let response = await fetch(url);
  if (!response.ok) return [];

  // The endpoint answers 200 with {error: "Not found"} for an unknown image.
  let results = await response.json();
  if (!results || results.error) return [];

  return SIMILARITY_GROUPS
    .map(group => ({
      ...group,
      records: (results[group.key] || []).map(r => ({...r, score: _.round(r._score, 3)}))
    }))
    .filter(group => group.records.length > 0);
}

/* Annotations arrive as one flat list mixing two very different things: prose
   descriptions written by a vision model, and single-word tags from labelling
   services. Body length separates them cleanly - in practice tags top out
   around 20 characters and descriptions start above 70, so nothing lands near
   the boundary. */
const TAG_MAX_LENGTH = 60;

function groupDescriptions(records) {
  return _(records)
    .groupBy('source')
    .map((items, source) => ({
      source: source,
      countLabel: items.length === 1 ? '1 description' : `${items.length} descriptions`,
      count: items.length,
      items: _.sortBy(items, i => (i.model || '').toLowerCase())
    }))
    .orderBy(['count', 'source'], ['desc', 'asc'])
    .value();
}

function groupTags(records) {
  return _(records)
    .groupBy('source')
    .map((items, source) => {
      // A service can report the same term with different casing.
      let terms = _(items)
        .map('body')
        .uniqBy(t => t.toLowerCase())
        .sortBy(t => t.toLowerCase())
        .value();

      return {
        source: source,
        countLabel: terms.length === 1 ? '1 tag' : `${terms.length} tags`,
        count: terms.length,
        terms: terms
      };
    })
    .orderBy(['count', 'source'], ['desc', 'asc'])
    .value();
}

function sortAnnotations(records) {
  let descriptions = [];
  let tags = [];

  records.forEach(r => {
    let body = (r.body || '').trim();
    if (!body) return;

    if (body.length > TAG_MAX_LENGTH) {
      descriptions.push({...r, body: body});
    } else {
      tags.push({...r, body: body});
    }
  });

  let tagGroups = groupTags(tags);

  return {
    descriptionGroups: groupDescriptions(descriptions),
    tagGroups: tagGroups,
    descriptionCount: descriptions.length,
    tagCount: _.sumBy(tagGroups, 'count')
  };
}

/* GET the main image page. */
router.get('/', function(req, res, next) {
  res.render('index', {layout: '../../core/views/layout.hbs', title: 'Image Explorer | Explorator | Harvard Art Museums' });
});

/* GET the image browser page. */
router.get('/browse', function(req, res, next) {
  res.render('browse', {layout: '../../core/views/layout.hbs', title: 'Browser | Image Explorer | Explorator | Harvard Art Museums' });
});

router.get('/browse/data', async function(req, res, next) {
  let criteria = {
    q: "images.alttext:* AND imagepermissionlevel:0",
    classification: "any",
    sort: "id",
    page: req.query.page,
    size: req.query.size
  };

  let objects = await HAM.Objects.search(criteria);

  let imageIdList = objects.records.map(r => r.images[0].imageid).join("|");
  criteria = {
    image: imageIdList,
    size: 100,
    fields: 'body,imageid,source,model',
    q: 'source: ("OpenAI" OR "Anthropic" OR "Amazon" OR "Meta")'
  };
  let annotations = await HAM.Annotations.search(criteria);

  annotations.records.forEach(a => {
    let object = _.find(objects.records, {images: [{imageid: a.imageid}]});
    if (object) {
      let image = _.find(object.images, {imageid: a.imageid});
      if (image) {
        if (a.source === "OpenAI") {
          image.openaidescription = a;
        } else if (a.source === "Anthropic") {
          image.anthropicaidescription = a;
        } else if (a.source === "Amazon") {
          image.amazonaidescription = a;
        } else if (a.source === "Meta") {
          image.metaaidescription = a;
        } else {

        }
      }
    }
  })

  objects.info.next = null;
  objects.info.prev = null;
  res.json(objects);
});

/* GET the semantic search testing page. */
router.get('/semantic-search', function(req, res, next) {
  res.render('semantic-search', {layout: '../../core/views/layout.hbs', title: 'Semantic Search | Image Explorer | Explorator | Harvard Art Museums' });
});

/* GET the image details page. */
router.get('/:id', async function(req, res, next) {
  let image = await HAM_STAGING.Images.get(req.params.id);

  let [annotations, similar] = await Promise.all([
    // An image can carry well over 200 annotations, so ask for enough to avoid
    // showing an arbitrary slice of them.
    HAM.Annotations.search({
      image: req.params.id,
      size: 250,
      fields: 'body,imageid,source,model'
    }).catch(e => ({records: []})),
    getSimilarImages(req.params.id).catch(e => [])
  ]);

  let sorted = sortAnnotations(annotations.records || []);

  res.render('image-details', {
    layout: '../../core/views/layout.hbs',
    title: 'Image Details | Image Explorer | Explorator | Harvard Art Museums',
    image: image,
    descriptionGroups: sorted.descriptionGroups,
    tagGroups: sorted.tagGroups,
    descriptionCount: sorted.descriptionCount,
    tagCount: sorted.tagCount,
    similar: similar
  });
});

/* GET the image alt text roulette page. */
router.get('/alt-text/roulette', async function(req, res, next) {
  let criteria = {
    classification: "any",
    q: "images.alttext:* AND imagepermissionlevel:0",
    sort: "random",
    size: 1
  }
  
  let object = await HAM.Objects.search(criteria);
  let record = object.records[0];

  criteria = {
    image: record.images[0].imageid,
    size: 1,
    fields: 'body,imageid,source',
    q: 'source: "Anthropic"'
  };
  let annotations = await HAM.Annotations.search(criteria);

  if (annotations.records.length == 1) {
    record.images[0].anthropicaidescription = annotations.records[0].body;
  } else {
    record.images[0].anthropicaidescription = "Mum's the word.";
  }

  res.render('roulette', {layout: '../../core/views/layout.hbs', title: 'Alt Text Roulette | Image Explorer | Explorator | Harvard Art Museums', object: record});
});

module.exports = router;
