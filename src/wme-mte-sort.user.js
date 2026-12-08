// ==UserScript==
// @name         WME Closure Sort
// @namespace    https://github.com/SecuredUnderscore/WME-ClosureSort
// @version      1.0.1
// @description  Sort the segment closures list in the WME Road Closures tab: Default / Future / Ended.
// @author       SecuredUnderscore
// @match        https://www.waze.com/editor*
// @match        https://www.waze.com/*/editor*
// @match        https://beta.waze.com/editor*
// @match        https://beta.waze.com/*/editor*
// @grant        none
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

/*
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ WME Closure Sort — architecture                                            │
 ├──────────────────────────────────────────────────────────────────────────┤
 │ bootstrap: await SDK_INITIALIZED → getWmeSdk()   (page context)            │
 │      │                                                                     │
 │  PURE CORE   computeOrder(closures, mode) → Map<id,rank>                    │
 │              (no DOM, no SDK — pure/deterministic)                          │
 │      │                                                                     │
 │  SDK LAYER   selection → RoadClosures.getAll() filtered by segmentId.       │
 │              SDK `status` is authoritative (the panel chip is NOT — an      │
 │              overlapping "inactive duplicate" renders a not-started chip).  │
 │              If getAll() throws, the same fields are read from              │
 │              W.model.roadClosures instead (see closuresFromModel).          │
 │      │                                                                     │
 │  DOM ADAPTER Panel cards (wz-card.closureCard) carry NO closure id, and the │
 │              card count ≠ SDK count (WME merges duplicates). So map each     │
 │              card → SDK closure by a DATE FINGERPRINT (sorted integers of    │
 │              the card's Start/End text vs the SDK ISO dates — format-        │
 │              agnostic). Ambiguous matches only occur between closures with   │
 │              identical dates, which have identical sort keys → harmless.     │
 │              Reorder cards with CSS `order` (sections are flex columns).     │
 │      │                                                                     │
 │  GLUE        SELECTION_CHANGED + FEATURE_EDITOR_OPENED + MutationObserver   │
 │              → debounced sync(); mode persisted in localStorage.           │
 └──────────────────────────────────────────────────────────────────────────┘

 SORT MODEL
   group(c):  U if status ∈ {NOT_STARTED, ACTIVE}   else  O
   key(c):    NOT_STARTED → startDate    |    everything else → endDate
              null date → sorts LAST within its group (tie-break by id)
   DEFAULT : clear order → WME native
   FUTURE  : [U asc] ++ [O desc]
   ENDED   : [O desc] ++ [U asc]
   ("now" never enters the comparator: SDK `status` encodes past/future for the
    grouping, absolute-timestamp order within a group IS order-from-now.)

 PANEL DOM (WME v2.358):
   wz-tab.closures-tab
     div.closures--<hash>
       div.closures-list           (flex column)
         [ our sort dropdown ]      ← injected as first child
         div.full-closures          (flex column) → wz-card.closureCard--<hash> ×N
         div.partial-closures       (flex column, often display:none/empty)
   Stable anchors: .closures-tab .closures-list .full-closures .partial-closures
   .closure-status-chip ; cards via [class*="closureCard"]. Only the --<hash>
   suffixes churn between builds.

 PANEL DOM (WME v2.385 beta): .closures-list, .full-closures, .partial-closures and
   .closure-status-chip are gone; those elements now have hashed class names only.
   wz-tab.closures-tab
     div.closures.closures--<hash>
       div.container--<hash>
         div.closuresList--<hash>   (flex column)   ← was div.closures-list
           [ our sort dropdown ]    ← injected as first child
           div                      (no class)
             div.fullClosures--<hash>     (flex column) → wz-card.closureCard--<hash> ×N
             div.partialClosures--<hash>  (flex column, often display:none/empty)
           div.addClosuresButtonsContainer--<hash>
*/

(function () {
  'use strict';

  // ─────────────────────────────────────────────────────────── constants ──
  const SCRIPT_ID = 'wme-closure-sort';
  const SCRIPT_NAME = 'WME Closure Sort';
  const STORAGE_KEY = 'wme-closure-sort:mode';
  const LOG = '[Closure Sort]';

  const MODES = { DEFAULT: 'default', FUTURE: 'future', ENDED: 'ended' };
  const MODE_LABELS = { default: 'Default', future: 'Future', ended: 'Ended' };
  const UP_STATUSES = new Set(['NOT_STARTED', 'ACTIVE']); // group U; all others → group O

  const CONFIG = {
    // Panel anchors. The list is matched by its old plain class and by its hashed one.
    tabSelector: '.closures-tab, [class*="closures--"]',
    listSelector: '.closures-list, [class*="closuresList" i]',
    cardSelector: '[class*="closureCard" i]',
    debounceMs: 100,
    dropdownId: 'closure-sort-control',
  };

  // ═══════════════════════════════════════════════════════════ PURE CORE ══
  // No DOM, no SDK. Deterministic.

  function parseTime(s) {
    if (!s) return null;
    const t = Date.parse(String(s).replace(' ', 'T')); // "2026-07-02 10:00" → ISO-ish
    return Number.isNaN(t) ? null : t;
  }

  // Status-aware sort key: not-started sorts by when it begins; everything
  // else (active / finished / suspended / …) sorts by when it ends.
  function keyOf(c) {
    return c.status === 'NOT_STARTED' ? parseTime(c.startDate) : parseTime(c.endDate);
  }

  // dir = +1 ascending, -1 descending. Nulls always last. Ties break by id.
  function makeCmp(dir) {
    return (a, b) => {
      const ka = keyOf(a);
      const kb = keyOf(b);
      if (ka === null && kb === null) return String(a.id).localeCompare(String(b.id));
      if (ka === null) return 1;
      if (kb === null) return -1;
      if (ka !== kb) return dir * (ka - kb);
      return String(a.id).localeCompare(String(b.id));
    };
  }

  // computeOrder(closures, mode) → Map<string id, number rank> | null (DEFAULT).
  function computeOrder(closures, mode) {
    if (mode === MODES.DEFAULT) return null;
    const U = [];
    const O = [];
    for (const c of closures) (UP_STATUSES.has(c.status) ? U : O).push(c);
    U.sort(makeCmp(+1));
    O.sort(makeCmp(-1));
    const ordered = mode === MODES.FUTURE ? U.concat(O) : O.concat(U);
    const rank = new Map();
    ordered.forEach((c, i) => rank.set(String(c.id), i));
    return rank;
  }

  // ── date fingerprint (pure): sorted integer multiset, format-agnostic ──
  // "02-07-2026 10:00" and SDK "2026-07-02 10:00" both → "0,2,7,10,2026".
  function ints(s) {
    return (String(s == null ? '' : s).match(/\d+/g) || []).map(Number).sort((a, b) => a - b).join(',');
  }
  function fingerprint(startStr, endStr) {
    return ints(startStr) + '|' + ints(endStr);
  }

  // ─────────────────────────────────────────────────── state / persistence ──
  function loadMode() {
    try {
      const m = localStorage.getItem(STORAGE_KEY);
      return Object.values(MODES).includes(m) ? m : MODES.DEFAULT;
    } catch (_) { return MODES.DEFAULT; }
  }
  function saveMode(m) {
    try { localStorage.setItem(STORAGE_KEY, m); } catch (_) { /* private mode */ }
  }
  let currentMode = loadMode();

  // ══════════════════════════════════════════════════════════ SDK LAYER ═══
  let _sdk = null;

  function selectedSegmentIds() {
    let sel = null;
    try { sel = _sdk.Editing.getSelection(); } catch (_) { return null; }
    if (!sel || sel.objectType !== 'segment' || !Array.isArray(sel.ids) || !sel.ids.length) return null;
    return new Set(sel.ids);
  }

  // Fallback for when the SDK's RoadClosures.getAll() throws. In WME v2.382 and
  // v2.385 it throws for the whole list ("Cannot read properties of null (reading
  // 'map')") as soon as one loaded closure has no `attributions`. Reads the same
  // five fields the SDK returns, from the same attributes the SDK reads them from.
  function closuresFromModel() {
    try {
      return window.W.model.roadClosures.getObjectArray().map((c) => ({
        id: c.getID(),
        segmentId: c.getAttribute('segID'),
        status: c.getAttribute('closureStatus'),
        startDate: c.getAttribute('startDate'),
        endDate: c.getAttribute('endDate'),
      }));
    } catch (_) { return []; }
  }

  // All road closures for the current selection, keyed for card matching.
  function closuresForSelection() {
    const segIds = selectedSegmentIds();
    if (!segIds) return [];
    let all;
    try {
      all = _sdk.DataModel.RoadClosures.getAll();
    } catch (_) {
      all = closuresFromModel();
    }
    return all.filter((c) => segIds.has(c.segmentId));
  }

  // Index closures by date fingerprint → queue (handles identical-date collisions).
  function indexByFingerprint(closures) {
    const map = new Map();
    for (const c of closures) {
      const fp = fingerprint(c.startDate, c.endDate);
      if (!map.has(fp)) map.set(fp, []);
      map.get(fp).push(c);
    }
    return map;
  }

  // ══════════════════════════════════════════════════════ DOM ADAPTER ════
  function readCardDates(card) {
    const txt = card.textContent.replace(/\s+/g, ' ');
    const grab = (label) => {
      const m = txt.match(new RegExp(label + ':\\s*([0-9][0-9:\\-\\/. ]*[0-9])'));
      return m ? m[1] : '';
    };
    return { start: grab('Start'), end: grab('End') };
  }

  // Every element that directly contains closure cards (full + partial sections).
  function cardContainers() {
    const tab = document.querySelector(CONFIG.tabSelector);
    const scope = tab || document;
    const cards = [...scope.querySelectorAll(CONFIG.cardSelector)];
    return [...new Set(cards.map((c) => c.parentElement).filter(Boolean))];
  }

  // Reorder one section's cards. Returns { bailed:boolean, sorted:number }.
  function sortContainer(container, fpIndex) {
    const cards = [...container.children].filter((el) => el.matches && el.matches(CONFIG.cardSelector));
    if (!cards.length) return { bailed: false, sorted: 0 };

    if (currentMode === MODES.DEFAULT) {
      for (const card of cards) card.style.order = '';
      return { bailed: false, sorted: cards.length };
    }

    // Map each card → an SDK closure by date fingerprint (consuming from the queue).
    const consumed = new Map(); // fp → index into a fresh copy of the queue
    const pairs = [];
    for (const card of cards) {
      const { start, end } = readCardDates(card);
      const fp = fingerprint(start, end);
      const bucket = fpIndex.get(fp);
      const used = consumed.get(fp) || 0;
      if (bucket && used < bucket.length) {
        pairs.push([card, bucket[used]]);
        consumed.set(fp, used + 1);
      } else {
        // Fail-safe: a card we can't map means we can't know its key → leave the
        // whole section in WME's native order rather than sort it wrong.
        for (const c of cards) c.style.order = '';
        return { bailed: true, sorted: 0 };
      }
    }

    const rank = computeOrder(pairs.map((p) => p[1]), currentMode);
    for (const [card, closure] of pairs) {
      const r = rank ? rank.get(String(closure.id)) : null;
      card.style.order = r == null ? '' : String(r);
    }
    return { bailed: false, sorted: pairs.length };
  }

  // ── dropdown (one shared control) ──────────────────────────────────
  function buildDropdown() {
    const wrap = document.createElement('div');
    wrap.id = CONFIG.dropdownId;
    wrap.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 8px;';

    const label = document.createElement('span');
    label.textContent = 'Sort';
    label.style.cssText = 'font-size:12px;opacity:0.8;white-space:nowrap;';

    let control;
    const hasWz = !!(window.customElements && customElements.get('wz-select'));
    if (hasWz) {
      control = document.createElement('wz-select');
      control.setAttribute('value', currentMode);
      control.style.cssText = 'flex:1;min-width:120px;';
      for (const m of Object.values(MODES)) {
        const opt = document.createElement('wz-option');
        opt.setAttribute('value', m);
        opt.textContent = MODE_LABELS[m];
        control.appendChild(opt);
      }
    } else {
      // Fallback: native <select> if the design-system element isn't registered.
      control = document.createElement('select');
      control.style.cssText = 'flex:1;min-width:120px;';
      for (const m of Object.values(MODES)) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = MODE_LABELS[m];
        if (m === currentMode) opt.selected = true;
        control.appendChild(opt);
      }
    }

    // wz-select is a Stencil component; be liberal about how the value arrives
    // (native change, custom event, or the element's own .value property).
    const onChange = (e) => {
      const v =
        (e && e.detail && (e.detail.value != null ? e.detail.value : e.detail)) ||
        (e && e.target && e.target.value) ||
        control.value;
      if (v && Object.values(MODES).includes(v) && v !== currentMode) {
        currentMode = v;
        saveMode(v);
        applySort();
      }
    };
    ['change', 'wz-select-changed', 'valueChange', 'input'].forEach((ev) =>
      control.addEventListener(ev, onChange)
    );

    wrap.appendChild(label);
    wrap.appendChild(control);
    return wrap;
  }

  function ensureDropdown() {
    if (document.getElementById(CONFIG.dropdownId)) return; // idempotent
    const list = document.querySelector(CONFIG.listSelector);
    if (!list) return;
    list.insertBefore(buildDropdown(), list.firstChild); // top of the list
  }

  // ═══════════════════════════════════════════════════════════ GLUE ══════
  let _debounce = null;
  let _warned = false;

  function scheduleSync() {
    clearTimeout(_debounce);
    _debounce = setTimeout(applySort, CONFIG.debounceMs);
  }

  function applySort() {
    if (!_sdk) return;
    try {
      const containers = cardContainers();
      if (!containers.length) return; // closures tab not open / no cards
      ensureDropdown();
      const fpIndex = indexByFingerprint(closuresForSelection());
      let bailed = 0;
      for (const c of containers) if (sortContainer(c, fpIndex).bailed) bailed++;
      if (bailed && !_warned) {
        console.warn(LOG, `${bailed} section(s) left native — a card could not be matched to an SDK closure.`);
        _warned = true;
      }
    } catch (e) {
      if (!_warned) { console.warn(LOG, 'sort skipped:', e); _warned = true; }
    }
  }

  function start(sdk) {
    _sdk = sdk;
    console.log(LOG, `ready (mode: ${currentMode}).`);

    try {
      sdk.Events.on({ eventName: 'wme-selection-changed', eventHandler: scheduleSync });
      sdk.Events.on({ eventName: 'wme-feature-editor-opened', eventHandler: scheduleSync });
    } catch (e) {
      console.warn(LOG, 'event subscribe failed:', e);
    }

    // childList/subtree ONLY — never `attributes`, so our own style writes can't
    // retrigger the observer (feedback-loop guard).
    const root =
      document.getElementById('edit-panel') ||
      document.querySelector('#panel-container, [class*="editPanel"], [class*="edit-panel"]') ||
      document.body;
    new MutationObserver(scheduleSync).observe(root, { childList: true, subtree: true });

    scheduleSync();
  }

  // ─────────────────────────────────────────────────────────── bootstrap ──
  function whenSdkReady(cb) {
    if (window.SDK_INITIALIZED && typeof window.SDK_INITIALIZED.then === 'function') {
      window.SDK_INITIALIZED.then(cb);
      return;
    }
    let tries = 0;
    const t = setInterval(() => {
      if (window.SDK_INITIALIZED && typeof window.SDK_INITIALIZED.then === 'function') {
        clearInterval(t);
        window.SDK_INITIALIZED.then(cb);
      } else if (++tries > 200) { // ~60s
        clearInterval(t);
        console.error(LOG, 'SDK_INITIALIZED never appeared — is the WME SDK enabled?');
      }
    }, 300);
  }

  whenSdkReady(() => {
    let sdk;
    try {
      sdk = window.getWmeSdk({ scriptId: SCRIPT_ID, scriptName: SCRIPT_NAME });
    } catch (e) {
      console.error(LOG, 'getWmeSdk failed:', e);
      return;
    }
    start(sdk);
  });
})();
