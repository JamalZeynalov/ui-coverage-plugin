/**
 * UI Tests Coverage — on-page overlay.
 *
 * Injected on demand by the popup (chrome.scripting.executeScript). For every element the tests
 * interacted with it draws a badge with the number of tests in the element's top-right corner.
 * The page itself is never modified: everything lives in a Shadow DOM layer on top of it, so
 * links keep working and page styles cannot leak in.
 *
 * API (window.__uiCoverage):
 *   show(payload) -> state   render or refresh the overlay
 *   hide()                    remove it
 *   status() -> state         {active: false} or the current state
 *   openPagePanel()           open the "tests on this page" panel
 *   setUntested(bool) -> state  mark interactive elements no test touched
 *   setView(view) -> state    'all' | 'covered' | 'untested': which badges to show
 *   onChange = fn(state)      optional callback after every change (used by the built-in demo)
 */
(() => {
    'use strict';
    if (window.__uiCoverage) return;

    const HOST_TAG = 'ui-coverage-overlay';
    const RESCAN_DELAY_MS = 400;
    const RELAYOUT_INTERVAL_MS = 1000;
    const BADGE_STEP = 24; // horizontal shift when two badges would overlap
    const MAX_BADGE_SHIFTS = 8;
    // What counts as "something a test could interact with".
    const INTERACTIVE = [
        'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
        '[contenteditable=""]', '[contenteditable=true]',
        ...['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox',
            'textbox', 'searchbox', 'slider'].map((role) => `[role=${role}]`),
    ].join(',');
    const LOCATOR_ATTRIBUTES = ['data-test', 'data-testid', 'data-test-id', 'data-qa', 'data-cy', 'id', 'name',
        'aria-label', 'placeholder', 'title'];
    const BLOCKED_EVENTS = ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup',
        'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'wheel'];

    const STYLES = `
        :host {
            all: initial;
            --green: #16a34a;
            --green-strong: #15803d;
            --bg: #ffffff;
            --fg: #111827;
            --muted: #6b7280;
            --border: #e5e7eb;
            --subtle: #f9fafb;
            --link: #2563eb;
            --warn: #b45309;
            --red: #dc2626;
            --font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
            --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        }
        @media (prefers-color-scheme: dark) {
            :host {
                --bg: #111827; --fg: #f3f4f6; --muted: #9ca3af; --border: #374151;
                --subtle: #1f2937; --link: #60a5fa; --green-strong: #4ade80; --warn: #fbbf24;
            }
        }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }

        .layer { position: fixed; top: 0; left: 0; width: 0; height: 0; }
        .layer.only-untested > :not(.untested) { display: none; }

        .outline {
            position: absolute; top: 0; left: 0; z-index: 0;
            border: 2px solid var(--green); border-radius: 4px;
            background: rgb(22 163 74 / 0.08);
            opacity: 0; transition: opacity 0.12s;
        }
        .outline.block { border-style: dashed; background: rgb(22 163 74 / 0.04); }
        .outline.show { opacity: 1; }

        .badge {
            appearance: none; margin: 0;
            position: absolute; top: 0; left: 0; z-index: 2;
            /* JS sets the 'translate' property to the corner; this centers the badge on it */
            transform: translate(-50%, -50%); transform-origin: 0 0;
            display: inline-flex; align-items: center; justify-content: center;
            min-width: 22px; height: 22px; padding: 0 4px;
            border: 2px solid #fff; border-radius: 11px;
            background: var(--green); color: #fff;
            font: 700 11px/1 var(--font); font-variant-numeric: tabular-nums;
            box-shadow: 0 1px 4px rgb(0 0 0 / 0.35);
            cursor: pointer; pointer-events: auto;
            transition: opacity 0.15s, scale 0.1s, box-shadow 0.15s;
        }
        .badge.block { z-index: 1; background: #fff; color: #15803d; border-color: var(--green); }
        .badge:hover, .badge:focus-visible, .badge.active {
            z-index: 3; scale: 1.15; outline: none;
            box-shadow: 0 0 0 3px rgb(22 163 74 / 0.35), 0 2px 6px rgb(0 0 0 / 0.35);
        }
        .badge.dim { opacity: 0.2; }
        .badge.untested { z-index: 1; background: var(--red); }
        .outline.untested { border-color: var(--red); border-style: dashed; background: rgb(220 38 38 / 0.06); }

        .tooltip {
            position: fixed; top: 0; left: 0; z-index: 4;
            display: grid; gap: 4px; max-width: 360px; padding: 8px 10px;
            border-radius: 8px; background: #111827; color: #f9fafb;
            font: 12px/1.4 var(--font); box-shadow: 0 4px 16px rgb(0 0 0 / 0.3);
        }
        .tooltip code { font: 11px/1.4 var(--mono); color: #86efac; word-break: break-all; }
        .tooltip .hint { color: #9ca3af; }

        .toolbar {
            position: fixed; left: 16px; bottom: 16px; z-index: 4;
            display: flex; align-items: center; gap: 4px; padding: 4px 4px 4px 12px;
            border: 1px solid var(--border); border-radius: 999px;
            background: var(--bg); color: var(--fg);
            font: 13px/1 var(--font); box-shadow: 0 4px 16px rgb(0 0 0 / 0.18);
            pointer-events: auto;
        }
        .toolbar .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--green); margin-right: 4px; }
        .toolbar .warn { color: var(--warn); }
        .toolbar button {
            appearance: none; border: 0; border-radius: 999px; padding: 6px 10px;
            background: transparent; color: var(--fg); font: 600 13px/1 var(--font); cursor: pointer;
        }
        .toolbar button:hover { background: var(--subtle); }
        .toolbar .untested-toggle { color: var(--red); box-shadow: inset 0 0 0 1px rgb(220 38 38 / 0.45); }
        .toolbar .untested-toggle:hover { background: rgb(220 38 38 / 0.12); }
        .toolbar .untested-toggle.on { background: var(--red); color: #fff; box-shadow: none; }

        .panel {
            position: fixed; top: 0; right: 0; z-index: 5;
            display: flex; flex-direction: column;
            width: min(420px, 100vw); height: 100vh;
            background: var(--bg); color: var(--fg);
            font: 14px/1.45 var(--font);
            box-shadow: -8px 0 24px rgb(0 0 0 / 0.18);
            pointer-events: auto;
            animation: slide-in 0.18s ease-out;
        }
        @keyframes slide-in { from { transform: translateX(24px); opacity: 0; } }
        .panel-header {
            display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
            padding: 16px 18px; border-bottom: 1px solid var(--border);
        }
        .eyebrow {
            font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
            color: var(--green-strong);
        }
        h2 { margin: 2px 0 0; font-size: 16px; font-weight: 650; }
        .icon-button {
            appearance: none; flex: none; width: 30px; height: 30px; border: 0; border-radius: 6px;
            background: transparent; color: var(--muted); font: 22px/1 var(--font); cursor: pointer;
        }
        .icon-button:hover { background: var(--subtle); color: var(--fg); }
        .panel-body {
            flex: 1; overflow: auto; padding: 14px 18px 32px;
            display: grid; gap: 18px; align-content: start;
        }
        .section-title {
            margin: 0 0 6px; font-size: 12px; font-weight: 600; letter-spacing: 0.05em;
            text-transform: uppercase; color: var(--muted);
        }
        .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
        .stat { padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; }
        .stat b { display: block; font-size: 18px; font-variant-numeric: tabular-nums; }
        .stat span { font-size: 12px; color: var(--muted); }
        .muted { color: var(--muted); }
        .small { font-size: 12px; }
        p { margin: 0; }
        a { color: var(--link); }
        .locators { display: grid; gap: 6px; }
        .locator {
            position: relative; padding: 8px 64px 8px 10px;
            border: 1px solid var(--border); border-radius: 8px; background: var(--subtle);
        }
        .locator code { font: 12px/1.45 var(--mono); word-break: break-all; }
        .copy {
            appearance: none; position: absolute; top: 6px; right: 6px;
            padding: 3px 8px; border: 1px solid var(--border); border-radius: 6px;
            background: var(--bg); color: var(--muted); font: 12px/1.2 var(--font); cursor: pointer;
        }
        .copy:hover { color: var(--fg); }
        .tests { list-style: none; margin: 0; padding: 0; }
        .test {
            display: flex; align-items: baseline; gap: 8px;
            padding: 8px 0; border-bottom: 1px solid var(--border);
        }
        .test-id {
            flex: none; min-width: 52px; font-weight: 600; font-variant-numeric: tabular-nums;
            color: var(--link); text-decoration: none;
        }
        a.test-id:hover { text-decoration: underline; }
        span.test-id { color: var(--muted); font-weight: 500; }
        .test-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
        .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
        .action {
            padding: 1px 6px; border-radius: 4px; background: var(--subtle); border: 1px solid var(--border);
            font: 11px/1.4 var(--mono); color: var(--muted);
        }
        .chip {
            appearance: none; flex: none; padding: 2px 8px;
            border: 1px solid var(--border); border-radius: 999px;
            background: transparent; color: var(--muted); font: 12px/1.4 var(--font); cursor: pointer;
        }
        .chip:hover:not(:disabled) { border-color: var(--green); color: var(--fg); }
        .chip.on { background: var(--green); border-color: var(--green); color: #fff; }
        .chip:disabled { cursor: default; opacity: 0.7; }
        .chip.danger.on { background: var(--red); border-color: var(--red); }
        .interactive { display: grid; gap: 8px; }
        .interactive-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .progress { height: 6px; border-radius: 3px; background: var(--border); overflow: hidden; }
        .progress > div { height: 100%; background: var(--green); }
        .eyebrow.danger { color: var(--red); }
        .element-name { font-weight: 600; overflow-wrap: anywhere; }
        details.missing summary { cursor: pointer; font-weight: 600; color: var(--warn); }
        details.missing .locators { margin-top: 8px; }
    `;

    /** @type {{pageUrl: string, originalUrl: string|null, locators: Array, tests: Array} | null} */
    let payload = null;
    let testOrder = new Map();
    let host = null;
    let root = null;
    let layer = null;
    let tooltip = null;
    let toolbar = null;
    let panel = null;
    let targets = [];
    let missing = [];
    let untestedEls = []; // visible interactive elements no test touched
    let untested = []; // their marks (only while showUntested)
    let interactiveTotal = 0;
    let showUntested = false;
    let onlyUntested = false; // hide the covered badges, keep the untested ones
    let activePath = null;
    let hovered = null;
    let selected = null;
    let focusKey = null;
    let refreshPanel = null;
    let pageSignature = '';
    let reportedElements = -1;
    let layoutRequested = false;
    let rescanTimer = 0;
    let intervalId = 0;
    let mutationObserver = null;
    let resizeObserver = null;

    // ---------------------------------------------------------------- helpers

    /** Tiny hyperscript: builds DOM with textContent only, never innerHTML. */
    function h(tag, props = {}, ...children) {
        const el = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value == null || value === false) continue;
            if (key === 'class') el.className = value;
            else if (key === 'text') el.textContent = value;
            else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
            else el.setAttribute(key, value === true ? '' : value);
        }
        for (const child of children.flat(Infinity)) {
            if (child != null && child !== false) el.append(child);
        }
        return el;
    }

    const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
    const isHttpUrl = (value) => typeof value === 'string' && /^https?:\/\//i.test(value);
    const sortTests = (tests) => [...tests].sort((a, b) => testOrder.get(a.key) - testOrder.get(b.key));

    function notifyExtension(elements) {
        if (elements === reportedElements) return;
        reportedElements = elements;
        try {
            chrome.runtime.sendMessage({type: 'coverage:state', elements}).catch(() => {});
        } catch {
            // Extension was reloaded or the script runs outside of an extension: nothing to notify.
        }
    }

    function evaluateXPath(xpath) {
        try {
            const snapshot = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            const nodes = [];
            for (let i = 0; i < snapshot.snapshotLength; i++) {
                const node = snapshot.snapshotItem(i);
                const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
                if (el && el !== host && el !== document.documentElement) nodes.push(el);
            }
            return {nodes};
        } catch {
            return {nodes: [], error: 'Invalid XPath'};
        }
    }

    async function copyText(text, button) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const area = h('textarea', {style: 'position:fixed;opacity:0'});
            area.value = text;
            root.append(area);
            area.select();
            document.execCommand('copy');
            area.remove();
        }
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1200);
    }

    // ---------------------------------------------------------------- mount / unmount

    function mount() {
        host = document.createElement(HOST_TAG);
        host.style.cssText = [
            'all: initial', 'display: block', 'position: fixed', 'top: 0', 'left: 0',
            'width: 0', 'height: 0', 'z-index: 2147483647', 'pointer-events: none',
        ].map((rule) => `${rule} !important`).join(';');

        root = host.attachShadow({mode: 'open'});
        try {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(STYLES);
            root.adoptedStyleSheets = [sheet];
        } catch {
            root.append(h('style', {text: STYLES}));
        }

        layer = h('div', {class: 'layer'});
        tooltip = h('div', {class: 'tooltip', role: 'tooltip', hidden: true});
        toolbar = h('div', {class: 'toolbar', role: 'status'},
            h('span', {class: 'dot'}),
            h('span', {class: 'toolbar-text'}),
            h('button', {
                type: 'button', class: 'untested-toggle', title: 'Mark interactive elements no test touched',
                onclick: () => setUntested(!showUntested),
            }),
            h('button', {type: 'button', onclick: openPagePanel}, 'Details'),
            h('button', {type: 'button', title: 'Hide coverage', 'aria-label': 'Hide coverage', onclick: hide}, '✕'),
        );
        root.append(layer, tooltip, toolbar);

        // Keep our clicks away from the page's own "click outside" handlers.
        for (const type of BLOCKED_EVENTS) root.addEventListener(type, (event) => event.stopPropagation());

        document.documentElement.append(host);

        addEventListener('scroll', onScroll, {capture: true, passive: true});
        addEventListener('resize', scheduleLayout, {passive: true});
        addEventListener('keydown', onKeydown, true);
        mutationObserver = new MutationObserver(onMutations);
        mutationObserver.observe(document.documentElement, {childList: true, subtree: true});
        resizeObserver = new ResizeObserver(scheduleLayout);
        intervalId = setInterval(scheduleLayout, RELAYOUT_INTERVAL_MS);
    }

    function hide() {
        removeEventListener('scroll', onScroll, {capture: true});
        removeEventListener('resize', scheduleLayout);
        removeEventListener('keydown', onKeydown, true);
        mutationObserver?.disconnect();
        resizeObserver?.disconnect();
        clearInterval(intervalId);
        clearTimeout(rescanTimer);
        host?.remove();

        host = root = layer = tooltip = toolbar = panel = null;
        mutationObserver = resizeObserver = null;
        payload = null;
        targets = [];
        missing = [];
        untestedEls = [];
        untested = [];
        interactiveTotal = 0;
        showUntested = onlyUntested = false;
        hovered = selected = focusKey = refreshPanel = null;
        pageSignature = '';
        notifyExtension(0);
        notifyChange();
    }

    function notifyChange() {
        try {
            window.__uiCoverage?.onChange?.(state());
        } catch {
            // a broken callback must not break the overlay
        }
    }

    // ---------------------------------------------------------------- scanning

    function createTarget(el, isUntested = false) {
        const target = {el, locators: [], tests: new Map(), isBlock: true, isUntested, visible: false};
        target.outline = h('div', {class: isUntested ? 'outline untested' : 'outline'});
        target.badge = h('button', {
            type: 'button',
            class: isUntested ? 'badge untested' : 'badge',
            onclick: (event) => {
                event.preventDefault();
                if (isUntested) openUntestedPanel(target);
                else openElementPanel(target);
            },
            onmouseenter: () => showTooltip(target),
            onmouseleave: hideTooltip,
            onfocus: () => showTooltip(target),
            onblur: hideTooltip,
        });
        layer.append(target.outline, target.badge);
        return target;
    }

    function destroyTarget(target) {
        target.outline.remove();
        target.badge.remove();
        if (hovered === target) hideTooltip();
    }

    /** Evaluate every locator, merge locators that point to the same element. */
    function scan() {
        const previous = new Map(targets.map((target) => [target.el, target]));
        const byElement = new Map();
        missing = [];

        for (const locator of payload.locators) {
            const {nodes, error} = evaluateXPath(locator.lookupXpath);
            if (nodes.length === 0) {
                missing.push({locator, reason: error || 'No element matches this XPath'});
                continue;
            }
            for (const el of nodes) {
                let target = byElement.get(el);
                if (!target) {
                    target = previous.get(el) || createTarget(el);
                    target.locators = [];
                    target.tests = new Map();
                    target.isBlock = true;
                    byElement.set(el, target);
                }
                target.locators.push(locator);
                if (!locator.isBlock) target.isBlock = false;
                for (const test of locator.tests) {
                    const known = target.tests.get(test.key);
                    target.tests.set(test.key, known
                        ? {...known, actions: [...new Set([...(known.actions || []), ...(test.actions || [])])]}
                        : test);
                }
            }
        }

        for (const [el, target] of previous) {
            if (!byElement.has(el)) destroyTarget(target);
        }

        // Element badges are placed first so they keep the exact corner when badges collide.
        targets = [...byElement.values()].sort((a, b) => a.isBlock - b.isBlock);

        resizeObserver.disconnect();
        for (const target of targets) {
            const count = target.tests.size;
            const kind = target.isBlock ? 'block' : 'element';
            target.badge.textContent = count > 99 ? '99+' : String(count);
            target.badge.classList.toggle('block', target.isBlock);
            target.outline.classList.toggle('block', target.isBlock);
            target.badge.setAttribute('aria-label', `${plural(count, 'test')} interacted with this ${kind}`);
            resizeObserver.observe(target.el);
        }

        findUntested();
        syncUntestedMarks();

        renderToolbar();
        notifyExtension(targets.length);
        layout();

        const signature = `${targets.length}:${missing.length}:${untestedEls.length}:${interactiveTotal}`;
        if (selected && !targets.includes(selected) && !untested.includes(selected)) closePanel();
        else if (refreshPanel && signature !== pageSignature) refreshPanel();
        pageSignature = signature;
    }

    function isShown(el) {
        if (el.checkVisibility && !el.checkVisibility({visibilityProperty: true})) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    /**
     * Visible interactive elements that no test touched. An element counts as covered when a
     * covered (non-block) element is the element itself, inside it or around it: a test that
     * clicked <a><span>Buy</span></a> through the span did use the link.
     * Nested interactive elements are counted once, by the outermost one.
     */
    function findUntested() {
        const candidates = [...document.querySelectorAll(INTERACTIVE)]
            .filter((el) => !host.contains(el) && !el.closest('[data-ui-coverage-ignore]') && isShown(el));
        const candidateSet = new Set(candidates);
        const outermost = candidates.filter((el) => {
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
                if (candidateSet.has(parent)) return false;
            }
            return true;
        });
        const covered = targets.filter((target) => !target.isBlock).map((target) => target.el);
        const isCovered = (el) => covered.some((c) => c === el || c.contains(el) || el.contains(c));

        interactiveTotal = outermost.length;
        untestedEls = outermost.filter((el) => !isCovered(el));
    }

    function syncUntestedMarks() {
        const previous = new Map(untested.map((mark) => [mark.el, mark]));
        untested = showUntested
            ? untestedEls.map((el) => previous.get(el) || createTarget(el, true))
            : [];
        const keep = new Set(untested);
        for (const mark of previous.values()) {
            if (!keep.has(mark)) destroyTarget(mark);
        }
        for (const mark of untested) {
            mark.badge.textContent = '0';
            mark.badge.setAttribute('aria-label', `No test interacted with this ${describe(mark.el)}`);
        }
    }

    function setUntested(value) {
        showUntested = Boolean(value);
        if (!showUntested) onlyUntested = false; // otherwise nothing would be left on the page
        layer.classList.toggle('only-untested', onlyUntested);
        if (selected?.isUntested) closePanel();
        syncUntestedMarks();
        renderToolbar();
        layout();
        for (const chip of panel?.querySelectorAll('.untested-chip') ?? []) chip.classList.toggle('on', showUntested);
    }

    /** Short human description: <button> "Sign in". */
    function describe(el) {
        const label = el.getAttribute('aria-label') || el.labels?.[0]?.textContent.trim().replace(/\s+/g, ' ')
            || el.getAttribute('placeholder') || el.getAttribute('title')
            || el.textContent.trim().replace(/\s+/g, ' ') || el.getAttribute('name') || el.value || '';
        const text = label.length > 40 ? `${label.slice(0, 39)}…` : label;
        return text ? `<${el.localName}> "${text}"` : `<${el.localName}>`;
    }

    function xpathLiteral(value) {
        if (!value.includes("'")) return `'${value}'`;
        if (!value.includes('"')) return `"${value}"`;
        return `concat('${value.split("'").join(`', "'", '`)}')`;
    }

    function isUnique(xpath, el) {
        const {nodes} = evaluateXPath(xpath);
        return nodes.length === 1 && nodes[0] === el;
    }

    /** A locator for an untested element, so writing the missing test starts with one. */
    function suggestXPath(el) {
        const tag = el.localName;
        for (const attribute of LOCATOR_ATTRIBUTES) {
            const value = el.getAttribute(attribute);
            if (!value || value.length > 80) continue;
            const xpath = `//${tag}[@${attribute}=${xpathLiteral(value)}]`;
            if (isUnique(xpath, el)) return xpath;
        }
        const text = el.textContent.trim().replace(/\s+/g, ' ');
        if (text && text.length <= 50) {
            const xpath = `//${tag}[normalize-space()=${xpathLiteral(text)}]`;
            if (isUnique(xpath, el)) return xpath;
        }
        // Path from the closest ancestor with a unique id, or from <html>.
        const steps = [];
        for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
            const id = node.getAttribute('id');
            if (id && isUnique(`//*[@id=${xpathLiteral(id)}]`, node)) {
                return `//*[@id=${xpathLiteral(id)}]${steps.length ? '/' + steps.join('/') : ''}`;
            }
            const siblings = [...node.parentElement.children].filter((child) => child.localName === node.localName);
            steps.unshift(siblings.length > 1 ? `${node.localName}[${siblings.indexOf(node) + 1}]` : node.localName);
        }
        return `/html/${steps.join('/')}`;
    }

    function scheduleRescan() {
        clearTimeout(rescanTimer);
        rescanTimer = setTimeout(() => payload && scan(), RESCAN_DELAY_MS);
    }

    function onMutations(records) {
        const ours = (node) => node === host;
        const relevant = records.some((record) =>
            ![...record.addedNodes, ...record.removedNodes].every(ours));
        if (!relevant) return;

        if (!host.isConnected) document.documentElement.append(host);
        if (location.pathname !== activePath) {
            hide(); // SPA navigation: these locators belong to another page
            return;
        }
        scheduleRescan();
    }

    // ---------------------------------------------------------------- layout

    function scheduleLayout() {
        if (layoutRequested || !host) return;
        layoutRequested = true;
        requestAnimationFrame(layout);
    }

    function layout() {
        layoutRequested = false;
        if (!host) return;

        const viewportWidth = document.documentElement.clientWidth || innerWidth;
        const viewportHeight = document.documentElement.clientHeight || innerHeight;
        const placed = [];
        const overlaps = (x, y) => placed.some((p) => Math.abs(p.x - x) < BADGE_STEP - 4 && Math.abs(p.y - y) < BADGE_STEP - 4);

        for (const target of [...targets, ...untested]) {
            const rect = target.el.isConnected ? target.el.getBoundingClientRect() : null;
            target.visible = Boolean(rect)
                && (rect.width > 0 || rect.height > 0)
                && rect.bottom > 0 && rect.right > 0
                && rect.top < viewportHeight && rect.left < viewportWidth;
            target.badge.hidden = !target.visible;
            target.outline.hidden = !target.visible;
            if (!target.visible) continue;

            Object.assign(target.outline.style, {
                transform: `translate(${rect.left}px, ${rect.top}px)`,
                width: `${rect.width}px`,
                height: `${rect.height}px`,
            });

            let x = clamp(rect.right, 12, viewportWidth - 12);
            const y = clamp(rect.top, 12, viewportHeight - 12);
            for (let shift = 0; shift < MAX_BADGE_SHIFTS && overlaps(x, y); shift++) x -= BADGE_STEP;
            placed.push({x, y});
            target.badge.style.translate = `${x}px ${y}px`;
        }
        applyEmphasis();
    }

    /** Outlines for the hovered / selected / focused targets, dimming for the rest when a test is focused. */
    function applyEmphasis() {
        for (const target of [...targets, ...untested]) {
            const inFocus = focusKey != null && target.tests.has(focusKey);
            target.outline.classList.toggle('show', target === hovered || target === selected || inFocus);
            target.badge.classList.toggle('active', target === selected);
            target.badge.classList.toggle('dim', focusKey != null && !inFocus);
        }
    }

    function onScroll() {
        hideTooltip();
        scheduleLayout();
    }

    function onKeydown(event) {
        if (event.key === 'Escape' && panel && !panel.hidden) closePanel();
    }

    // ---------------------------------------------------------------- tooltip & toolbar

    function showTooltip(target) {
        hovered = target;
        applyEmphasis();

        const count = target.tests.size;
        const extra = target.locators.length - 1;
        if (target.isUntested) {
            tooltip.replaceChildren(
                h('strong', {text: 'Not covered by any test'}),
                h('span', {text: describe(target.el)}),
                h('span', {class: 'hint', text: 'Click for a suggested locator'}),
            );
        } else tooltip.replaceChildren(...[
            h('strong', {text: `${plural(count, 'test')} · ${target.isBlock ? 'block' : 'element'}`}),
            h('code', {text: target.locators[0].xpath}),
            actionsOf(target).length > 0 && h('span', {text: actionsOf(target).join(' · ')}),
            extra > 0 && h('span', {class: 'hint', text: `+ ${plural(extra, 'more locator')}`}),
            h('span', {class: 'hint', text: 'Click for details'}),
        ].filter(Boolean));
        tooltip.hidden = false;

        const badgeRect = target.badge.getBoundingClientRect();
        const tipRect = tooltip.getBoundingClientRect();
        const left = clamp(badgeRect.right - tipRect.width, 8, innerWidth - tipRect.width - 8);
        let top = badgeRect.bottom + 6;
        if (top + tipRect.height > innerHeight - 8) top = badgeRect.top - tipRect.height - 6;
        tooltip.style.transform = `translate(${left}px, ${Math.max(8, top)}px)`;
    }

    /** Every way the tests used the element: click, fill, to_have_text... */
    function actionsOf(target) {
        return [...new Set([...target.tests.values()].flatMap((test) => test.actions || []))];
    }

    function hideTooltip() {
        if (!tooltip) return;
        tooltip.hidden = true;
        hovered = null;
        applyEmphasis();
    }

    function renderToolbar() {
        const text = toolbar.querySelector('.toolbar-text');
        text.replaceChildren(plural(targets.length, 'covered element'));
        if (missing.length) {
            text.append(' · ', h('span', {class: 'warn', text: `${missing.length} not found`}));
        }
        const toggle = toolbar.querySelector('.untested-toggle');
        toggle.textContent = `${untestedEls.length} untested`;
        toggle.hidden = untestedEls.length === 0 && !showUntested;
        toggle.classList.toggle('on', showUntested);
        toggle.setAttribute('aria-pressed', String(showUntested));
        notifyChange();
    }

    // ---------------------------------------------------------------- side panel

    function renderPanel({eyebrow, title, body, keepScroll = false, danger = false}) {
        if (!panel) {
            panel = h('aside', {class: 'panel', role: 'dialog', 'aria-label': 'UI tests coverage'});
            root.append(panel);
        }
        const scrollTop = keepScroll ? panel.querySelector('.panel-body')?.scrollTop ?? 0 : 0;
        panel.replaceChildren(
            h('header', {class: 'panel-header'},
                h('div', {}, h('div', {class: danger ? 'eyebrow danger' : 'eyebrow', text: eyebrow}), h('h2', {text: title})),
                h('button', {
                    type: 'button', class: 'icon-button', title: 'Close (Esc)', 'aria-label': 'Close',
                    onclick: closePanel,
                }, '×'),
            ),
            h('div', {class: 'panel-body'}, body),
        );
        panel.hidden = false;
        panel.querySelector('.panel-body').scrollTop = scrollTop;
        toolbar.hidden = true;
    }

    function closePanel() {
        if (panel) panel.hidden = true;
        if (toolbar) toolbar.hidden = false;
        selected = focusKey = refreshPanel = null;
        applyEmphasis();
    }

    function section(title, ...content) {
        return h('section', {}, h('h3', {class: 'section-title', text: title}), content);
    }

    function locatorCard(locator, note) {
        const copy = h('button', {type: 'button', class: 'copy', text: 'Copy'});
        copy.addEventListener('click', () => copyText(locator.xpath, copy));
        return h('div', {class: 'locator'},
            h('code', {text: locator.xpath}),
            locator.lookupXpath !== locator.xpath
                ? h('p', {class: 'muted small', text: `Found by: ${locator.lookupXpath}`})
                : null,
            note ? h('p', {class: 'muted small', text: note}) : null,
            copy,
        );
    }

    function testRow(test, extra) {
        const id = test.url
            ? h('a', {class: 'test-id', href: test.url, target: '_blank', rel: 'noopener noreferrer', text: `#${test.id}`})
            : h('span', {class: 'test-id', text: test.id ? `#${test.id}` : 'No ID'});
        const actions = test.actions?.length
            ? h('span', {class: 'actions'}, test.actions.map((action) => h('code', {class: 'action', text: action})))
            : null;
        return h('li', {class: 'test'}, id, h('span', {class: 'test-name'}, test.name, actions), extra);
    }

    function openElementPanel(target) {
        selected = target;
        focusKey = null;
        refreshPanel = null;
        hideTooltip();

        const tests = sortTests(target.tests.values());
        const kind = target.isBlock ? 'block' : 'element';
        renderPanel({
            eyebrow: target.isBlock ? 'Block' : 'Element',
            title: `${plural(tests.length, 'test')} interacted with this ${kind}`,
            body: [
                section(target.locators.length === 1 ? 'Locator' : plural(target.locators.length, 'locator'),
                    h('div', {class: 'locators'}, target.locators.map((locator) => locatorCard(locator)))),
                section('Tests', h('ul', {class: 'tests'}, tests.map((test) => testRow(test)))),
            ],
        });
        applyEmphasis();
    }

    function openUntestedPanel(target) {
        selected = target;
        focusKey = null;
        refreshPanel = null;
        hideTooltip();

        const xpath = suggestXPath(target.el);
        renderPanel({
            eyebrow: 'Not covered',
            danger: true,
            title: 'No test interacted with this element',
            body: [
                h('p', {class: 'element-name', text: describe(target.el)}),
                section('Suggested locator',
                    h('div', {class: 'locators'}, locatorCard({xpath, lookupXpath: xpath},
                        'Generated from the current page. Check it before using it in a test.'))),
            ],
        });
        applyEmphasis();
    }

    function openPagePanel() {
        selected = null;
        refreshPanel = renderPagePanel;
        hideTooltip();
        renderPagePanel(false);
        applyEmphasis();
    }

    function toggleFocus(key) {
        focusKey = focusKey === key ? null : key;
        for (const chip of panel.querySelectorAll('.chip[data-key]')) {
            chip.classList.toggle('on', chip.dataset.key === focusKey);
        }
        applyEmphasis();
    }

    function renderPagePanel(keepScroll = true) {
        const elementsPerTest = new Map();
        for (const target of targets) {
            for (const key of target.tests.keys()) elementsPerTest.set(key, (elementsPerTest.get(key) || 0) + 1);
        }
        const total = payload.locators.length;
        const stat = (value, label) => h('div', {class: 'stat'}, h('b', {text: String(value)}), h('span', {text: label}));

        const coveredInteractive = interactiveTotal - untestedEls.length;
        const percent = interactiveTotal ? Math.round((coveredInteractive / interactiveTotal) * 100) : 100;
        const interactive = section('Interactive elements',
            h('div', {class: 'interactive'},
                h('div', {class: 'interactive-row'},
                    h('span', {text: `${coveredInteractive} of ${interactiveTotal} covered (${percent}%)`}),
                    untestedEls.length
                        ? h('button', {
                            type: 'button',
                            class: `chip danger untested-chip${showUntested ? ' on' : ''}`,
                            title: 'Mark interactive elements no test touched',
                            onclick: () => setUntested(!showUntested),
                        }, `${untestedEls.length} untested`)
                        : null,
                ),
                h('div', {class: 'progress'}, Object.assign(h('div'), {style: `width: ${percent}%`})),
                h('p', {class: 'muted small',
                    text: 'Visible links, buttons, inputs and other controls. Blocks don’t count as covering their content.'}),
            ));

        const tests = payload.tests.map((test) => {
            const count = elementsPerTest.get(test.key) || 0;
            const chip = h('button', {
                type: 'button',
                class: `chip${focusKey === test.key ? ' on' : ''}`,
                'data-key': test.key,
                title: count ? 'Show only the elements this test used' : 'None of its elements is on the page now',
                disabled: count === 0,
                onclick: () => toggleFocus(test.key),
            }, count ? plural(count, 'element') : 'not found');
            return testRow(test, chip);
        });

        renderPanel({
            keepScroll,
            eyebrow: 'This page',
            title: 'Page coverage',
            body: [
                h('div', {class: 'stats'},
                    stat(payload.tests.length, payload.tests.length === 1 ? 'test' : 'tests'),
                    stat(targets.length, targets.length === 1 ? 'element' : 'elements'),
                    stat(`${total - missing.length}/${total}`, 'locators found'),
                ),
                isHttpUrl(payload.originalUrl)
                    ? h('p', {class: 'muted small'}, 'Recorded on ',
                        h('a', {href: payload.originalUrl, target: '_blank', rel: 'noopener noreferrer', text: payload.originalUrl}))
                    : null,
                interactive,
                missing.length
                    ? h('details', {class: 'missing'},
                        h('summary', {text: `${plural(missing.length, 'locator')} not found on this page`}),
                        h('div', {class: 'locators'}, missing.map((item) => locatorCard(item.locator, item.reason))))
                    : null,
                section('Tests', h('p', {class: 'muted small', text: 'Click a chip to see only the elements of that test.'}),
                    h('ul', {class: 'tests'}, tests)),
            ],
        });
    }

    // ---------------------------------------------------------------- public API

    function state() {
        if (!payload) return {active: false};
        return {
            active: true,
            pageUrl: payload.pageUrl,
            elements: targets.length,
            locators: payload.locators.length,
            found: payload.locators.length - missing.length,
            missing: missing.length,
            interactive: interactiveTotal,
            untested: untestedEls.length,
            showUntested,
            view: onlyUntested ? 'untested' : showUntested ? 'all' : 'covered',
        };
    }

    window.__uiCoverage = {
        show(newPayload) {
            payload = newPayload;
            testOrder = new Map(payload.tests.map((test, index) => [test.key, index]));
            activePath = location.pathname;
            if (!host) mount();
            scan();
            return state();
        },
        hide() {
            hide();
            return state();
        },
        status: state,
        setUntested(value) {
            if (payload) setUntested(value);
            return state();
        },
        setView(view) {
            if (!payload) return state();
            onlyUntested = view === 'untested';
            if (onlyUntested && selected && !selected.isUntested) closePanel();
            setUntested(view !== 'covered');
            return state();
        },
        openPagePanel() {
            if (payload) openPagePanel();
            return state();
        },
    };
})();
