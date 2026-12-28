// Reading extras that stay on this device: your exact place in a chapter,
// your reading pace, hiding stories you've read or with tags you've chosen on
// lists, and the card under the last line of a story. Nothing here is sent anywhere, and no story text
// is kept: a place is a chapter, a paragraph number and fractions, and pace is
// word counts and times.
//
// The collector and the list overlay call in through window.TraceReading.
// Both work the same without this file.
(function (root) {
  'use strict';
  if (!root || !root.document || root.TraceReading) return;
  var doc = root.document;
  var ext = root.browser || root.chrome;

  // ---------------------------------------------------------------------
  // Storage (extension local storage, this device only)
  // ---------------------------------------------------------------------

  var KEYS = {
    places: 'traceReadingPlacesV1',
    pace: 'traceReadingPaceV1',
    endCard: 'traceEndCardV1',
    // The tags whose stories the reader hides, set in the popup: { on, tags: [{ tag, loose }] }.
    hiddenTags: 'traceHiddenTagsV1'
  };

  function storageGet(key) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(value) {
        if (settled) return;
        settled = true;
        resolve(value && typeof value === 'object' ? value[key] : undefined);
      }
      try {
        var maybe = ext.storage.local.get([key], function (res) {
          if (ext.runtime && ext.runtime.lastError) { done(null); return; }
          done(res);
        });
        if (maybe && typeof maybe.then === 'function') maybe.then(done, function () { done(null); });
      } catch (_) {
        done(null);
      }
    });
  }

  function storageSet(key, value) {
    return new Promise(function (resolve) {
      var settled = false;
      function done() { if (!settled) { settled = true; resolve(); } }
      var patch = {};
      patch[key] = value;
      try {
        var maybe = ext.storage.local.set(patch, function () {
          if (ext.runtime) void ext.runtime.lastError;
          done();
        });
        if (maybe && typeof maybe.then === 'function') maybe.then(done, done);
      } catch (_) {
        done();
      }
    });
  }

  // Writes to one key wait for each other, so two saves from this page
  // never undo each other.
  var writeChains = {};
  function storageUpdate(key, change) {
    var previous = writeChains[key] || Promise.resolve();
    var next = previous.then(function () {
      return storageGet(key).then(function (current) {
        var value = change(current);
        if (value === undefined) return current;
        return storageSet(key, value).then(function () { return value; });
      });
    });
    writeChains[key] = next.catch(function () {});
    return next;
  }

  // ---------------------------------------------------------------------
  // Exact place: pure rules
  // ---------------------------------------------------------------------

  var PLACE_CAP = 300;
  var WORK_KEY = /^(ao3|ffn):[1-9][0-9]{0,19}$/;

  function clamp01(n) {
    n = Number(n);
    if (!isFinite(n)) return 0;
    return n < 0 ? 0 : n > 1 ? 1 : n;
  }
  function round(n, places) {
    var f = Math.pow(10, places);
    return Math.round(n * f) / f;
  }

  function cleanPlace(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var ch = Number(raw.ch);
    var p = Number(raw.p);
    var n = Number(raw.n);
    var t = Number(raw.t);
    if (!(ch >= 1 && ch === Math.floor(ch) && ch < 100000)) return null;
    if (!(n >= 0 && n === Math.floor(n) && n < 1000000)) return null;
    if (!(p >= 0 && p === Math.floor(p) && (n === 0 ? p === 0 : p < n))) return null;
    if (!(t > 0) || !isFinite(t)) return null;
    var place = { ch: ch, p: p, f: round(clamp01(raw.f), 3), n: n, cf: round(clamp01(raw.cf), 3), t: Math.floor(t) };
    if (typeof raw.cid === 'string' && /^[0-9]{1,20}$/.test(raw.cid)) place.cid = raw.cid;
    return place;
  }

  function cleanPlaces(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach(function (key) {
      if (!WORK_KEY.test(key)) return;
      var place = cleanPlace(raw[key]);
      if (place) out[key] = place;
    });
    return out;
  }

  // Keeps the newest `cap` stories. The oldest place goes first.
  function rememberPlace(rawPlaces, workKey, rawPlace, cap) {
    var places = cleanPlaces(rawPlaces);
    var place = cleanPlace(rawPlace);
    if (!WORK_KEY.test(String(workKey)) || !place) return places;
    places[workKey] = place;
    var limit = typeof cap === 'number' && cap > 0 ? cap : PLACE_CAP;
    var keys = Object.keys(places);
    if (keys.length > limit) {
      keys.sort(function (a, b) { return places[a].t - places[b].t; });
      keys.slice(0, keys.length - limit).forEach(function (key) { delete places[key]; });
    }
    return places;
  }

  function placePercent(place) {
    return Math.round(clamp01(place && place.cf) * 100);
  }

  // Where to go back to: the same paragraph while the chapter still has as
  // many paragraphs, otherwise the same share of the chapter.
  function placeTarget(place, paragraphCount) {
    if (!place) return null;
    if (place.n > 0 && paragraphCount === place.n && place.p < paragraphCount) {
      return { exact: true, paragraph: place.p, fraction: place.f };
    }
    return { exact: false, chapterFraction: place.cf };
  }

  // A place worth offering: some way in, and not at the very end.
  var PLACE_MIN_SHARE = 0.03;
  function placeWorthOffering(place) {
    if (!place) return false;
    return place.cf >= PLACE_MIN_SHARE && place.cf < 0.97;
  }

  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function startOfDay(ms) {
    var d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  function dayLabel(t, now) {
    var days = Math.round((startOfDay(now) - startOfDay(t)) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    var d = new Date(t);
    if (days < 7) return DAYS[d.getDay()];
    return d.getDate() + ' ' + MONTHS[d.getMonth()];
  }

  function placeSummary(place, now, exact) {
    return 'Ch ' + place.ch + ' · ' + (exact ? '' : 'about ') + placePercent(place) + '% in · ' + dayLabel(place.t, now);
  }

  // ---------------------------------------------------------------------
  // Pace: pure rules
  // ---------------------------------------------------------------------

  var PACE_KEEP = 30;
  var PACE_USE = 20;
  var PACE_CALIBRATED_AT = 5;
  var PACE_MIN_WORDS = 300;
  var PACE_MIN_MS = 30000;
  var PACE_MIN_WPM = 60;
  var PACE_MAX_WPM = 900;

  function cleanPaceSample(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var w = Math.round(Number(raw.w));
    var ms = Math.round(Number(raw.ms));
    var t = Math.floor(Number(raw.t));
    if (!(w > 0) || !(ms > 0) || !(t > 0)) return null;
    return { w: w, ms: ms, t: t };
  }

  function cleanPace(raw) {
    var samples = raw && Array.isArray(raw.samples) ? raw.samples.map(cleanPaceSample).filter(Boolean) : [];
    return { samples: samples.slice(-PACE_KEEP) };
  }

  // A chapter counts when enough of it was read, for long enough, at a speed
  // a person reads at. Skimming and tabs left open don't count.
  function paceSampleCounts(sample) {
    if (!sample) return false;
    if (sample.w < PACE_MIN_WORDS || sample.ms < PACE_MIN_MS) return false;
    var wpm = sample.w / (sample.ms / 60000);
    return wpm >= PACE_MIN_WPM && wpm <= PACE_MAX_WPM;
  }

  function addPaceSample(raw, rawSample) {
    var pace = cleanPace(raw);
    var sample = cleanPaceSample(rawSample);
    if (!paceSampleCounts(sample)) return pace;
    pace.samples.push(sample);
    pace.samples = pace.samples.slice(-PACE_KEEP);
    return pace;
  }

  // Words a minute over the latest chapters, or null until there are enough.
  function paceWordsPerMinute(raw) {
    var samples = cleanPace(raw).samples.filter(paceSampleCounts);
    if (samples.length < PACE_CALIBRATED_AT) return null;
    var recent = samples.slice(-PACE_USE);
    var words = 0;
    var ms = 0;
    recent.forEach(function (s) { words += s.w; ms += s.ms; });
    if (!(ms > 0)) return null;
    return words / (ms / 60000);
  }

  function minutesFor(words, wpm) {
    if (!(words > 0) || !(wpm > 0)) return null;
    return words / wpm;
  }

  function hoursAndMinutes(minutes, step) {
    var total = Math.max(step, Math.round(minutes / step) * step);
    var h = Math.floor(total / 60);
    var m = total % 60;
    if (h === 0) return m + ' min';
    return m === 0 ? h + ' h' : h + ' h ' + m + ' min';
  }

  // "2 h 10 min" for the story sheet.
  function formatDuration(minutes) {
    if (!(minutes > 0)) return null;
    if (minutes < 60) return hoursAndMinutes(minutes, 5);
    if (minutes < 600) return hoursAndMinutes(minutes, 10);
    return Math.round(minutes / 60) + ' h';
  }

  // "≈ 2½ h for you" beside Words on a list.
  function formatListEstimate(minutes) {
    if (!(minutes > 0)) return null;
    if (minutes < 55) return '≈ ' + Math.max(5, Math.round(minutes / 5) * 5) + ' min for you';
    if (minutes < 600) {
      var halves = Math.max(2, Math.round(minutes / 30));
      var whole = Math.floor(halves / 2);
      return '≈ ' + whole + (halves % 2 ? '½' : '') + ' h for you';
    }
    return '≈ ' + Math.round(minutes / 60) + ' h for you';
  }

  // Words still to read, assuming chapters of even length: what's left of
  // the chapter you're in plus the chapters after it.
  function storyWordsLeft(totalWords, postedChapters, chapter, chapterFraction) {
    var words = Number(totalWords);
    var posted = Number(postedChapters);
    var ch = Number(chapter);
    if (!(words > 0) || !(posted >= 1)) return null;
    if (!(ch >= 1)) ch = 1;
    var chaptersLeft = posted - (ch - 1) - clamp01(chapterFraction);
    if (chaptersLeft <= 0) return 0;
    return Math.round(words * Math.min(posted, chaptersLeft) / posted);
  }

  function timeLeftLine(wordsLeft, wpm, started) {
    if (!(wordsLeft >= 200)) return null;
    var text = formatDuration(minutesFor(wordsLeft, wpm));
    if (!text) return null;
    return 'About ' + text + (started ? ' left' : ' to read') + ' at your pace';
  }

  function parseCount(text) {
    var match = String(text || '').replace(/ /g, ' ').match(/(\d[\d,.\s]*)(\s*[kK])?/);
    if (!match) return null;
    var digits = match[1].replace(/[,\s]/g, '');
    var n = match[2] ? Math.round(parseFloat(digits) * 1000) : parseInt(digits.replace(/\./g, ''), 10);
    return n > 0 ? n : null;
  }

  // ---------------------------------------------------------------------
  // Hide stories I've read: pure rules
  // ---------------------------------------------------------------------

  var AO3_FINDING_LIST = /^(?:\/collections\/[^/]+)?(?:\/works(?:\/search)?|\/tags\/[^/]+(?:\/works)?)$|^\/collections\/[^/]+$/;
  var FFN_FINDING_LIST = /^\/(?:anime|book|cartoon|comic|game|misc|play|movie|tv|crossovers|search|j|community)(?:\/|$)|^\/[^/]+-crossovers(?:\/|$)/i;

  // Only lists people look for stories in. On someone's own page, in AO3
  // History or in a series, a missing story would look like a mistake.
  function hidesReadHere(platform, loc) {
    var path = String((loc && loc.pathname) || '').replace(/\/+$/, '');
    if (platform === 'ffn') return FFN_FINDING_LIST.test(path);
    if (platform !== 'ao3' || !AO3_FINDING_LIST.test(path)) return false;
    // AO3 filters one author's works at /works?user_id=…
    return !/[?&](?:user_id|pseud_id)=[^&]/.test(String((loc && loc.search) || ''));
  }

  // A finished story with new chapters has something left to read.
  function isRead(row) {
    return !!row && (row.status === 'DROPPED' || (row.status === 'FINISHED' && !row.newChapters));
  }

  // rows: [{ status, newChapters, hidden, kept }]. hidden: the reader hid it
  // with Hide, which has its own line. kept: they changed it on this page, so
  // it doesn't vanish under them.
  function readRows(rows) {
    return (rows || []).filter(function (row) { return isRead(row) && !row.hidden && !row.kept; });
  }

  // How many of a page's stories are hidden, for being read and for their tags.
  // all: the tags hide every story on the page.
  function hiddenLineCopy(read, tagged, showing, all) {
    var action = showing ? 'Hide' : 'Show';
    var total = read + tagged;
    var stories = total + (total === 1 ? ' story' : ' stories');
    var are = total === 1 ? ' is hidden' : ' are hidden';
    if (!tagged) {
      return { text: showing ? 'Showing ' + stories + ' you’ve read' : stories + ' you’ve read' + are, action: action, label: action + ' stories you’ve read' };
    }
    if (!read) {
      return {
        text: showing ? 'Showing ' + stories + ' your tags hide' : (all && total > 1 ? 'All ' : '') + stories + (all && total > 1 ? ' here' : '') + are + ' by your tags',
        action: action, label: action + ' stories your tags hide'
      };
    }
    return {
      text: (showing ? 'Showing ' + stories : stories + are) + ': ' + read + ' you’ve read, ' + tagged + (showing ? ' your tags hide' : ' by your tags'),
      action: action, label: action + ' hidden stories'
    };
  }

  // ---------------------------------------------------------------------
  // Hide stories by tag: pure rules
  // ---------------------------------------------------------------------

  var HIDDEN_TAG_CAP = 2000;
  // AO3 allows a tag 150 characters.
  var TAG_LENGTH_CAP = 150;
  // AO3 shows a warning under one name and files it under another, or used to.
  var SAME_TAG = {
    'choose not to use archive warnings': 'creator chose not to use archive warnings',
    'underage': 'underage sex'
  };

  // Capitals, accents, curly quotes and extra spaces don't make another tag.
  function tagKey(tag) {
    var key = String(tag == null ? '' : tag).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
      .toLowerCase().replace(/\s+/g, ' ').trim();
    return Object.prototype.hasOwnProperty.call(SAME_TAG, key) ? SAME_TAG[key] : key;
  }

  // What's stored, with anything that isn't a tag dropped and each tag once.
  function cleanHiddenTags(raw) {
    var seen = {};
    var tags = (raw && Array.isArray(raw.tags) ? raw.tags : []).filter(function (item) {
      var key = item && typeof item.tag === 'string' && item.tag.length <= TAG_LENGTH_CAP ? tagKey(item.tag) : '';
      if (!key || seen['=' + key]) return false;
      seen['=' + key] = true;
      return true;
    }).slice(0, HIDDEN_TAG_CAP).map(function (item) { return { tag: item.tag, loose: item.loose === true }; });
    return { on: !!raw && raw.on === true, tags: tags };
  }

  // Whether `words` stand in `key` as words of their own: "death" is in
  // "minor character death" and not in "deathly hallows". Writing that puts no
  // spaces between words can only be looked for as it is.
  function hasWords(key, words) {
    if (key.indexOf(words) < 0) return false;
    if (/[^\u0000-\u024f]/.test(words)) return key.indexOf(words) >= 0;
    var letter = /[a-z0-9\u00c0-\u024f]/;
    for (var at = key.indexOf(words); at >= 0; at = key.indexOf(words, at + 1)) {
      if (!letter.test(key.charAt(at - 1)) && !letter.test(key.charAt(at + words.length))) return true;
    }
    return false;
  }

  // The tag whose own page this is (/tags/Hurt*s*Comfort/works, or
  // /works?tag_id=…), or ''. AO3 writes some characters its own way in addresses.
  function tagOfPage(loc) {
    var path = String((loc && loc.pathname) || '').match(/^(?:\/collections\/[^/]+)?\/tags\/([^/]+)/);
    var tag = '';
    try {
      tag = path ? decodeURIComponent(path[1]) : new URLSearchParams(String((loc && loc.search) || '')).get('tag_id') || '';
    } catch (_) {}
    var letters = { s: '/', a: '&', d: '.', q: '?', h: '#' };
    return tag.replace(/\*([sadqh])\*/g, function (_, letter) { return letters[letter]; });
  }

  // On a tag's own page every story has it, and the reader went there on
  // purpose. So that tag hides nothing there, while the others still do.
  // hidden: what to look for on this page. ignore: the page's own tag. own: which
  // of the reader's tags would have hidden the page.
  function hiddenOnPage(hidden, pageTag) {
    var key = tagKey(pageTag);
    var own = key ? hiddenFor([pageTag], hidden)[0] || null : null;
    return {
      hidden: hidden.filter(function (item) { return !key || (item.key || tagKey(item.tag)) !== key; }),
      ignore: key,
      own: own
    };
  }

  function ownPageCopy(own) {
    return own.exact ? 'You hide ' + own.tag + ', but not on its own page.'
      : 'You hide “' + own.tag + '”, but not ' + own.found + ' on its own page.';
  }

  // Why a story with these tags is hidden: each of the reader's tags it has, and
  // the story's own tag that matched. A tag matches a whole tag, unless the
  // reader asked for any tag with its words in it.
  function hiddenFor(storyTags, hidden) {
    var story = (storyTags || []).map(function (tag) { return { tag: tag, key: tagKey(tag) }; });
    var reasons = [];
    (hidden || []).forEach(function (item) {
      var key = item.key || tagKey(item.tag);
      var found = story.filter(function (own) { return own.key === key; })[0]
        || (item.loose ? story.filter(function (own) { return hasWords(own.key, key); })[0] : null);
      if (found) reasons.push({ tag: item.tag, found: found.tag, exact: found.key === key });
    });
    return reasons;
  }

  // ---------------------------------------------------------------------
  // End-of-story card: pure rules
  // ---------------------------------------------------------------------

  var END_CARD_IGNORED_LIMIT = 3;

  function cleanEndCardState(raw) {
    var ignored = Math.floor(Number(raw && raw.ignored));
    return { ignored: ignored > 0 ? Math.min(ignored, 99) : 0 };
  }

  // The rating question shows until it has been passed over three times in a
  // row. A story that already has a rating always shows its stars.
  function endCardAsksRating(rawState, rating) {
    if (Number(rating) > 0) return true;
    return cleanEndCardState(rawState).ignored < END_CARD_IGNORED_LIMIT;
  }

  // AO3 "Part 3 of <series>" with a next work.
  function seriesNextFrom(container, baseUrl) {
    if (!container || !container.querySelectorAll) return null;
    var spans = container.querySelectorAll('dd.series span.series, .series span.series');
    for (var i = 0; i < spans.length; i++) {
      var span = spans[i];
      var next = span.querySelector('a.next[href]');
      if (!next) continue;
      var href;
      try { href = new URL(next.getAttribute('href'), baseUrl).href; } catch (_) { continue; }
      var match = href.match(/\/works\/([1-9][0-9]{0,19})(?:[/?#]|$)/);
      if (!match) continue;
      var position = span.querySelector('.position');
      var seriesLink = position && position.querySelector('a');
      var part = position ? Number((position.textContent.match(/Part\s+(\d+)/i) || [])[1]) : NaN;
      return {
        workKey: 'ao3:' + match[1],
        href: href.replace(/#.*$/, ''),
        series: seriesLink ? (seriesLink.textContent || '').trim() : '',
        part: part >= 1 ? part + 1 : null
      };
    }
    return null;
  }

  var STATUS_LABEL = {
    SAVED: 'Saved', READING: 'Reading', CAUGHT_UP: 'Caught up', PAUSED: 'Paused',
    FINISHED: 'Finished', DROPPED: 'Dropped'
  };
  function canonicalStatus(raw) {
    var s = String(raw || '').trim().toUpperCase();
    if (s === 'PLANNING') return 'SAVED';
    if (s === 'COMPLETED') return 'FINISHED';
    return STATUS_LABEL[s] ? s : null;
  }
  function entryCanonicalStatus(entry) {
    if (!entry) return null;
    return canonicalStatus(entry.canonicalReaderStatus) || canonicalStatus(entry.readerStatus) || canonicalStatus(entry.status);
  }

  // What the "Read next" row says about the next part, from your Library.
  // null: don't offer it (you've finished it).
  function seriesNextStatusLine(entry, known) {
    if (!known) return '';
    var status = entryCanonicalStatus(entry);
    if (status === 'FINISHED') return null;
    if (!status) return 'Not in your Library yet';
    var line = 'In your Library · ' + (status === 'SAVED' && entry.statusMark ? 'No status yet' : STATUS_LABEL[status]);
    var ch = entry.chapters && Number(entry.chapters.current);
    if ((status === 'READING' || status === 'PAUSED') && ch >= 1) line += ' · Ch ' + ch;
    return line;
  }

  // ---------------------------------------------------------------------
  // Page helpers
  // ---------------------------------------------------------------------

  var FONT = '-apple-system,BlinkMacSystemFont,system-ui,"Segoe UI",Roboto,sans-serif';
  var LIGHT = {
    surface: '#FFFFFF', raised: '#E9EEF3', rule: '#D8E0E7', ink: '#18232D', secondary: '#5F6B76',
    tertiary: '#7B8792', teal: '#176E72', warning: '#9B4146', authored: '#9C6212',
    'record-well': '#F1F4F7', 'record-well-edge': '#E4EAEF', 'private-record': '#696D65',
    'status-finished': '#197A5B', 'status-dropped': '#7C5282', 'status-reading': '#246DCC'
  };
  function tok(name) { return 'var(--trace-page-' + name + ',' + (LIGHT[name] || '#18232D') + ')'; }
  function px(n) { return 'calc(' + n + 'px*var(--trace-page-scale,1))'; }

  function el(tag, css, text) {
    var node = doc.createElement(tag);
    node.style.cssText = 'all:revert;margin:0;padding:0;border:0;box-sizing:border-box;font-family:' + FONT
      + ';line-height:1.35;color:' + tok('ink') + ';text-align:left;letter-spacing:0;text-transform:none;' + (css || '');
    if (text != null) node.textContent = text;
    return node;
  }

  function svg(viewBox, paths, size, opts) {
    var node = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var o = opts || {};
    node.setAttribute('viewBox', viewBox);
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('fill', o.fill || 'none');
    node.setAttribute('stroke', o.stroke || 'currentColor');
    node.setAttribute('stroke-width', o.width || '1.6');
    node.setAttribute('stroke-linecap', 'round');
    node.setAttribute('stroke-linejoin', 'round');
    node.style.cssText = 'display:block;flex:0 0 auto;width:' + size + 'px;height:' + size + 'px';
    [].concat(paths).forEach(function (d) {
      var path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      node.appendChild(path);
    });
    return node;
  }
  var STAR_PATH = 'M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z';
  function starSvg(filled, size) {
    return svg('0 0 24 24', STAR_PATH, size, filled ? { fill: 'currentColor', width: '0' } : { width: '1.6' });
  }
  function lockSvg() {
    return svg('0 0 12 12', ['M3 5.5h6v4.5H3z', 'M4.2 5.5V4a1.8 1.8 0 013.6 0v1.5'], 11, { fill: 'currentColor', width: '0' });
  }

  function announce(message) {
    var live = doc.querySelector('[data-trace-page-live-region]');
    if (!live || !message) return;
    live.textContent = '';
    setTimeout(function () { live.textContent = message; }, 0);
  }

  function reducedMotion() {
    try { return root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; }
  }

  function now() { return Date.now(); }

  function sendMessage(message, timeoutMs) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(value) { if (!settled) { settled = true; resolve(value); } }
      setTimeout(function () { done(null); }, timeoutMs || 4000);
      try {
        var maybe = ext.runtime.sendMessage(message, function (response) {
          if (ext.runtime && ext.runtime.lastError) { done(null); return; }
          done(response);
        });
        if (maybe && typeof maybe.then === 'function') maybe.then(done, function () { done(null); });
      } catch (_) {
        done(null);
      }
    });
  }

  // ---------------------------------------------------------------------
  // Story page: chapters, paragraphs and where you are
  // ---------------------------------------------------------------------

  function siteOf(host) {
    host = String(host || '').toLowerCase();
    if (/(^|\.)fanfiction\.net$/.test(host)) return 'ffn';
    if (/(^|\.)archiveofourown\.(org|gay)$/.test(host) || host === 'archive.transformativeworks.org' || host === 'ao3.org') return 'ao3';
    return null;
  }

  function ao3ChapterOptions() {
    var select = doc.querySelector('#selected_id');
    if (!select || !select.options) return [];
    return Array.prototype.filter.call(select.options, function (option) {
      var value = String(option.value || '').trim();
      return /^[0-9]+$/.test(value);
    });
  }

  function chapterFromId(id) {
    var match = String(id || '').match(/^chapter-(\d+)$/);
    return match ? Number(match[1]) : null;
  }

  function detectStory(loc) {
    var site = siteOf(loc.hostname);
    if (!site) return null;
    var path = loc.pathname || '';
    var bodies = [];
    if (site === 'ao3') {
      var work = path.match(/^\/works\/([1-9][0-9]{0,19})(?:\/chapters\/([0-9]+))?\/?$/);
      if (!work) return null;
      var entire = /(?:^|[?&])view_full_work=true(?:&|$)/.test(loc.search || '');
      var options = ao3ChapterOptions();
      var articles = doc.querySelectorAll("#chapters .userstuff[role='article'], #chapters [role='article'].userstuff");
      if (entire && articles.length) {
        Array.prototype.forEach.call(articles, function (body, index) {
          var holder = body.closest ? body.closest(".chapter[id^='chapter-']") : null;
          var ch = (holder && chapterFromId(holder.id)) || index + 1;
          var link = holder && holder.querySelector("h3.title a[href*='/chapters/']");
          var cid = link ? (String(link.getAttribute('href')).match(/\/chapters\/([0-9]+)/) || [])[1] : null;
          bodies.push({ el: body, ch: ch, cid: cid || null });
        });
      } else {
        var body = articles[0] || doc.querySelector('#chapters > .userstuff') || doc.querySelector('#chapters .userstuff');
        if (!body) return null;
        var ch = 1;
        var cid = work[2] || null;
        if (options.length) {
          var index = -1;
          for (var i = 0; i < options.length; i++) {
            if (cid ? options[i].value === cid : options[i].selected) { index = i; break; }
          }
          if (index >= 0) { ch = index + 1; cid = options[index].value; }
        }
        bodies.push({ el: body, ch: ch, cid: cid });
      }
      return {
        site: 'ao3', workId: work[1], workKey: 'ao3:' + work[1], entire: entire && bodies.length > 1,
        bodies: bodies, options: options
      };
    }
    var ffn = path.match(/^\/s\/([1-9][0-9]{0,19})(?:\/([0-9]+))?(\/[^/]*)?/);
    if (!ffn) return null;
    var text = doc.querySelector('#storytext') || doc.querySelector('#storycontent') || doc.querySelector('#storytextp');
    if (!text) return null;
    var chapter = Number(ffn[2]) >= 1 ? Number(ffn[2]) : 1;
    bodies.push({ el: text, ch: chapter, cid: null });
    return {
      site: 'ffn', workId: ffn[1], workKey: 'ffn:' + ffn[1], entire: false, bodies: bodies,
      slug: ffn[3] && ffn[3] !== '/' ? ffn[3] : ''
    };
  }

  function paragraphsOf(body) {
    if (!body) return [];
    if (body.__traceParagraphs && body.__traceParagraphs.length) return body.__traceParagraphs;
    var list = Array.prototype.slice.call(body.querySelectorAll('p'));
    if (list.length < 2) {
      list = Array.prototype.filter.call(body.children, function (child) {
        return !/^(H[1-6]|SCRIPT|STYLE)$/.test(child.tagName) && !(child.classList && child.classList.contains('landmark'));
      });
    }
    body.__traceParagraphs = list;
    return list;
  }

  function countWords(body) {
    if (!body) return 0;
    if (typeof body.__traceWordCount === 'number') return body.__traceWordCount;
    var count = (String(body.textContent || '').match(/\S+/g) || []).length;
    body.__traceWordCount = count;
    return count;
  }

  function readingLine() {
    return Math.round((root.innerHeight || 800) * 0.2);
  }

  // Where the reading line (a fifth of the way down the screen) falls: which
  // chapter, which paragraph and how far through each.
  function locate(story) {
    if (!story || !story.bodies.length) return null;
    var line = readingLine();
    var chosen = null;
    var rect = null;
    for (var i = 0; i < story.bodies.length; i++) {
      var r = story.bodies[i].el.getBoundingClientRect();
      if (r.bottom > line) { chosen = story.bodies[i]; rect = r; break; }
    }
    if (!chosen) {
      chosen = story.bodies[story.bodies.length - 1];
      rect = chosen.el.getBoundingClientRect();
    }
    var height = Math.max(1, rect.bottom - rect.top);
    var cf = clamp01((line - rect.top) / height);
    var paragraphs = paragraphsOf(chosen.el);
    var p = 0;
    var f = 0;
    if (paragraphs.length) {
      p = paragraphs.length - 1;
      f = 1;
      for (var j = 0; j < paragraphs.length; j++) {
        var pr = paragraphs[j].getBoundingClientRect();
        if (pr.bottom > line) {
          p = j;
          f = clamp01((line - pr.top) / Math.max(1, pr.bottom - pr.top));
          break;
        }
      }
    }
    return {
      body: chosen, rect: rect,
      place: { ch: chosen.ch, cid: chosen.cid || undefined, p: p, f: f, n: paragraphs.length, cf: cf, t: now() }
    };
  }

  function bodyForChapter(story, ch) {
    for (var i = 0; i < story.bodies.length; i++) if (story.bodies[i].ch === ch) return story.bodies[i];
    return null;
  }

  function scrollToPlace(story, place) {
    var body = bodyForChapter(story, place.ch);
    if (!body) return false;
    var target = placeTarget(place, paragraphsOf(body.el).length);
    var y;
    if (target.exact) {
      var pr = paragraphsOf(body.el)[target.paragraph].getBoundingClientRect();
      y = pr.top + target.fraction * (pr.bottom - pr.top);
    } else {
      var r = body.el.getBoundingClientRect();
      y = r.top + target.chapterFraction * (r.bottom - r.top);
    }
    var top = Math.max(0, Math.round((root.scrollY || root.pageYOffset || 0) + y - readingLine()));
    try { root.scrollTo(0, top); } catch (_) { return false; }
    return true;
  }

  function chapterUrl(story, ch) {
    if (story.site === 'ao3') {
      var option = story.options && story.options[ch - 1];
      if (!option) return null;
      return '/works/' + story.workId + '/chapters/' + option.value + PLACE_MARK;
    }
    return '/s/' + story.workId + '/' + ch + (story.slug || '') + PLACE_MARK;
  }

  // ---------------------------------------------------------------------
  // Story page: the bottom bar
  // ---------------------------------------------------------------------

  var TRACE_OPEN_MARK = '#trace-open';
  var PLACE_MARK = '#trace-place';
  var LOOK_MARK = '#trace-look';
  var BAR_ATTR = 'data-trace-place-bar';
  var BAR_HIDE_AFTER_SCROLL_PX = 120;

  function bookmarkGlyph() { return svg('0 0 16 16', 'M4 2.5h8v11l-4-3-4 3z', 16); }
  function arrowDownGlyph() { return svg('0 0 12 12', ['M6 2v8', 'M2.5 6.5L6 10l3.5-3.5'], 12, { width: '1.8' }); }
  function arrowRightGlyph() { return svg('0 0 12 12', ['M2 6h8', 'M6.5 2.5L10 6l-3.5 3.5'], 12, { width: '1.8' }); }
  function closeGlyph() { return svg('0 0 12 12', ['M2.5 2.5l7 7', 'M9.5 2.5l-7 7'], 12); }

  var bar = null;
  function removeBar() {
    if (!bar) return;
    var node = bar.node;
    bar.cleanup();
    bar = null;
    if (node.parentNode) node.parentNode.removeChild(node);
  }

  // opts: { kind: 'place'|'continue', title, detail, progress, action, actionLabel, onAction, href }
  function showBar(opts) {
    removeBar();
    if (!doc.body) return null;
    var node = el('div',
      'position:fixed;z-index:2147483000;left:max(10px,env(safe-area-inset-left));right:max(10px,env(safe-area-inset-right));'
      + 'bottom:max(12px,env(safe-area-inset-bottom));max-width:560px;margin:0 auto;display:flex;align-items:center;gap:10px;'
      + 'padding:8px 4px 8px 12px;background:' + tok('surface') + ';border-radius:16px;-webkit-font-smoothing:antialiased;'
      + 'box-shadow:0 0 0 1px color-mix(in srgb,' + tok('rule') + ' 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35);'
      + (reducedMotion() ? '' : 'animation:traceFinishArrive .3s ease-out both;'));
    node.setAttribute(BAR_ATTR, opts.kind);
    node.setAttribute('role', 'group');
    node.setAttribute('aria-label', opts.kind === 'continue' ? 'Trace: your chapter' : 'Trace: where you stopped');
    var icon = el('span', 'display:flex;align-items:center;justify-content:center;flex:0 0 auto;width:30px;height:30px;border-radius:9px;'
      + 'background:color-mix(in srgb,' + tok('teal') + ' 12%,' + tok('surface') + ');color:' + tok('teal') + ';');
    icon.appendChild(bookmarkGlyph());
    var text = el('div', 'flex:1;min-width:0;');
    var title = el('div', 'font:600 ' + px(14) + '/1.3 ' + FONT + ';color:' + tok('ink') + ';', opts.title);
    title.setAttribute('data-trace-place-title', '1');
    text.appendChild(title);
    if (opts.detail) {
      var detail = el('div', 'font:400 ' + px(13) + '/1.35 ' + FONT + ';color:' + tok('secondary') + ';font-variant-numeric:tabular-nums;', opts.detail);
      detail.setAttribute('data-trace-place-detail', '1');
      text.appendChild(detail);
    }
    if (typeof opts.progress === 'number') {
      var track = el('div', 'position:relative;height:3px;border-radius:2px;margin-top:6px;overflow:hidden;background:' + tok('raised') + ';');
      track.setAttribute('aria-hidden', 'true');
      track.appendChild(el('div', 'position:absolute;left:0;top:0;bottom:0;border-radius:2px;width:' + Math.round(clamp01(opts.progress) * 100) + '%;background:' + tok('teal') + ';'));
      text.appendChild(track);
    }
    var action = el(opts.href ? 'a' : 'button',
      'display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;min-height:44px;padding:0 14px;border-radius:12px;cursor:pointer;'
      + 'background:' + tok('teal') + ';color:' + tok('surface') + ';font:600 ' + px(15) + '/1 ' + FONT + ';text-decoration:none;');
    action.setAttribute('data-trace-place-action', opts.kind);
    if (opts.href) action.href = opts.href;
    else action.type = 'button';
    action.appendChild(doc.createTextNode(opts.actionLabel));
    action.appendChild(opts.kind === 'continue' ? arrowRightGlyph() : arrowDownGlyph());
    if (opts.actionAria) action.setAttribute('aria-label', opts.actionAria);
    action.addEventListener('click', function (event) {
      if (typeof opts.onAction === 'function') {
        if (!opts.href) event.preventDefault();
        opts.onAction();
      }
    });
    // A 44 pt target that takes the room of the old 40 pt one (2 pt into
    // the gap and the padding on each side), so the × doesn't move.
    var close = el('button', 'display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:44px;height:44px;margin:0 -2px;cursor:pointer;background:transparent;color:' + tok('tertiary') + ';');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.setAttribute('data-trace-place-close', '1');
    close.appendChild(closeGlyph());
    close.addEventListener('click', function (event) {
      event.preventDefault();
      removeBar();
    });
    node.appendChild(icon);
    node.appendChild(text);
    node.appendChild(action);
    node.appendChild(close);
    ensureMotion();
    doc.body.appendChild(node);

    var startY = root.scrollY || root.pageYOffset || 0;
    function onScroll() {
      var y = root.scrollY || root.pageYOffset || 0;
      if (Math.abs(y - startY) > BAR_HIDE_AFTER_SCROLL_PX) removeBar();
    }
    root.addEventListener('scroll', onScroll, { passive: true });
    bar = {
      node: node,
      kind: opts.kind,
      cleanup: function () { root.removeEventListener('scroll', onScroll); }
    };
    announce(opts.title + (opts.detail ? ', ' + opts.detail : ''));
    return node;
  }

  function ensureMotion() {
    if (doc.getElementById('trace-finish-motion') || doc.getElementById('trace-reading-motion')) return;
    var style = doc.createElement('style');
    style.id = 'trace-reading-motion';
    style.textContent = '@keyframes traceFinishArrive{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}'
      + '[' + BAR_ATTR + '] :focus-visible,[data-trace-end-card] :focus-visible{outline:3px solid ' + tok('teal') + '!important;outline-offset:2px!important}';
    (doc.head || doc.documentElement).appendChild(style);
  }

  // ---------------------------------------------------------------------
  // Story page: remembering, offering and jumping
  // ---------------------------------------------------------------------

  var IDLE_MS = 90000;
  var SAVE_DELAY_MS = 1500;
  var SETTLE_MS = 700;
  var NEAR_TOP_SHARE = 0.5;

  var page = {
    story: null,
    places: null,
    place: null,
    view: null,
    opened: false,
    offered: false,
    settled: false,
    scrolledSinceLoad: false,
    saveTimer: null,
    lastInteraction: 0,
    paceTimer: null,
    paceState: [],
    sheetPositions: []
  };

  function markFromUrl() {
    try {
      var hash = root.location.hash;
      if (hash === TRACE_OPEN_MARK) return 'open';
      if (hash === PLACE_MARK) {
        root.history.replaceState(root.history.state, '', root.location.pathname + root.location.search);
        return 'place';
      }
    } catch (_) {}
    return null;
  }

  // Private Browsing (once the reader allows Trace there): Trace keeps no
  // place and no pace from a private tab, as the story sheet says there.
  function inPrivateBrowsing() {
    try {
      return !!(ext && ext.extension && ext.extension.inIncognitoContext === true);
    } catch (_) {
      return false;
    }
  }

  // #trace-look, or the load AO3's adult-content Continue leads to after it: see collector.js.
  var openedToLook = (function () {
    try {
      if (root.top !== root) return false;
      if (root.location.hash === LOOK_MARK) return true;
      var page = JSON.parse(root.sessionStorage.getItem('traceLookPage') || 'null');
      if (!page || root.location.hash) return false;
      var work = /\/works\/([1-9]\d{0,19})(?:\/|$)/.exec(root.location.pathname);
      var age = Date.now() - page.at;
      return !!work && page.work === work[1] && age >= 0 && age < 10 * 60 * 1000
        && (new URLSearchParams(root.location.search).get('view_adult') === 'true' || arrivedByRedirect());
    } catch (_) { return false; }
  })();

  function arrivedByRedirect() {
    try {
      var nav = root.performance.getEntriesByType('navigation')[0];
      return !!nav && nav.redirectCount > 0;
    } catch (_) { return false; }
  }

  function savesNothingHere() { return openedToLook || inPrivateBrowsing(); }

  function savePlaceSoon() {
    if (page.saveTimer) clearTimeout(page.saveTimer);
    page.saveTimer = setTimeout(savePlaceNow, SAVE_DELAY_MS);
  }

  function savePlaceNow() {
    if (page.saveTimer) { clearTimeout(page.saveTimer); page.saveTimer = null; }
    var story = page.story;
    if (!story || !page.scrolledSinceLoad || (bar && bar.kind) || savesNothingHere()) return;
    var where = locate(story);
    if (!where) return;
    var place = cleanPlace(where.place);
    if (!place) return;
    // Still above the chapter text (the header, the notes, the first lines):
    // that's never offered back, so it mustn't replace a place that would be.
    if (place.cf < PLACE_MIN_SHARE) return;
    page.place = place;
    storageUpdate(KEYS.places, function (current) {
      return rememberPlace(current, story.workKey, place, PLACE_CAP);
    }).then(redecorateSheets);
  }

  function noteInteraction() {
    page.lastInteraction = now();
    if (page.story) startPace();
  }

  function onScroll() {
    noteInteraction();
    if (!page.settled) return;
    page.scrolledSinceLoad = true;
    savePlaceSoon();
  }

  function onHide(event) {
    if (doc.visibilityState === 'hidden' || (event && event.type === 'pagehide')) savePlaceNow();
  }

  function entryChapter(view) {
    if (!view || !view.chapters) return null;
    var ch = Number(view.chapters.current);
    return ch >= 1 ? Math.floor(ch) : null;
  }

  function inProgress(status) {
    return status === 'READING' || status === 'CAUGHT_UP' || status === 'PAUSED';
  }

  function pageChapterRange(story) {
    var min = Infinity;
    var max = 0;
    story.bodies.forEach(function (b) { min = Math.min(min, b.ch); max = Math.max(max, b.ch); });
    return { min: min, max: max };
  }

  function jumpTo(place) {
    removeBar();
    if (!scrollToPlace(page.story, place)) return false;
    page.scrolledSinceLoad = true;
    noteInteraction();
    return true;
  }

  // Decides once, after the page has settled, whether to offer your place.
  function considerOffer() {
    if (page.offered || !page.settled || !page.story || page.places === null) return;
    var story = page.story;
    var place = page.place;
    var here = place && bodyForChapter(story, place.ch);
    if (page.opened && here && placeWorthOffering(place)) {
      page.offered = true;
      jumpTo(place);
      return;
    }
    var y = root.scrollY || root.pageYOffset || 0;
    if (y > (root.innerHeight || 800) * NEAR_TOP_SHARE || page.scrolledSinceLoad) {
      page.offered = true;
      return;
    }
    if (here && placeWorthOffering(place)) {
      page.offered = true;
      var exact = placeTarget(place, paragraphsOf(here.el).length).exact;
      showBar({
        kind: 'place',
        title: 'Where you stopped',
        detail: placeSummary(place, now(), exact),
        progress: place.cf,
        actionLabel: 'Jump',
        actionAria: 'Jump to where you stopped',
        onAction: function () {
          if (jumpTo(place)) announce('Back where you stopped.');
        }
      });
      return;
    }
    if (story.entire) { page.offered = true; return; }
    // You're further on than this chapter: offer the way back.
    var view = page.view;
    var status = view ? view.status : null;
    if (view === null) return; // wait for the Library to answer
    if (status === 'FINISHED' || status === 'DROPPED') { page.offered = true; return; }
    var target = inProgress(status) ? entryChapter(view) : null;
    if (!target && !status && place) target = place.ch;
    var range = pageChapterRange(story);
    if (!target || target <= range.max) { page.offered = true; return; }
    var href = chapterUrl(story, target);
    if (!href) { page.offered = true; return; }
    page.offered = true;
    var placeThere = place && place.ch === target && placeWorthOffering(place) ? place : null;
    showBar({
      kind: 'continue',
      title: 'You’re on Chapter ' + target,
      detail: placeThere ? placePercent(placeThere) + '% in · ' + dayLabel(placeThere.t, now()) : '',
      progress: placeThere ? placeThere.cf : undefined,
      actionLabel: 'Continue',
      actionAria: 'Continue at Chapter ' + target,
      href: href
    });
  }

  function settle() {
    if (page.settled) return;
    page.settled = true;
    considerOffer();
  }

  function startPace() {
    if (page.paceTimer) return;
    page.paceTimer = setInterval(paceTick, 1000);
  }

  function paceStateFor(body) {
    for (var i = 0; i < page.paceState.length; i++) if (page.paceState[i].body === body) return page.paceState[i];
    var state = { body: body, startCf: null, ms: 0, done: false };
    page.paceState.push(state);
    return state;
  }

  // Counts a second of reading when the page is in front and you've moved it
  // lately. A chapter's words and time are kept once you reach its end.
  function paceTick() {
    if (!page.story) return;
    if (now() - page.lastInteraction > IDLE_MS) {
      // Idle: stop counting until you touch the page again.
      clearInterval(page.paceTimer);
      page.paceTimer = null;
      return;
    }
    if (doc.visibilityState === 'hidden') return;
    var where = locate(page.story);
    if (!where) return;
    var rect = where.rect;
    var line = readingLine();
    if (rect.top > line || rect.bottom < line) return;
    var state = paceStateFor(where.body.el);
    if (state.done) return;
    if (state.startCf === null) state.startCf = where.place.cf;
    state.ms += 1000;
    if (rect.bottom <= (root.innerHeight || 800) * 0.95) {
      state.done = true;
      var words = Math.round(countWords(where.body.el) * Math.max(0, where.place.cf - state.startCf));
      var sample = { w: words, ms: state.ms, t: now() };
      if (paceSampleCounts(sample) && !savesNothingHere()) {
        storageUpdate(KEYS.pace, function (current) { return addPaceSample(current, sample); })
          .then(function (pace) { cachedPace = cleanPace(pace); redecorateSheets(); });
      }
    }
  }

  function startStory(story) {
    page.story = story;
    page.opened = markFromUrl() !== null;
    root.addEventListener('scroll', onScroll, { passive: true });
    ['touchstart', 'pointerdown', 'wheel', 'keydown'].forEach(function (type) {
      doc.addEventListener(type, noteInteraction, { capture: true, passive: true });
    });
    doc.addEventListener('visibilitychange', onHide);
    root.addEventListener('pagehide', onHide);
    storageGet(KEYS.places).then(function (raw) {
      page.places = cleanPlaces(raw);
      page.place = page.places[story.workKey] || null;
      considerOffer();
      redecorateSheets();
    });
    loadPace().then(redecorateSheets);
    var wait = function () { setTimeout(settle, SETTLE_MS); };
    if (doc.readyState === 'complete') wait();
    else root.addEventListener('load', wait, { once: true });
    // Some pages never fire load (a slow image); settle anyway.
    setTimeout(settle, 3000);
  }

  // ---------------------------------------------------------------------
  // Story sheet: "· 46% in" and time left
  // ---------------------------------------------------------------------

  var cachedPace = null;
  function loadPace() {
    return storageGet(KEYS.pace).then(function (raw) { cachedPace = cleanPace(raw); return cachedPace; });
  }

  function storyWordCount() {
    var dd = doc.querySelector('dl.work.meta dd.words, dl.stats dd.words, dd.stats dd.words');
    if (dd) return parseCount(dd.textContent);
    var profile = doc.querySelector('#profile_top') || doc.querySelector('#content');
    var match = profile && String(profile.textContent || '').match(/Words:\s*([\d,.]+\s*[kK]?)/i);
    return match ? parseCount(match[1]) : null;
  }

  function postedChapterCount() {
    var dd = doc.querySelector('dl.work.meta dd.chapters, dl.stats dd.chapters, dd.stats dd.chapters');
    if (dd) {
      var n = Number((String(dd.textContent).match(/(\d+)\s*\//) || [])[1]);
      return n >= 1 ? n : null;
    }
    var profile = doc.querySelector('#profile_top') || doc.querySelector('#content');
    var match = profile && String(profile.textContent || '').match(/Chapters:\s*(\d+)/i);
    if (match) return Number(match[1]);
    return page.story && page.story.site === 'ffn' ? 1 : null;
  }

  function sheetChapter(position) {
    var big = position.querySelector('.big');
    var match = big && String(big.textContent || '').match(/Chapter\s+(\d+)/i);
    return match ? Number(match[1]) : null;
  }

  function decorateSheetPosition(position, workKey) {
    if (!position || !position.querySelector) return;
    if (page.sheetPositions.indexOf(position) < 0) {
      page.sheetPositions = page.sheetPositions.filter(function (p) { return p.isConnected; });
      page.sheetPositions.push(position);
    }
    if (!page.story || page.story.workKey !== workKey) return;
    var old = position.querySelectorAll('[data-trace-place-in], [data-trace-pace-left]');
    Array.prototype.forEach.call(old, function (node) { node.parentNode.removeChild(node); });

    var shown = sheetChapter(position);
    var place = page.place;
    var status = page.view && page.view.status;
    if (place && shown === place.ch && placeWorthOffering(place) && status !== 'FINISHED') {
      var small = position.querySelector('.sm');
      if (small) {
        var inChapter = el('span', 'font:inherit;color:inherit;', ' · ' + placePercent(place) + '% in');
        inChapter.setAttribute('data-trace-place-in', '1');
        small.appendChild(inChapter);
      }
    }

    var wpm = paceWordsPerMinute(cachedPace);
    if (!wpm || status === 'FINISHED' || status === 'DROPPED' || status === 'CAUGHT_UP') return;
    var started = !!(shown && status && status !== 'SAVED');
    var chapter = started ? shown : 1;
    var fraction = started && place && place.ch === shown ? place.cf : 0;
    var left = storyWordsLeft(storyWordCount(), postedChapterCount(), chapter, fraction);
    var text = timeLeftLine(left, wpm, started);
    if (!text) return;
    var lineNode = el('div', 'font:400 ' + px(13) + '/1.35 ' + FONT + ';color:' + tok('secondary') + ';', text);
    lineNode.setAttribute('data-trace-pace-left', '1');
    position.appendChild(lineNode);
  }

  function redecorateSheets() {
    if (!page.story) return;
    page.sheetPositions = page.sheetPositions.filter(function (p) { return p.isConnected; });
    page.sheetPositions.forEach(function (position) { decorateSheetPosition(position, page.story.workKey); });
  }

  // From the collector: this story's Library entry, once it's known.
  function storyView(info) {
    if (!page.story || !info || info.workKey !== page.story.workKey) return;
    page.view = {
      status: canonicalStatus(info.status),
      chapters: info.chapters && typeof info.chapters === 'object' ? info.chapters : null
    };
    considerOffer();
    redecorateSheets();
  }

  // ---------------------------------------------------------------------
  // End-of-story card
  // ---------------------------------------------------------------------

  var CARD_ATTR = 'data-trace-end-card';

  function starButtonCss(disabled) {
    return 'display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin:0 -4px;padding:0;'
      + 'border:0;border-radius:8px;background:transparent;color:' + tok('authored') + ';cursor:' + (disabled ? 'wait' : 'pointer') + ';'
      + (disabled ? 'opacity:.62;' : '');
  }

  function ratingSection(opts, onFirstTap) {
    var section = el('div', 'display:flex;flex-direction:column;gap:2px;padding:10px 14px 6px;background:' + tok('record-well')
      + ';border-top:1px solid ' + tok('rule') + ';');
    section.setAttribute('data-trace-end-card-rating', '1');
    var head = el('div', 'display:flex;align-items:center;gap:6px;font:500 ' + px(13) + '/1.3 ' + FONT + ';color:' + tok('private-record') + ';');
    head.appendChild(lockSvg());
    var question = el('span', 'font:inherit;color:inherit;', opts.kind === 'finished' ? 'How was it?' : 'Rate it so far');
    question.id = 'trace-end-card-question-' + Math.floor(Math.random() * 1e9);
    head.appendChild(question);
    head.appendChild(el('span', 'margin-left:auto;font:400 ' + px(12) + '/1.3 ' + FONT + ';color:' + tok('private-record') + ';', 'Only you'));
    section.appendChild(head);

    var row = el('div', 'display:flex;align-items:center;flex-wrap:wrap;padding-left:4px;');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-labelledby', question.id);
    var message = el('span', 'margin-left:12px;font:500 ' + px(13) + '/1.3 ' + FONT + ';color:' + tok('secondary') + ';');
    message.setAttribute('data-trace-end-card-message', '1');
    var current = Math.max(0, Math.min(5, Math.floor(Number(opts.rating) || 0)));
    var tapped = false;

    function render(disabled) {
      while (row.firstChild) row.removeChild(row.firstChild);
      for (var i = 1; i <= 5; i++) {
        var star = el('button', starButtonCss(disabled));
        star.type = 'button';
        star.setAttribute('data-trace-end-card-star', String(i));
        star.setAttribute('aria-label', current === i ? 'Clear rating of ' + i + ' out of 5' : 'Rate ' + i + ' out of 5');
        star.setAttribute('aria-pressed', current === i ? 'true' : 'false');
        star.disabled = disabled === true;
        star.appendChild(starSvg(i <= current, 24));
        star.addEventListener('click', choose);
        row.appendChild(star);
      }
      row.appendChild(message);
    }

    function choose(event) {
      event.preventDefault();
      event.stopPropagation();
      if (this.disabled) return;
      var picked = Number(this.getAttribute('data-trace-end-card-star'));
      if (!(picked >= 1 && picked <= 5)) return;
      if (!tapped) { tapped = true; onFirstTap(); }
      var previous = current;
      var next = current === picked ? 0 : picked;
      current = next;
      message.style.color = tok('secondary');
      message.textContent = 'Saving…';
      render(true);
      opts.rate(next, function (ok) {
        if (!ok) {
          current = previous;
          message.style.color = tok('warning');
          message.textContent = 'Couldn’t save. Try again.';
          render(false);
          announce('Couldn’t save your rating. Try again.');
          return;
        }
        message.textContent = next > 0 ? 'Saved' : 'Cleared';
        render(false);
        announce(next > 0 ? 'Rating saved as ' + next + ' of 5.' : 'Rating cleared.');
      });
    }

    render(false);
    section.appendChild(row);
    return section;
  }

  function seriesSection(next, statusLine) {
    var section = el('div', 'display:flex;align-items:center;gap:12px;padding:10px 14px;border-top:1px solid ' + tok('rule') + ';');
    section.setAttribute('data-trace-end-card-next', next.workKey);
    var text = el('div', 'flex:1;min-width:0;');
    var lead = 'Next in ' + (next.series || 'this series') + (next.part ? ' · Part ' + next.part : '');
    text.appendChild(el('div', 'font:400 ' + px(13) + '/1.35 ' + FONT + ';color:' + tok('secondary') + ';overflow-wrap:anywhere;', lead));
    if (statusLine) {
      text.appendChild(el('div', 'font:500 ' + px(14) + '/1.35 ' + FONT + ';color:' + tok('ink') + ';', statusLine));
    }
    var link = el('a', 'display:inline-flex;align-items:center;flex:0 0 auto;min-height:44px;padding:0 14px;border-radius:12px;'
      + 'background:' + tok('teal') + ';color:' + tok('surface') + ';font:600 ' + px(15) + '/1 ' + FONT + ';text-decoration:none;cursor:pointer;', 'Read next');
    link.href = next.href;
    link.setAttribute('aria-label', 'Read next: ' + lead);
    section.appendChild(text);
    section.appendChild(link);
    return section;
  }

  function lookUpNext(next) {
    return sendMessage({ type: 'TRACE_ACCOUNT_PROJECTION_GET', workKeys: [next.workKey] }, 3000).then(function (response) {
      if (!response || response.ok !== true || !response.projection || !response.projection.entries) return { known: false, entry: null };
      return { known: true, entry: response.projection.entries[next.workKey] || null };
    });
  }

  // opts: { kind: 'finished'|'caughtup', workKey, rating, rate(rating, done(ok)) }
  function attachEndCard(node, opts) {
    if (!node || !node.getAttribute || !opts) return null;
    if (!node.hasAttribute('data-trace-finish-done') || node.style.position === 'fixed') return null;
    if (node.querySelector('[' + CARD_ATTR + ']')) return null;
    var card = el('div', 'display:block;');
    card.setAttribute(CARD_ATTR, opts.kind === 'finished' ? 'finished' : 'caughtup');
    var canRate = typeof opts.rate === 'function';
    var series = siteOf(root.location.hostname) === 'ao3' ? seriesNextFrom(doc, root.location.href) : null;

    var undoWatch = null;
    if (typeof MutationObserver === 'function') {
      undoWatch = new MutationObserver(function () {
        if (/undone/i.test(node.getAttribute('aria-label') || '')) {
          if (card.parentNode) card.parentNode.removeChild(card);
          undoWatch.disconnect();
        }
      });
      undoWatch.observe(node, { attributes: true, attributeFilter: ['aria-label'] });
    }

    var ratingReady = canRate ? storageGet(KEYS.endCard) : Promise.resolve(null);
    ratingReady.then(function (state) {
      if (!node.isConnected || !canRate || !endCardAsksRating(state, opts.rating)) return;
      ensureMotion();
      card.insertBefore(ratingSection(opts, function () {
        storageSet(KEYS.endCard, { ignored: 0 });
      }), card.firstChild);
      if (!card.parentNode) node.appendChild(card);
      // Counted as passed over until a star is tapped.
      if (!(Number(opts.rating) > 0)) {
        storageUpdate(KEYS.endCard, function (current) {
          return { ignored: cleanEndCardState(current).ignored + 1 };
        });
      }
    });

    if (series && series.workKey !== opts.workKey) {
      lookUpNext(series).then(function (found) {
        var line = seriesNextStatusLine(found.entry, found.known);
        if (line === null || !node.isConnected) return;
        card.appendChild(seriesSection(series, line));
        if (!card.parentNode) node.appendChild(card);
      });
    }
    return card;
  }

  // ---------------------------------------------------------------------
  // Lists: hide stories you've read or by their tags, and time at your pace
  // ---------------------------------------------------------------------

  var READ_ROW_ATTR = 'data-trace-read-hidden';
  var READ_LINE_ATTR = 'data-trace-read-line';
  // showing: the reader pressed Show, until the page is loaded again.
  // unread: stories this page has already shown with an unread status.
  // read: the rows hidden for being read. hiddenTags: the reader's setting.
  var listState = { generation: 0, showing: false, unread: {}, read: [], hiddenTags: cleanHiddenTags(null) };
  var REASON_ATTR = 'data-trace-tag-reason';
  var OWN_PAGE_ATTR = 'data-trace-tag-own-page';

  // A rule instead of an inline style, so it never mixes with the styles Hide
  // saves and puts back on the same row.
  function ensureReadStyle() {
    if (doc.getElementById('trace-read-style')) return;
    var style = doc.createElement('style');
    style.id = 'trace-read-style';
    // The button is as small as its word. Around it is a 44 px target, set
    // lower than the word to stay clear of the links in AO3's heading.
    style.textContent = '[' + READ_ROW_ATTR + ']{display:none!important}'
      + '[' + READ_LINE_ATTR + '] button::after{content:"";position:absolute;inset:-9px -8px -18px}'
      + '[' + REASON_ATTR + '] button::after{content:"";position:absolute;inset:-6px -8px}'
      + '[' + READ_LINE_ATTR + '] :focus-visible,[' + REASON_ATTR + '] :focus-visible{outline:3px solid ' + tok('teal') + '!important;outline-offset:2px!important}';
    (doc.head || doc.documentElement).appendChild(style);
  }

  function listContainerFor(row) {
    if (row.parentElement && /^(OL|UL)$/.test(row.parentElement.tagName)) return row.parentElement;
    return row;
  }

  // Under AO3's count of works ("1 - 20 of 4,812 Works in …"), or else right
  // above the first story.
  function placeReadLine(line, row, platform) {
    if (platform === 'ao3') {
      var headings = doc.querySelectorAll('#main h2.heading, #main h3.heading');
      for (var i = 0; i < headings.length; i++) {
        var heading = headings[i];
        if (/\d\s+(?:Works?|Found)\b/i.test(heading.textContent || '')
          && (heading.compareDocumentPosition(row) & 4)) {
          heading.parentNode.insertBefore(line, heading.nextSibling);
          return;
        }
      }
    }
    var container = listContainerFor(row);
    container.parentNode.insertBefore(line, container);
  }

  function readLineEl(onToggle) {
    var line = el('div', 'margin:4px 0 10px;font:400 ' + px(14) + '/1.4 ' + FONT + ';color:' + tok('secondary') + ';');
    line.setAttribute(READ_LINE_ATTR, '1');
    line.appendChild(el('span', 'font:inherit;color:inherit;'));
    line.appendChild(doc.createTextNode(' · '));
    line.appendChild(quietButton('', onToggle));
    return line;
  }

  function quietButton(label, onClick) {
    var button = el('button', 'position:relative;background:transparent;cursor:pointer;color:' + tok('teal') + ';font:500 ' + px(14) + '/1.4 ' + FONT + ';', label);
    button.type = 'button';
    button.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  // The stories on this page with one of the reader's tags, and why. AO3's own
  // lists only: FanFiction.net has no tags. Read from the page, with no need
  // for an account or an answer from Trace.
  function taggedRows() {
    listState.own = null;
    if (!listState.hiddenTags.on || !listState.hiddenTags.tags.length) return [];
    if (!/(?:^|\.)archiveofourown\.(?:org|gay)$|^archive\.transformativeworks\.org$/.test(root.location.hostname)) return [];
    if (!hidesReadHere('ao3', root.location)) return [];
    var tagged = [];
    // Worked out once, for a long list on a page of stories.
    var hidden = listState.hiddenTags.tags.map(function (item) { return { tag: item.tag, loose: item.loose, key: tagKey(item.tag) }; });
    var here = hiddenOnPage(hidden, tagOfPage(root.location));
    listState.own = here.own;
    Array.prototype.forEach.call(doc.querySelectorAll('li.work.blurb'), function (row) {
      var tags = Array.prototype.map.call(row.querySelectorAll('.fandoms a.tag, ul.tags a.tag'), function (tag) { return tag.textContent; })
        .filter(function (tag) { return !here.ignore || tagKey(tag) !== here.ignore; });
      var reasons = hiddenFor(tags, here.hidden);
      if (reasons.length) tagged.push({ row: row, platform: 'ao3', reasons: reasons });
    });
    return tagged;
  }

  function stopHiding(tag) {
    storageUpdate(KEYS.hiddenTags, function (raw) {
      var current = cleanHiddenTags(raw);
      return { on: current.on, tags: current.tags.filter(function (item) { return tagKey(item.tag) !== tagKey(tag); }) };
    }).then(function (value) {
      listState.hiddenTags = cleanHiddenTags(value);
      drawHiddenRows();
      announce('Stories with ' + tag + ' aren’t hidden any more.');
      var line = doc.querySelector('[' + READ_LINE_ATTR + '] button');
      if (line) line.focus();
    });
  }

  // At the top of a story the reader has asked to see again: which tag hides it.
  function reasonEl(reasons) {
    var box = el('div', 'margin:0 0 6px;font:400 ' + px(14) + '/1.4 ' + FONT + ';color:' + tok('secondary') + ';');
    box.setAttribute(REASON_ATTR, '1');
    reasons.forEach(function (reason) {
      var line = el('div', 'font:inherit;color:inherit;padding:2px 0;');
      line.appendChild(el('span', 'font:inherit;color:inherit;overflow-wrap:anywhere;', 'Hidden for '));
      line.firstChild.appendChild(el('strong', 'font:inherit;font-weight:600;color:' + tok('ink') + ';', reason.found));
      if (!reason.exact) line.firstChild.appendChild(doc.createTextNode(', from your “' + reason.tag + '”'));
      line.appendChild(doc.createTextNode(' · '));
      var button = quietButton('Stop hiding this tag', function () { stopHiding(reason.tag); });
      button.setAttribute('aria-label', 'Stop hiding ' + reason.tag);
      line.appendChild(button);
      box.appendChild(line);
    });
    return box;
  }

  // Hides or shows this page's read stories and those with the reader's tags,
  // and keeps one line about them. The line is changed in place, so a redraw
  // doesn't take the keyboard's focus.
  function drawHiddenRows() {
    var line = doc.querySelector('[' + READ_LINE_ATTR + ']');
    var tagged = taggedRows();
    var taggedOnly = tagged.map(function (info) { return info.row; });
    var read = listState.read.filter(function (info) { return taggedOnly.indexOf(info.row) < 0; });
    var all = tagged.concat(read);
    if (!all.length) listState.showing = false;
    var hide = listState.showing ? [] : all.map(function (info) { return info.row; });
    Array.prototype.forEach.call(doc.querySelectorAll('[' + READ_ROW_ATTR + ']'), function (row) {
      if (hide.indexOf(row) < 0) row.removeAttribute(READ_ROW_ATTR);
    });
    drawReasons(listState.showing ? tagged : []);
    drawOwnPage();
    if (!all.length) {
      if (line && line.parentNode) line.parentNode.removeChild(line);
      return;
    }
    ensureReadStyle();
    hide.forEach(function (row) { row.setAttribute(READ_ROW_ATTR, '1'); });
    if (!line) {
      line = readLineEl(function () {
        listState.showing = !listState.showing;
        drawHiddenRows();
        announce(line.textContent.split(' · ')[0] + '.');
      });
      // The first of them down the page, whichever setting hid it.
      var first = all.reduce(function (top, info) { return top.row.compareDocumentPosition(info.row) & 2 ? info : top; });
      placeReadLine(line, first.row, first.platform);
    }
    var copy = hiddenLineCopy(read.length, tagged.length, listState.showing, tagged.length === doc.querySelectorAll('li.work.blurb').length);
    line.firstChild.textContent = copy.text;
    line.lastChild.textContent = copy.action;
    line.lastChild.setAttribute('aria-label', copy.label);
  }

  // Says why a tag the reader hides is showing: this is its own page.
  function drawOwnPage() {
    var note = doc.querySelector('[' + OWN_PAGE_ATTR + ']');
    var row = listState.own && doc.querySelector('li.work.blurb');
    if (!row) {
      if (note) note.parentNode.removeChild(note);
      return;
    }
    if (!note) {
      note = el('div', 'margin:4px 0 10px;font:400 ' + px(14) + '/1.4 ' + FONT + ';color:' + tok('secondary') + ';overflow-wrap:anywhere;');
      note.setAttribute(OWN_PAGE_ATTR, '1');
      placeReadLine(note, row, 'ao3');
    }
    note.textContent = ownPageCopy(listState.own);
  }

  // Left alone where they already say the same, so a redraw keeps the focus.
  function drawReasons(tagged) {
    var rows = tagged.map(function (info) { return info.row; });
    Array.prototype.forEach.call(doc.querySelectorAll('[' + REASON_ATTR + ']'), function (box) {
      if (rows.indexOf(box.parentNode) < 0) box.parentNode.removeChild(box);
    });
    tagged.forEach(function (info) {
      var box = reasonEl(info.reasons);
      var old = info.row.querySelector('[' + REASON_ATTR + ']');
      if (old && old.textContent === box.textContent) return;
      if (old) old.parentNode.removeChild(old);
      info.row.insertBefore(box, info.row.firstChild);
    });
  }

  function rowWords(row, platform) {
    if (platform === 'ao3') {
      var dd = row.querySelector('dl.stats dd.words');
      return dd ? { words: parseCount(dd.textContent), after: dd } : null;
    }
    var meta = row.querySelector('.z-padtop2.xgray, .xgray.xcontrast_txt, .xgray, div.gray');
    if (!meta) return null;
    var match = String(meta.textContent || '').match(/words:\s*([\d,.]+\s*[kK]?)/i);
    return match ? { words: parseCount(match[1]), into: meta } : null;
  }

  function addPaceEstimates(rows, wpm) {
    Array.prototype.forEach.call(doc.querySelectorAll('[data-trace-pace-estimate]'), function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });
    if (!wpm) return;
    rows.forEach(function (info) {
      if (!info || !info.row || !info.row.isConnected) return;
      var spot = rowWords(info.row, info.platform);
      if (!spot || !spot.words) return;
      var text = formatListEstimate(minutesFor(spot.words, wpm));
      if (!text) return;
      if (spot.after) {
        var dd = doc.createElement('dd');
        dd.setAttribute('data-trace-pace-estimate', '1');
        dd.style.cssText = 'display:inline;margin:0 0 0 4px;padding:0;color:' + tok('teal') + ';font-weight:500;white-space:nowrap;';
        dd.textContent = text;
        spot.after.parentNode.insertBefore(dd, spot.after.nextSibling);
      } else if (spot.into) {
        var span = doc.createElement('span');
        span.setAttribute('data-trace-pace-estimate', '1');
        span.style.cssText = 'color:' + tok('teal') + ';font-weight:500;white-space:nowrap;';
        span.textContent = ' - ' + text;
        spot.into.appendChild(span);
      }
    });
  }

  // From the list overlay each time it draws a page. rows: [{ row, entry,
  // workKey, platform, newChapters, changedHere }]. options: hideRead, the
  // reader's setting; estimates, whether to add time at your pace; and status,
  // how the overlay reads an entry's status.
  function applyList(rows, options) {
    if (!Array.isArray(rows)) return;
    var opts = options || {};
    var generation = ++listState.generation;
    var infos = rows.filter(function (r) { return r && r.row; }).map(function (r) {
      var entry = r.entry || null;
      var info = {
        row: r.row, platform: r.platform, newChapters: r.newChapters === true,
        status: entry ? canonicalStatus(typeof opts.status === 'function' ? opts.status(entry) : entryCanonicalStatus(entry)) : null,
        hidden: !!(entry && entry.hidden)
      };
      if (info.status && !isRead(info)) listState.unread[r.workKey] = true;
      info.kept = r.changedHere === true || listState.unread[r.workKey] === true;
      return info;
    });
    listState.read = opts.hideRead === true
      ? readRows(infos).filter(function (info) { return hidesReadHere(info.platform, root.location); })
      : [];
    drawHiddenRows();
    if (opts.estimates === false) return;
    (cachedPace ? Promise.resolve(cachedPace) : loadPace()).then(function (pace) {
      if (generation === listState.generation) addPaceEstimates(infos, paceWordsPerMinute(pace));
    });
  }

  // ---------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------

  // Tags don't wait for Trace to answer, as read stories have to: a story the
  // reader doesn't want to see goes as soon as the page is there.
  function startHiddenTags() {
    if (!hidesReadHere('ao3', root.location)) return;
    var use = function (raw) {
      listState.hiddenTags = cleanHiddenTags(raw);
      drawHiddenRows();
    };
    storageGet(KEYS.hiddenTags).then(use);
    try {
      ext.storage.onChanged.addListener(function (changes, area) {
        if (area === 'local' && changes[KEYS.hiddenTags]) use(changes[KEYS.hiddenTags].newValue);
      });
    } catch (_) {}
  }

  function start() {
    if (root.top !== root) return;
    startHiddenTags();
    var story = detectStory(root.location);
    if (story) startStory(story);
  }

  root.TraceReading = {
    storyView: storyView,
    decorateSheetPosition: decorateSheetPosition,
    attachEndCard: attachEndCard,
    applyList: applyList,
    _rules: {
      KEYS: KEYS,
      PLACE_CAP: PLACE_CAP,
      cleanPlace: cleanPlace,
      rememberPlace: rememberPlace,
      placeTarget: placeTarget,
      placeWorthOffering: placeWorthOffering,
      placeSummary: placeSummary,
      dayLabel: dayLabel,
      addPaceSample: addPaceSample,
      paceSampleCounts: paceSampleCounts,
      paceWordsPerMinute: paceWordsPerMinute,
      formatDuration: formatDuration,
      formatListEstimate: formatListEstimate,
      storyWordsLeft: storyWordsLeft,
      timeLeftLine: timeLeftLine,
      parseCount: parseCount,
      hidesReadHere: hidesReadHere,
      readRows: readRows,
      hiddenLineCopy: hiddenLineCopy,
      tagKey: tagKey,
      cleanHiddenTags: cleanHiddenTags,
      hiddenFor: hiddenFor,
      tagOfPage: tagOfPage,
      hiddenOnPage: hiddenOnPage,
      ownPageCopy: ownPageCopy,
      endCardAsksRating: endCardAsksRating,
      seriesNextFrom: seriesNextFrom,
      seriesNextStatusLine: seriesNextStatusLine,
      detectStory: detectStory
    }
  };

  // On iPhone, where the extension's scripts can load before the reader has
  // given Trace the story sites, wait until they have, as the other page
  // scripts do.
  function whenAllowed(go) {
    var gate = root.TRACE_IOS_EARNED_PERMISSION_ONBOARDING;
    if (!gate || gate.registrationMode !== 'static' || root.TRACE_EARNED_PERMISSION_COMPLETE === true) {
      go();
      return;
    }
    doc.addEventListener('trace-earned-permission-ready', function () {
      if (root.TRACE_EARNED_PERMISSION_COMPLETE === true) go();
    }, { once: true });
  }

  try {
    whenAllowed(function () {
      if (doc.prerendering === true) {
        doc.addEventListener('prerenderingchange', start, { once: true });
      } else {
        start();
      }
    });
  } catch (_) {}
})(typeof window !== 'undefined' ? window : this);
