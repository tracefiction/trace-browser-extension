(function (root) {
  'use strict';

  function tok(name, light) { return 'var(--trace-page-' + name + ',' + light + ')'; }
  var T = {
    surface: tok('surface', '#FFFFFF'), raised: tok('raised', '#E9EEF3'), rule: tok('rule', '#D8E0E7'),
    control: tok('control', '#D8E0E7'),
    ink: tok('ink', '#18232D'), secondary: tok('secondary', '#5F6B76'), tertiary: tok('tertiary', '#7B8792'),
    teal: tok('teal', '#176E72'), warning: tok('warning', '#9B4146'),
    finished: tok('status-finished', '#197A5B'), caughtup: tok('status-caught-up', '#4C6F88'),
    sans: '-apple-system,BlinkMacSystemFont,system-ui,"Segoe UI",Roboto,sans-serif'
  };
  var SHADOW = '0 0 0 1px color-mix(in srgb,' + T.rule + ' 70%,transparent),0 14px 30px -12px rgba(0,0,0,.35)';
  var Z = 2147483646;
  var CONFIRMATION_AUTO_DISMISS_MS = 14000;

  var WORK = [
    ['complete', 'It’s complete'],
    ['wip', 'Still ongoing'],
    ['hiatus', 'On hiatus'],
    ['abandoned', 'Looks abandoned']
  ];

  function el(tag, css, text) {
    var n = document.createElement(tag);
    n.style.cssText = 'all:revert;margin:0;padding:0;border:0;box-sizing:border-box;'
      + 'font-family:' + T.sans + ';line-height:1.4;color:' + T.ink
      + ';text-align:left;letter-spacing:0;text-transform:none;'
      + (css || '');
    if (text != null) n.textContent = text;
    return n;
  }
  function svg(viewBox, d, size, stroke) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('viewBox', viewBox);
    node.setAttribute('fill', 'none');
    node.setAttribute('stroke', 'currentColor');
    node.setAttribute('stroke-width', stroke || '1.8');
    node.setAttribute('stroke-linecap', 'round');
    node.setAttribute('stroke-linejoin', 'round');
    node.setAttribute('aria-hidden', 'true');
    node.style.cssText = 'display:block;flex:0 0 auto;width:' + size + 'px;height:' + size + 'px';
    [].concat(d).forEach(function (pathData) {
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', pathData);
      node.appendChild(path);
    });
    return node;
  }
  function checkGlyph(size) { return svg('0 0 20 20', ['M3.5 10.5l4.2 4.2L16.5 5.8'], size); }
  function alertGlyph(size) { return svg('0 0 16 16', ['M8 2l6.5 11.5h-13z', 'M8 6.5v3.2M8 11.7v.2'], size, '1.5'); }
  function clockGlyph(size) {
    return svg('0 0 16 16', ['M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9z', 'M8 4.7V8l2.2 1.4'], size, '1.5');
  }
  function statusDot(color, size) {
    var px = size || 7;
    return el('span', 'display:inline-block;flex:0 0 auto;width:' + px + 'px;height:' + px + 'px;border-radius:999px;background:' + color + ';');
  }
  function insertAfter(ref, node) { ref.parentNode.insertBefore(node, ref.nextSibling); }

  var TONES = {
    light: { surface: '#FFFFFF', raised: '#E9EEF3', rule: '#D8E0E7', control: '#D8E0E7', ink: '#18232D', secondary: '#5F6B76',
      tertiary: '#7B8792', teal: '#176E72', warning: '#9B4146', 'status-finished': '#197A5B', 'status-caught-up': '#4C6F88' },
    dark: { surface: '#121418', raised: '#1D1F23', rule: '#212429', control: '#686D75', ink: '#F2F5F8', secondary: '#B4BCC6',
      tertiary: '#9AA3AE', teal: '#8BCDC8', warning: '#E7A19F', 'status-finished': '#8ACDB2', 'status-caught-up': '#93BCCB' }
  };
  function hostTone() {
    function background(element) {
      if (!element || typeof window.getComputedStyle !== 'function') return null;
      var channels = (window.getComputedStyle(element).backgroundColor || '').match(/rgba?\(([^)]+)\)/i);
      if (!channels) return null;
      var parts = channels[1].split(',').map(Number);
      if (parts.length > 3 && parts[3] === 0) return null;
      return parts.slice(0, 3);
    }
    var rgb = background(document.body) || background(document.documentElement) || [255, 255, 255];
    var lin = rgb.map(function (c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722 < 0.18 ? TONES.dark : TONES.light;
  }
  // iOS only: the reader's text size over the default 17 px system body.
  // Font sizes here multiply by it; null (desktop, or no Dynamic Type font)
  // keeps the default sizes.
  function measureSystemTextScale() {
    try {
      var ua = navigator.userAgent || '';
      var ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
      if (!ios || !document.body || typeof window.getComputedStyle !== 'function') return null;
      var probe = document.createElement('span');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'all:initial;position:absolute;visibility:hidden;font-size:0;font:-apple-system-body';
      document.body.appendChild(probe);
      var size = parseFloat(window.getComputedStyle(probe).fontSize);
      probe.parentNode.removeChild(probe);
      // Smaller text sizes keep the default: AO3's own text doesn't shrink,
      // and form fields under 16 px make Safari zoom. The largest
      // accessibility sizes stop at twice the default, so the text stays
      // readable without overflowing the sheet.
      return size > 0 ? String(Math.min(2, Math.max(1, Math.round((size / 17) * 1000) / 1000))) : null;
    } catch (_) {
      return null;
    }
  }
  // Measured once per page, and again when the page comes back, since the
  // reader may have changed Text Size meanwhile.
  var cachedTextScale;
  var watchingTextScale = false;
  var SCALED_ATTR = 'data-trace-finish-scaled';
  function setScale(node, scale) {
    if (scale) node.style.setProperty('--trace-page-scale', scale);
    else node.style.removeProperty('--trace-page-scale');
  }
  function recomputeTextScale() {
    if (!document.body) return;
    var next = measureSystemTextScale();
    if (next === cachedTextScale) return;
    cachedTextScale = next;
    var shown = document.querySelectorAll('[' + SCALED_ATTR + ']');
    for (var i = 0; i < shown.length; i++) setScale(shown[i], next);
  }
  function systemTextScale() {
    if (cachedTextScale === undefined) {
      if (!document.body) return null;
      cachedTextScale = measureSystemTextScale();
      if (!watchingTextScale) {
        watchingTextScale = true;
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') recomputeTextScale();
        });
        window.addEventListener('pageshow', recomputeTextScale);
      }
    }
    return cachedTextScale;
  }
  function applyTone(node) {
    var tone = hostTone();
    Object.keys(tone).forEach(function (name) { node.style.setProperty('--trace-page-' + name, tone[name]); });
    var scale = systemTextScale();
    if (scale) node.style.setProperty('--trace-page-scale', scale);
    node.setAttribute(SCALED_ATTR, '1');
    return node;
  }

  function announce(message) {
    var live = document.querySelector('[data-trace-page-live-region]');
    if (!live || !message) return;
    live.textContent = '';
    setTimeout(function () { live.textContent = message; }, 0);
  }

  function textAction(label, color) {
    var b = el('button',
      'display:inline-flex;align-items:center;cursor:pointer;background:transparent;border:0;'
      + 'min-height:44px;padding:0 8px;margin-left:-8px;font:500 calc(14px*var(--trace-page-scale,1))/1.2 ' + T.sans + ';color:' + (color || T.teal) + ';',
      label);
    b.type = 'button';
    return b;
  }

  function surfaceStyle(corner) {
    return 'display:block;background:' + T.surface + ';border:0;border-radius:14px;overflow:hidden;'
      + '-webkit-font-smoothing:antialiased;animation:traceFinishArrive .3s ease-out both;'
      + (corner
          ? 'box-shadow:' + SHADOW + ';position:fixed;z-index:' + Z + ';width:340px;max-width:calc(100vw - 24px);right:max(18px,env(safe-area-inset-right));bottom:max(18px,env(safe-area-inset-bottom));'
          : 'box-shadow:inset 0 0 0 1px ' + T.rule + ';position:relative;width:100%;max-width:520px;margin:16px auto;');
  }

  function ensureMotionStyle() {
    if (document.getElementById('trace-finish-motion')) return;
    var style = document.createElement('style');
    style.id = 'trace-finish-motion';
    style.textContent = '@keyframes traceFinishArrive{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}'
      + '@media(prefers-reduced-motion:reduce){@keyframes traceFinishArrive{from{opacity:0}to{opacity:1}}}'
      + '[data-trace-finish-qualify] :focus-visible,[data-trace-finish-recovery] :focus-visible,'
      + '[data-trace-finish-done] :focus-visible,[data-trace-finish-toast] :focus-visible,'
      + '[data-trace-finish-waiting] :focus-visible{'
      + 'outline:3px solid ' + T.teal + '!important;outline-offset:2px!important}'
      // Phones: centred with 12 pt sides, like the History bar, not pinned to
      // the right like a desktop notification.
      + '@media (max-width:600px){[data-trace-finish-toast]{left:12px!important;right:12px!important;'
      + 'margin:0 auto!important;max-width:420px!important;bottom:calc(12px + env(safe-area-inset-bottom,0px))!important}}';
    (document.head || document.documentElement).appendChild(style);
  }

  function alignInline(node, opts) {
    if (opts.placement === 'corner' || opts.align !== 'start') return;
    var inset = 0;
    try {
      if (opts.anchorEl && typeof window.getComputedStyle === 'function') {
        inset = parseFloat(window.getComputedStyle(opts.anchorEl).paddingLeft) || 0;
      }
    } catch (_) { inset = 0; }
    node.style.margin = '16px 0';
    node.style.width = 'auto';
    if (inset > 0) node.style.marginLeft = Math.min(inset, 64) + 'px';
  }

  function statusLine(prefix, accent, label, suffix) {
    var line = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:0 6px;font:400 calc(13px*var(--trace-page-scale,1))/1.4 ' + T.sans + ';color:' + T.secondary + ';margin-top:1px;');
    line.setAttribute('data-trace-finish-status-line', '1');
    if (prefix) line.appendChild(el('span', 'font:inherit;color:inherit;', prefix));
    var status = el('span', 'display:inline-flex;align-items:center;gap:6px;font:inherit;color:inherit;');
    status.appendChild(statusDot(accent));
    status.appendChild(el('span', 'font:500 calc(13px*var(--trace-page-scale,1))/1.4 ' + T.sans + ';color:' + T.ink + ';', label));
    line.appendChild(status);
    if (suffix) line.appendChild(el('span', 'font:inherit;color:inherit;', suffix));
    return line;
  }

  function buildBand(opts, api) {
    var s = opts.story || {};
    var corner = opts.placement === 'corner';

    ensureMotionStyle();
    var wrap = el('aside', surfaceStyle(corner));
    wrap.setAttribute('data-trace-finish-qualify', s.handle || '1');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Trace: latest chapter');

    var pad = el('div', 'padding:10px 4px 12px 14px;');
    var headRow = el('div', 'display:flex;align-items:flex-start;gap:4px;');
    var headText = el('div', 'min-width:0;flex:1;padding-top:2px;');
    var head = el('div', 'font:600 calc(15px*var(--trace-page-scale,1))/1.3 ' + T.sans + ';color:' + T.ink + ';');
    head.textContent = 'You’ve reached the latest chapter';
    headText.appendChild(head);
    var sub = el('div', 'font:400 calc(13px*var(--trace-page-scale,1))/1.4 ' + T.sans + ';color:' + T.secondary + ';margin-top:1px;');
    sub.textContent = s.src ? 'Is this story complete on ' + s.src + '?' : 'Is this story complete?';
    headText.appendChild(sub);
    headRow.appendChild(headText);

    var dis = el('button',
      'display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;cursor:pointer;'
      + 'width:44px;height:44px;margin:-8px 0 0;background:transparent;border:0;border-radius:12px;color:' + T.tertiary + ';');
    dis.type = 'button';
    dis.setAttribute('aria-label', corner ? 'Dismiss' : 'Decide later');
    dis.setAttribute('data-trace-finish-dismiss', '1');
    dis.appendChild(svg('0 0 16 16', ['M4 4l8 8M12 4l-8 8'], 14));
    dis.addEventListener('click', function () {
      if (typeof opts.onDismiss === 'function') opts.onDismiss();
      removeNode(wrap);
    });
    headRow.appendChild(dis);
    pad.appendChild(headRow);

    var opt = el('div', 'display:grid;grid-template-columns:repeat(4,auto);gap:6px;margin-top:10px;padding-right:10px;');
    opt.setAttribute('data-trace-work-choices', '1');
    opt.setAttribute('role', 'group');
    opt.setAttribute('aria-label', 'Is this story complete?');
    // The answer that failed, so it can be sent again once the page is back online.
    var failedChoice = null;
    WORK.forEach(function (w) {
      var b = el('button',
        'display:flex;align-items:center;justify-content:center;cursor:pointer;min-width:0;min-height:44px;'
        + 'background:' + T.surface + ';box-shadow:inset 0 0 0 1px ' + T.control + ';border-radius:12px;'
        + 'padding:6px 12px;font:500 calc(14px*var(--trace-page-scale,1))/1.2 ' + T.sans + ';color:' + T.ink + ';text-align:center;');
      b.type = 'button';
      b.setAttribute('data-trace-work-choice', w[0]);
      b.textContent = w[1];
      b.addEventListener('mouseenter', function () { b.style.background = T.raised; });
      b.addEventListener('mouseleave', function () { b.style.background = T.surface; });
      b.addEventListener('click', function () {
        setBusy(wrap, true);
        failedChoice = null;
        var controls = {
          resolve: function (extra) { showResolved(wrap, pad, w[0], mergeOptions(opts, extra)); },
          fail: function (message) {
            setBusy(wrap, false);
            failedChoice = b;
            showError(pad, message || 'Your status wasn’t changed. Try again.');
          },
          // Kept by Trace and sent when it can reach the Library.
          wait: function (copy) { showWaiting(wrap, pad, copy); }
        };
        if (typeof opts.onQualify === 'function' && opts.onQualify(w[0], controls) === false) return;
        showResolved(wrap, pad, w[0], opts);
      });
      opt.appendChild(b);
    });
    pad.appendChild(opt);

    wrap.appendChild(pad);
    // VoiceOver and Reader users may not see it arrive: say it, politely.
    announce('Trace: you’ve reached the latest chapter. ' + sub.textContent);
    if (api) {
      api.retry = function () {
        if (!failedChoice || failedChoice.disabled || !failedChoice.isConnected) return false;
        failedChoice.click();
        return true;
      };
    }
    return wrap;
  }

  function mergeOptions(base, extra) {
    if (!extra || typeof extra !== 'object') return base;
    var merged = {};
    Object.keys(base).forEach(function (key) { merged[key] = base[key]; });
    Object.keys(extra).forEach(function (key) { merged[key] = extra[key]; });
    return merged;
  }

  // "Waiting" state: Trace kept the answer and sends it when it can.
  function waitingRow(copy) {
    var row = el('div', 'display:flex;align-items:flex-start;gap:10px;padding-bottom:10px;');
    row.setAttribute('data-trace-finish-waiting-row', '1');
    var ic = el('span', 'display:inline-flex;color:' + T.secondary + ';margin-top:2px;');
    ic.appendChild(clockGlyph(16));
    var txt = el('div', 'min-width:0;flex:1;');
    var t1 = el('div', 'font:600 calc(15px*var(--trace-page-scale,1))/1.3 ' + T.sans + ';color:' + T.ink + ';', copy.title);
    t1.setAttribute('data-trace-finish-waiting-title', '1');
    txt.appendChild(t1);
    var line = el('div', 'font:400 calc(13px*var(--trace-page-scale,1))/1.4 ' + T.sans + ';color:' + T.secondary + ';margin-top:1px;', copy.message);
    line.setAttribute('data-trace-finish-waiting-message', '1');
    txt.appendChild(line);
    row.appendChild(ic); row.appendChild(txt);
    return row;
  }

  function showWaiting(wrap, pad, copy) {
    copy = copy || {};
    var title = copy.title || 'Not marked yet';
    var message = copy.message || 'Trace will update your status when it can.';
    pad.textContent = '';
    pad.style.padding = '10px 14px 0';
    pad.style.display = 'block';
    pad.appendChild(waitingRow({ title: title, message: message }));
    wrap.setAttribute('data-trace-finish-waiting', '1');
    wrap.setAttribute('aria-label', 'Trace: ' + title);
    announce(title + '. ' + message);
  }

  function buildWaiting(opts) {
    var s = opts.story || {};
    ensureMotionStyle();
    var wrap = el('aside', surfaceStyle(false));
    wrap.setAttribute('role', 'group');
    var pad = el('div', '');
    wrap.appendChild(pad);
    showWaiting(wrap, pad, { title: opts.title, message: opts.message });
    if (s.handle) wrap.setAttribute('data-trace-finish-waiting', s.handle);
    return wrap;
  }

  function buildRecoveryBand(opts, api) {
    var s = opts.story || {};
    ensureMotionStyle();
    // Name what failed ("Couldn’t mark this Finished"), not a vague "update".
    var heading = opts.title || 'Couldn’t change your status';
    var wrap = el('aside', surfaceStyle(false));
    wrap.setAttribute('data-trace-finish-recovery', s.handle || '1');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Trace: ' + heading);

    var pad = el('div', 'padding:10px 14px 2px;display:flex;gap:8px;align-items:flex-start;');
    var glyph = el('span', 'display:inline-flex;margin-top:2px;color:' + T.warning + ';');
    glyph.appendChild(alertGlyph(16));
    pad.appendChild(glyph);
    var body = el('div', 'min-width:0;flex:1;');
    var headingNode = el('div',
      'font:600 calc(15px*var(--trace-page-scale,1))/1.3 ' + T.sans + ';color:' + T.ink + ';',
      heading);
    headingNode.setAttribute('data-trace-finish-recovery-title', '1');
    body.appendChild(headingNode);
    var message = el('div', 'font:400 calc(13px*var(--trace-page-scale,1))/1.4 ' + T.sans + ';color:' + T.secondary + ';margin-top:1px;',
      opts.message || 'Your status wasn’t changed.');
    message.setAttribute('data-trace-finish-recovery-message', '1');
    body.appendChild(message);

    var actions = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:0 16px;');
    var retry = textAction('Try again');
    retry.setAttribute('data-trace-finish-retry', '1');
    actions.appendChild(retry);

    if (typeof opts.onOpenInTrace === 'function') {
      var open = textAction('Open in Trace');
      open.setAttribute('data-trace-finish-open', '1');
      open.addEventListener('click', opts.onOpenInTrace);
      actions.appendChild(open);
    }
    body.appendChild(actions);
    pad.appendChild(body);
    wrap.appendChild(pad);
    announce('Trace: ' + heading + '. ' + message.textContent);

    function setRetryBusy(busy) {
      retry.disabled = busy === true;
      retry.style.cursor = busy === true ? 'wait' : 'pointer';
      retry.style.opacity = busy === true ? '0.55' : '1';
    }

    retry.addEventListener('click', function () {
      setRetryBusy(true);
      var controls = {
        resolve: function () { removeNode(wrap); },
        fail: function (nextMessage) {
          setRetryBusy(false);
          message.textContent = nextMessage || 'Your status wasn’t changed. Try again or open Trace.';
          announce(message.textContent);
        },
        wait: function (copy) {
          wrap.removeAttribute('data-trace-finish-recovery');
          showWaiting(wrap, pad, copy);
        }
      };
      if (typeof opts.onRetry !== 'function') {
        controls.fail();
        return;
      }
      opts.onRetry(controls);
    });

    if (api) {
      api.retry = function () {
        if (retry.disabled || !retry.isConnected) return false;
        retry.click();
        return true;
      };
    }
    return wrap;
  }

  function setBusy(wrap, busy) {
    var buttons = wrap ? wrap.querySelectorAll('button[data-trace-work-choice]') : [];
    for (var i = 0; i < buttons.length; i += 1) {
      buttons[i].disabled = busy === true;
      buttons[i].style.cursor = busy === true ? 'wait' : 'pointer';
      buttons[i].style.opacity = busy === true ? '0.55' : '1';
    }
  }

  function errorRow(message) {
    var err = el('div', 'display:flex;gap:6px;align-items:flex-start;margin-top:4px;font:500 calc(13px*var(--trace-page-scale,1))/1.35 ' + T.sans + ';color:' + T.ink + ';');
    var glyph = el('span', 'display:inline-flex;margin-top:1px;color:' + T.warning + ';');
    glyph.appendChild(alertGlyph(14));
    err.appendChild(glyph);
    err.appendChild(el('span', '', message));
    return err;
  }

  function showError(pad, message) {
    var prev = pad.querySelector('[data-trace-finish-qualify-error]');
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
    var err = errorRow(message);
    err.setAttribute('data-trace-finish-qualify-error', '1');
    pad.appendChild(err);
    announce(message);
  }

  function workStatusResult(workState) {
    if (workState === 'complete') return { accent: T.finished, reader: 'Finished', title: 'Marked complete' };
    if (workState === 'wip') return { accent: T.caughtup, reader: 'Caught up', title: 'Marked ongoing' };
    if (workState === 'hiatus') return { accent: T.caughtup, reader: 'Caught up', title: 'Marked on hiatus' };
    if (workState === 'abandoned') return { accent: T.finished, reader: 'Finished', title: 'Marked abandoned' };
    return { accent: T.caughtup, reader: 'Caught up', title: 'Story status saved' };
  }

  function openInTraceAction(opts) {
    var link = el('a',
      'display:inline-flex;align-items:center;min-height:44px;padding:0 8px;margin-left:-8px;cursor:pointer;'
      + 'font:500 calc(14px*var(--trace-page-scale,1))/1.2 ' + T.sans + ';color:' + T.teal + ';text-decoration:none;');
    link.href = opts.traceHref || '#';
    link.textContent = 'Open in Trace';
    link.setAttribute('data-trace-finish-open', '1');
    link.addEventListener('click', function (e) {
      if (!opts.traceHref) e.preventDefault();
      opts.onOpenInTrace();
    });
    return link;
  }

  function showResolved(wrap, pad, workState, opts) {
    var result = workStatusResult(workState);
    pad.textContent = '';
    pad.style.padding = '10px 14px 2px';
    wrap.setAttribute('aria-label', 'Trace: ' + result.title);
    var row = el('div', 'display:flex;align-items:flex-start;gap:10px;');
    var ic = el('span', 'display:inline-flex;color:' + T.ink + ';margin-top:2px;');
    ic.appendChild(checkGlyph(16));
    var txt = el('div', 'min-width:0;flex:1;');
    var t1 = el('div', 'font:600 calc(15px*var(--trace-page-scale,1))/1.3 ' + T.sans + ';color:' + T.ink + ';');
    t1.textContent = result.title;
    txt.appendChild(t1);
    var line = statusLine('Your status is now', result.accent, result.reader);
    txt.appendChild(line);

    // The same Undo as the automatic note: a mis-tap among the four answers
    // is easy right where AO3's Kudos and Comment buttons are.
    var actions = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:0 16px;');
    var undo = null;
    if (typeof opts.onUndo === 'function') {
      undo = textAction('Undo');
      undo.setAttribute('data-trace-finish-undo', '1');
      undo.setAttribute('aria-label', 'Undo, keep this story as ' + (opts.previousLabel || 'it was'));
      actions.appendChild(undo);
    }
    if (typeof opts.onOpenInTrace === 'function') actions.appendChild(openInTraceAction(opts));
    if (actions.childNodes.length) txt.appendChild(actions);
    else txt.style.paddingBottom = '8px';
    row.appendChild(ic); row.appendChild(txt);
    pad.appendChild(row);
    announce(result.title + '. Your status is now ' + result.reader + '.');

    var countdown = null;
    if (opts.autoDismissMs !== 0) {
      countdown = dismissAfter(wrap, opts.autoDismissMs || CONFIRMATION_AUTO_DISMISS_MS);
    }
    if (undo) {
      wireUndo(undo, {
        wrap: wrap, pad: pad, actions: actions, title: t1, line: line, opts: opts,
        errorIndent: '0', beforeDismiss: function () { if (countdown) countdown.cancel(); }
      });
    }
  }

  function wireUndo(undo, ctx) {
    var opts = ctx.opts;
    undo.addEventListener('click', function () {
      if (undo.disabled) return;
      undo.disabled = true;
      undo.style.cursor = 'wait';
      undo.textContent = 'Undoing…';
      var prevErr = ctx.pad.querySelector('[data-trace-finish-undo-error]');
      if (prevErr && prevErr.parentNode) prevErr.parentNode.removeChild(prevErr);
      opts.onUndo({
        resolve: function (restoredLabel, restoredAccent) {
          var label = restoredLabel || opts.previousLabel || 'Reading';
          var wrap = ctx.wrap;
          ctx.title.textContent = 'Undone';
          var line = ctx.line;
          if (line.parentNode) line.parentNode.replaceChild(statusLine('Your status is', restoredAccent || T.secondary, label), line);
          if (ctx.actions.parentNode) ctx.actions.parentNode.removeChild(ctx.actions);
          wrap.setAttribute('aria-label', 'Trace: undone');
          wrap.setAttribute('tabindex', '-1');
          wrap.style.outline = 'none';
          try { wrap.focus({ preventScroll: true }); } catch (_) { }
          announce('Undone. Your status is ' + label + '.');
          if (typeof ctx.beforeDismiss === 'function') ctx.beforeDismiss();
          dismissAfter(wrap, opts.undoneDismissMs || 6000);
        },
        fail: function (message) {
          undo.disabled = false;
          undo.style.cursor = 'pointer';
          undo.textContent = 'Undo';
          var err = errorRow(message || 'Couldn’t undo. Try again.');
          err.setAttribute('data-trace-finish-undo-error', '1');
          err.style.flexBasis = '100%';
          err.style.margin = '0 0 8px ' + (ctx.errorIndent || '26px');
          ctx.pad.appendChild(err);
          announce(message || 'Couldn’t undo. Try again.');
        }
      });
    });
  }

  var DONE_COPY = {
    finished: {
      title: 'You’ve reached the end', reader: 'Finished', accent: T.finished, suffix: null
    },
    caughtup: {
      title: 'You’re caught up', reader: 'Caught up', accent: T.caughtup, suffix: '· More chapters may follow'
    }
  };

  function buildDone(opts) {
    var s = opts.story || {};
    var copy = DONE_COPY[opts.kind === 'finished' ? 'finished' : 'caughtup'];
    ensureMotionStyle();
    var wrap = el('aside', surfaceStyle(false));
    wrap.setAttribute('data-trace-finish-done', opts.kind === 'finished' ? 'finished' : 'caughtup');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Trace: marked ' + copy.reader);

    var pad = el('div', 'padding:10px 14px 2px;display:flex;flex-wrap:wrap;align-items:flex-start;column-gap:16px;');
    var lead = el('div', 'display:flex;align-items:flex-start;gap:10px;min-width:0;flex:1 1 220px;padding-bottom:8px;');
    var ic = el('span', 'display:inline-flex;color:' + T.ink + ';margin-top:2px;');
    ic.appendChild(checkGlyph(16));
    lead.appendChild(ic);
    var txt = el('div', 'min-width:0;flex:1;');
    var title = el('div', 'font:600 calc(15px*var(--trace-page-scale,1))/1.3 ' + T.sans + ';color:' + T.ink + ';', copy.title);
    title.setAttribute('data-trace-finish-done-title', '1');
    txt.appendChild(title);
    var line = statusLine('Marked', copy.accent, copy.reader, copy.suffix);
    txt.appendChild(line);
    lead.appendChild(txt);
    pad.appendChild(lead);

    var actions = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:0 16px;margin:-4px 0 0 34px;');
    var undo = null;
    if (typeof opts.onUndo === 'function') {
      undo = textAction('Undo');
      undo.setAttribute('data-trace-finish-undo', '1');
      undo.setAttribute('aria-label', 'Undo, keep this story as ' + (opts.previousLabel || 'it was'));
      actions.appendChild(undo);
    }
    if (typeof opts.onOpenInTrace === 'function') actions.appendChild(openInTraceAction(opts));
    if (actions.childNodes.length) pad.appendChild(actions);
    wrap.appendChild(pad);

    announce(copy.title + '. Marked ' + copy.reader + (s.title ? ': ' + s.title : '') + '.');

    if (undo) {
      wireUndo(undo, { wrap: wrap, pad: pad, actions: actions, title: title, line: line, opts: opts, errorIndent: '26px' });
    }
    return wrap;
  }

  function removeNode(n) {
    if (!n || !n.parentNode) return;
    n.style.transition = 'opacity .2s ease';
    n.style.opacity = '0';
    setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, 220);
  }

  // Dismisses `node` after `ms`, but never while the reader is on it: keyboard
  // focus on or inside it, or a pointer hovering over it, pauses the
  // countdown, and leaving resumes it with what was left, at least
  // RESUME_FLOOR_MS. Whether VoiceOver on iOS moves focus here (and so pauses
  // it) still needs a check on a phone.
  var RESUME_FLOOR_MS = 3000;
  function dismissAfter(node, ms) {
    var remaining = ms;
    var startedAt = 0;
    var timer = null;
    var focused = false;
    var hovered = false;
    function pause() {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      remaining -= Date.now() - startedAt;
    }
    function resume() {
      if (cancelled || timer || focused || hovered || !node.parentNode) return;
      remaining = Math.max(remaining, RESUME_FLOOR_MS);
      startedAt = Date.now();
      timer = setTimeout(function () { timer = null; removeNode(node); }, remaining);
    }
    node.addEventListener('focusin', function () { focused = true; pause(); });
    node.addEventListener('focusout', function (e) {
      if (e.relatedTarget && node.contains(e.relatedTarget)) return;
      focused = false;
      resume();
    });
    node.addEventListener('pointerenter', function () { hovered = true; pause(); });
    node.addEventListener('pointerleave', function () { hovered = false; resume(); });
    // After Undo the card itself is focused, and the pointer may already be
    // on it, so neither focusin nor pointerenter will fire.
    var active = document.activeElement;
    focused = !!active && (active === node || node.contains(active));
    try { hovered = typeof node.matches === 'function' && node.matches(':hover'); } catch (_) { hovered = false; }
    var cancelled = false;
    if (!focused && !hovered) {
      startedAt = Date.now();
      timer = setTimeout(function () { timer = null; if (!cancelled) removeNode(node); }, ms);
    }
    return {
      pause: pause,
      resume: resume,
      cancel: function () {
        cancelled = true;
        focused = true;
        pause();
      }
    };
  }

  function toast(opts) {
    var s = opts.story || {};
    var finished = opts.kind === 'finished';
    ensureMotionStyle();
    var t = el('div',
      'position:fixed;z-index:' + Z + ';right:max(18px,env(safe-area-inset-right));bottom:max(18px,env(safe-area-inset-bottom));max-width:min(360px,calc(100vw - 36px));'
      + 'display:flex;align-items:center;gap:8px;'
      + 'background:' + T.surface + ';border:0;border-radius:14px;padding:8px 6px 8px 14px;'
      + 'box-shadow:' + SHADOW + ';'
      + 'animation:traceFinishArrive .3s ease-out both;');
    t.setAttribute('data-trace-finish-toast', '1');
    applyTone(t);
    // The status's own dot (Finished green, Caught up blue), as everywhere else in Trace.
    var ic = el('span', 'display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;');
    ic.setAttribute('data-trace-finish-toast-dot', finished ? 'finished' : 'caughtup');
    ic.appendChild(statusDot(finished ? T.finished : T.caughtup, 9));
    var txt = el('div', 'min-width:0;flex:1;');
    var b = el('span', 'display:block;font:600 calc(14px*var(--trace-page-scale,1))/1.3 ' + T.sans + ';color:' + T.ink + ';');
    b.textContent = finished ? 'Marked Finished' : 'Marked Caught up';
    txt.appendChild(b);
    if (s.title) {
      txt.appendChild(el('span', 'display:block;font:400 calc(12.5px*var(--trace-page-scale,1))/1.35 ' + T.sans + ';color:' + T.secondary + ';overflow-wrap:anywhere;', s.title));
    }
    t.appendChild(ic); t.appendChild(txt);
    if (typeof opts.onOpenInTrace === 'function') {
      var u = textAction('Open in Trace');
      u.style.marginLeft = '0';
      u.setAttribute('data-trace-finish-toast-open', '1');
      u.addEventListener('click', opts.onOpenInTrace);
      t.appendChild(u);
    }
    document.body.appendChild(t);
    announce(b.textContent + (s.title ? '. ' + s.title + '.' : '.'));
    dismissAfter(t, opts.autoDismissMs || CONFIRMATION_AUTO_DISMISS_MS);
    return { remove: function () { removeNode(t); } };
  }

  var END_ZONE_PX = 96;
  var END_DWELL_MS = 2000;
  // Without a touch, click or key inside the story (VoiceOver swipes, Reader,
  // three-finger scrolls send none), separate bursts of scrolling through the
  // story plus a longer stay at its last lines count as reading it.
  var PASSIVE_END_DWELL_MS = 8000;
  var PASSIVE_SCROLL_GESTURES = 3;
  var SCROLL_GESTURE_GAP_MS = 700;

  function onReachEnd(bodyEl, cb, options) {
    if (!bodyEl) return function () {};
    var config = typeof options === 'number' ? { thresholdPx: options } : (options || {});
    var th = typeof config.thresholdPx === 'number' ? config.thresholdPx : 60;
    var endZonePx = typeof config.endZonePx === 'number' && config.endZonePx >= 0
      ? config.endZonePx
      : END_ZONE_PX;
    var dwellMs = typeof config.dwellMs === 'number' && config.dwellMs >= 0
      ? config.dwellMs
      : END_DWELL_MS;
    var now = typeof config.now === 'function' ? config.now : function () { return Date.now(); };
    var setTimer = typeof config.setTimer === 'function' ? config.setTimer : setTimeout;
    var clearTimer = typeof config.clearTimer === 'function' ? config.clearTimer : clearTimeout;
    var passiveDwellMs = typeof config.passiveDwellMs === 'number' && config.passiveDwellMs >= 0
      ? config.passiveDwellMs
      : PASSIVE_END_DWELL_MS;
    var navigationEvidenceWindowMs =
      typeof config.navigationEvidenceWindowMs === 'number' && config.navigationEvidenceWindowMs >= 0
        ? config.navigationEvidenceWindowMs
        : 5000;
    var fired = false, cleaned = false, interactionAt = null, dwellTimer = null;
    var inViewElapsedMs = 0, inViewSince = null;
    var attributed = false;
    var scrollGestures = 0, lastScrollAt = null;

    function documentIsVisible() {
      return typeof document.visibilityState !== 'string' || document.visibilityState === 'visible';
    }

    function targetIsEditable(target) {
      return !!(
        target &&
        target.closest &&
        target.closest('input,textarea,select,button,[contenteditable="true"]')
      );
    }

    function targetIsInsideStory(target) {
      if (!target || (target !== bodyEl && !bodyEl.contains(target))) return false;
      return !targetIsEditable(target);
    }

    function isReadingNavigationKey(event) {
      var key = event && event.key;
      return key === 'ArrowDown' || key === 'PageDown' || key === 'End' || key === ' ' || key === 'Spacebar';
    }

    function bodyIntersectsViewport(rect) {
      return rect.bottom >= -th && rect.top <= window.innerHeight + th;
    }

    function endZoneInView(rect) {
      var bottom = typeof rect.bottom === 'number' ? rect.bottom : Infinity;
      var top = typeof rect.top === 'number' ? rect.top : bottom;
      var zone = Math.min(endZonePx, Math.max(0, bottom - top));
      return bottom - window.innerHeight <= th && bottom - zone >= 0;
    }

    function inViewDwell() {
      if (inViewSince === null) return inViewElapsedMs;
      return inViewElapsedMs + Math.max(0, now() - inViewSince);
    }

    function hasRecentNavigationEvidence() {
      return interactionAt !== null && now() - interactionAt <= navigationEvidenceWindowMs;
    }

    // One jump (a link to the end, a restored scroll position) is a single
    // burst; reading scrolls again and again.
    function recordScrollEvidence() {
      if (!documentIsVisible() || !bodyIntersectsViewport(bodyEl.getBoundingClientRect())) return;
      var at = now();
      if (lastScrollAt === null || at - lastScrollAt >= SCROLL_GESTURE_GAP_MS) scrollGestures += 1;
      lastScrollAt = at;
    }

    function hasPassiveReadingEvidence() {
      return scrollGestures >= PASSIVE_SCROLL_GESTURES;
    }

    function documentReadingContext(event, rect) {
      if (!bodyIntersectsViewport(rect)) return false;
      var target = event && event.target;
      if (targetIsEditable(target)) return false;
      if (targetIsInsideStory(target)) return true;
      var active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) {
        return targetIsInsideStory(active);
      }
      return target === document || target === document.body || target === document.documentElement;
    }

    function cancelDwellTimer() {
      if (dwellTimer !== null) {
        clearTimer(dwellTimer);
        dwellTimer = null;
      }
    }

    function leaveEndZone() {
      inViewElapsedMs = 0;
      inViewSince = null;
      attributed = false;
      cancelDwellTimer();
    }

    function check() {
      if (fired || cleaned || !documentIsVisible()) return;
      var rect = bodyEl.getBoundingClientRect();
      if (!endZoneInView(rect)) {
        leaveEndZone();
        return;
      }
      if (inViewSince === null) inViewSince = now();
      if (!attributed && hasRecentNavigationEvidence()) attributed = true;
      var required = dwellMs;
      if (!attributed) {
        if (!hasPassiveReadingEvidence()) return;
        required = Math.max(dwellMs, passiveDwellMs);
      }
      var remaining = required - inViewDwell();
      if (remaining > 0) {
        cancelDwellTimer();
        dwellTimer = setTimer(function () {
          dwellTimer = null;
          check();
        }, remaining);
        return;
      }
      fired = true;
      cleanup();
      cb();
    }

    function handleVisibilityChange() {
      var timestamp = now();
      if (documentIsVisible()) {
        check();
        return;
      }
      if (inViewSince !== null) {
        inViewElapsedMs += Math.max(0, timestamp - inViewSince);
        inViewSince = null;
      }
      cancelDwellTimer();
    }

    function recordEvidence() {
      interactionAt = now();
      check();
    }

    function recordPointerEvidence(event) {
      var rect = bodyEl.getBoundingClientRect();
      if (
        !documentIsVisible() ||
        !bodyIntersectsViewport(rect) ||
        !targetIsInsideStory(event && event.target)
      ) return;
      recordEvidence();
    }

    function recordKeyboardEvidence(event) {
      var rect = bodyEl.getBoundingClientRect();
      if (
        !documentIsVisible() ||
        !documentReadingContext(event, rect) ||
        !isReadingNavigationKey(event)
      ) return;
      recordEvidence();
    }

    function recordWheelEvidence(event) {
      var rect = bodyEl.getBoundingClientRect();
      if (!documentIsVisible() || !documentReadingContext(event, rect)) return;
      recordEvidence();
    }

    function handleScroll() {
      recordScrollEvidence();
      check();
    }
    function handleResize() { check(); }

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('touchstart', recordPointerEvidence, true);
      document.removeEventListener('touchend', recordPointerEvidence, true);
      document.removeEventListener('pointerdown', recordPointerEvidence, true);
      document.removeEventListener('pointerup', recordPointerEvidence, true);
      document.removeEventListener('click', recordPointerEvidence, true);
      document.removeEventListener('wheel', recordWheelEvidence, true);
      document.removeEventListener('keydown', recordKeyboardEvidence, true);
      document.removeEventListener('keyup', recordKeyboardEvidence, true);
      document.removeEventListener('focusin', recordPointerEvidence, true);
      cancelDwellTimer();
    }
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('touchstart', recordPointerEvidence, true);
    document.addEventListener('touchend', recordPointerEvidence, true);
    document.addEventListener('pointerdown', recordPointerEvidence, true);
    document.addEventListener('pointerup', recordPointerEvidence, true);
    document.addEventListener('click', recordPointerEvidence, true);
    document.addEventListener('wheel', recordWheelEvidence, true);
    document.addEventListener('keydown', recordKeyboardEvidence, true);
    document.addEventListener('keyup', recordKeyboardEvidence, true);
    document.addEventListener('focusin', recordPointerEvidence, true);
    check();
    return cleanup;
  }

  function clockConfig(config) {
    return {
      now: typeof config.now === 'function' ? config.now : function () { return Date.now(); },
      setTimer: typeof config.setTimer === 'function' ? config.setTimer : setTimeout,
      clearTimer: typeof config.clearTimer === 'function' ? config.clearTimer : clearTimeout
    };
  }

  function pageIsVisible() {
    return typeof document.visibilityState !== 'string' || document.visibilityState === 'visible';
  }

  // Reading evidence for a chapter the reader jumped to: the page has been
  // in view for a while (30 s by default, counted only while visible) and the
  // story text has been scrolled some way. Calls `cb` once.
  var READING_EVIDENCE_MS = 30000;
  var READING_EVIDENCE_SCROLL_PX = 160;

  function onReadingEvidence(bodyEl, cb, options) {
    if (!bodyEl) return function () {};
    var config = options || {};
    var clock = clockConfig(config);
    var visibleMs = typeof config.visibleMs === 'number' && config.visibleMs >= 0
      ? config.visibleMs
      : READING_EVIDENCE_MS;
    var scrollPx = typeof config.scrollPx === 'number' && config.scrollPx >= 0
      ? config.scrollPx
      : READING_EVIDENCE_SCROLL_PX;
    var fired = false, cleaned = false, timer = null;
    var visibleElapsed = 0, visibleSince = null;
    var lastTop = null, scrolled = 0;

    function elapsed() {
      return visibleSince === null ? visibleElapsed : visibleElapsed + Math.max(0, clock.now() - visibleSince);
    }
    function cancelTimer() {
      if (timer !== null) { clock.clearTimer(timer); timer = null; }
    }
    function check() {
      if (fired || cleaned || !pageIsVisible()) return;
      if (visibleSince === null) visibleSince = clock.now();
      var remaining = visibleMs - elapsed();
      if (remaining > 0) {
        if (timer === null) timer = clock.setTimer(function () { timer = null; check(); }, remaining);
        return;
      }
      if (scrolled < scrollPx) return;
      fired = true;
      cleanup();
      cb();
    }
    function handleScroll() {
      if (cleaned || !pageIsVisible()) return;
      var rect = bodyEl.getBoundingClientRect();
      var inView = rect.bottom > 0 && rect.top < window.innerHeight;
      if (lastTop !== null && inView) scrolled += Math.abs(rect.top - lastTop);
      lastTop = rect.top;
      check();
    }
    function handleVisibility() {
      if (pageIsVisible()) {
        lastTop = bodyEl.getBoundingClientRect().top;
        check();
        return;
      }
      if (visibleSince !== null) {
        visibleElapsed += Math.max(0, clock.now() - visibleSince);
        visibleSince = null;
      }
      cancelTimer();
    }
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('scroll', handleScroll, true);
      document.removeEventListener('visibilitychange', handleVisibility);
      cancelTimer();
    }
    window.addEventListener('scroll', handleScroll, true);
    document.addEventListener('visibilitychange', handleVisibility);
    lastTop = bodyEl.getBoundingClientRect().top;
    check();
    return cleanup;
  }

  // AO3's Entire Work view: reports the chapter whose top has scrolled past
  // the top of the screen once the reader has stayed in it for a while
  // (`settleMsFor(chapter)`, 10 s by default, counted only while visible).
  // A new chapter restarts the wait, so a fast scroll reports nothing. Keeps
  // watching, and reports each later settled chapter once.
  var CHAPTER_SETTLE_MS = 10000;

  function onChapterSettled(chapterEls, cb, options) {
    var els = [].slice.call(chapterEls || []);
    if (!els.length) return function () {};
    var config = options || {};
    var clock = clockConfig(config);
    var settleMsFor = typeof config.settleMsFor === 'function'
      ? config.settleMsFor
      : function () { return CHAPTER_SETTLE_MS; };
    var cleaned = false, timer = null;
    var candidate = null, settleMs = null, dwell = 0, since = null;
    var reported = Object.create(null);

    function chapterInView() {
      var current = null;
      for (var i = 0; i < els.length; i += 1) {
        if (els[i].getBoundingClientRect().top <= 0) current = i + 1;
        else break;
      }
      // Past the last chapter (end notes, kudos, comments) the reader isn't
      // in any chapter, so a jump to the bottom sends nothing.
      if (current === els.length && els[current - 1].getBoundingClientRect().bottom <= 0) return null;
      return current;
    }
    function cancelTimer() {
      if (timer !== null) { clock.clearTimer(timer); timer = null; }
    }
    function pause() {
      if (since !== null) { dwell += Math.max(0, clock.now() - since); since = null; }
      cancelTimer();
    }
    function check() {
      if (cleaned || !pageIsVisible()) return;
      var chapter = chapterInView();
      if (chapter !== candidate) {
        cancelTimer();
        candidate = chapter;
        dwell = 0;
        since = null;
        settleMs = chapter === null || reported[chapter] ? null : settleMsFor(chapter);
      }
      if (candidate === null || typeof settleMs !== 'number' || settleMs < 0) return;
      if (since === null) since = clock.now();
      var remaining = settleMs - (dwell + Math.max(0, clock.now() - since));
      if (remaining > 0) {
        if (timer === null) timer = clock.setTimer(function () { timer = null; check(); }, remaining);
        return;
      }
      reported[candidate] = true;
      settleMs = null;
      cancelTimer();
      cb(candidate);
    }
    function handleVisibility() {
      if (pageIsVisible()) check();
      else pause();
    }
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('scroll', check, true);
      window.removeEventListener('resize', check);
      document.removeEventListener('visibilitychange', handleVisibility);
      cancelTimer();
    }
    window.addEventListener('scroll', check, true);
    window.addEventListener('resize', check);
    document.addEventListener('visibilitychange', handleVisibility);
    check();
    return cleanup;
  }

  function place(node, opts) {
    if (opts.anchorEl && opts.anchorEl.parentNode && opts.placement !== 'corner') {
      alignInline(node, opts);
      var anchorBottom = opts.anchorEl.getBoundingClientRect().bottom;
      insertAfter(opts.anchorEl, node);
      if (typeof anchorBottom === 'number' && anchorBottom < 0 && typeof window.scrollBy === 'function') {
        var shift = node.getBoundingClientRect().bottom - anchorBottom;
        if (shift > 0) {
          try { window.scrollBy(0, shift); } catch (_) { }
        }
      }
    } else {
      document.body.appendChild(node);
    }
    return { node: node, remove: function () { removeNode(node); } };
  }

  function layoutChoices(node) {
    var grid = node.querySelector('[data-trace-work-choices]');
    if (!grid) return;
    var width = node.getBoundingClientRect().width;
    grid.style.gridTemplateColumns = width && width < 470 ? 'repeat(2,minmax(0,1fr))' : 'repeat(4,auto)';
  }

  // handle.retry() sends a failed answer again (the page came back online);
  // it answers false when there is nothing to send.
  function mount(opts) {
    var api = {};
    var handle = place(applyTone(buildBand(opts, api)), opts);
    layoutChoices(handle.node);
    handle.retry = function () { return typeof api.retry === 'function' && api.retry(); };
    return handle;
  }

  function recovery(opts) {
    var api = {};
    var handle = place(applyTone(buildRecoveryBand(opts, api)), opts);
    handle.retry = function () { return typeof api.retry === 'function' && api.retry(); };
    return handle;
  }

  function waiting(opts) {
    return place(applyTone(buildWaiting(opts || {})), opts || {});
  }

  function done(opts) {
    if (!opts || !opts.anchorEl || !opts.anchorEl.parentNode) return toast(opts || {});
    return place(applyTone(buildDone(opts)), opts);
  }

  root.TraceFinishQualify = {
    mount: mount,
    recovery: recovery,
    waiting: waiting,
    done: done,
    toast: toast,
    onReachEnd: onReachEnd,
    onReadingEvidence: onReadingEvidence,
    onChapterSettled: onChapterSettled,
    _palette: T
  };
})(typeof window !== 'undefined' ? window : this);
