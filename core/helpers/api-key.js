/* The API key never belongs in a response that reaches the browser.

   info.next and info.prev are absolute URLs the API builds for itself, and they
   carry the raw key. At explain=technical a response can also carry large opaque
   query blobs with the key buried inside, so scrub every string rather than
   keying on the two fields we know about today. Mutates in place. */

const APIKEY_PATTERN = /apikey=[^&"\s]+/g;

function redactApiKey(value) {
  if (typeof value === 'string') {
    return value.replace(APIKEY_PATTERN, 'apikey=REDACTED');
  }

  if (Array.isArray(value)) {
    value.forEach((item, i) => value[i] = redactApiKey(item));
    return value;
  }

  if (value && typeof value === 'object') {
    Object.keys(value).forEach(key => value[key] = redactApiKey(value[key]));
  }

  return value;
}

module.exports = {APIKEY_PATTERN, redactApiKey};
