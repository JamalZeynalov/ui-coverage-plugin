import {buildPageModel, findPage, normalizePageUrl, summarizeReport, testCaseUrl, validateReport} from '../lib/coverage.js';
import {clearReport, getSettings, loadReport, migrateLegacyReport, saveReport} from '../lib/storage.js';

const OVERLAY_FILE = 'src/content/overlay.js';
const DEMO_URL = chrome.runtime.getURL('src/demo/index.html');
const DEMO_PREFIX = chrome.runtime.getURL('src/demo/');

const $ = (id) => document.getElementById(id);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const isHttpUrl = (value) => /^https?:\/\//i.test(value || '');

const state = {
    tab: null,
    settings: null,
    report: null,
    meta: null,
    summary: null,
    match: null, // {key, matchedBy} of the active tab in the report
    overlay: null, // state reported by the on-page overlay
    busy: false,
};

init().catch((error) => showError(error.message));

async function init() {
    bindEvents();

    const [[tab], settings, stored] = await Promise.all([
        chrome.tabs.query({active: true, currentWindow: true}),
        getSettings(),
        loadReport(),
    ]);
    state.tab = tab;
    state.settings = settings;

    if (!stored.report) {
        try {
            if (await migrateLegacyReport()) Object.assign(stored, await loadReport());
        } catch (error) {
            console.warn('Could not migrate the report of v1:', error);
        }
    }
    setReport(stored.report, stored.meta);
    state.overlay = await overlayStatus();
    render();
}

function bindEvents() {
    $('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
    for (const id of ['openDemo', 'openDemoHint']) {
        $(id).addEventListener('click', () => chrome.tabs.create({url: DEMO_URL}));
    }
    $('fileInput').addEventListener('change', onFileChosen);
    $('removeReport').addEventListener('click', onRemoveReport);
    $('toggleCoverage').addEventListener('click', onToggleCoverage);
    $('pageTests').addEventListener('click', onPageTests);
    $('toggleUntested').addEventListener('click', onToggleUntested);
    $('pagesFilter').addEventListener('input', renderPages);
}

// ------------------------------------------------------------------ state

function setReport(report, meta) {
    state.report = report;
    state.meta = meta;
    state.summary = report ? summarizeReport(report) : null;
    state.match = report && canRunOnTab() ? findPage(report, state.tab.url) : null;
}

function canRunOnTab() {
    return /^(https?|file):/i.test(state.tab?.url || '');
}

function buildPayload() {
    const model = buildPageModel(state.report[state.match.key]);
    const withLink = (test) => ({...test, url: testCaseUrl(state.settings.testLinkTemplate, test.id)});
    return {
        pageUrl: state.match.key,
        originalUrl: model.originalUrl,
        tests: model.tests.map(withLink),
        locators: model.locators.map((locator) => ({...locator, tests: locator.tests.map(withLink)})),
    };
}

// ------------------------------------------------------------------ talking to the page

async function overlayStatus() {
    if (!canRunOnTab()) return null;
    try {
        const [{result}] = await chrome.scripting.executeScript({
            target: {tabId: state.tab.id},
            func: () => window.__uiCoverage?.status() ?? null,
        });
        return result;
    } catch {
        return null; // page does not allow scripts (Web Store, PDF viewer, ...)
    }
}

async function runOverlay(method, arg = null) {
    const target = {tabId: state.tab.id};
    await chrome.scripting.executeScript({target, files: [OVERLAY_FILE]});
    const [{result}] = await chrome.scripting.executeScript({
        target,
        func: (name, value) => window.__uiCoverage[name](value),
        args: [method, arg],
    });
    return result;
}

/** Run an action with the buttons disabled; errors end up in the report card. */
async function withBusy(action) {
    if (state.busy) return;
    state.busy = true;
    hideError();
    render();
    try {
        await action();
    } catch (error) {
        showError(error.message);
    } finally {
        state.busy = false;
        render();
    }
}

// ------------------------------------------------------------------ handlers

async function onFileChosen(event) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    await withBusy(async () => {
        let report;
        try {
            report = validateReport(JSON.parse(await file.text()));
        } catch (error) {
            throw new Error(`${file.name} is not a coverage report: ${error.message}`);
        }
        const meta = await saveReport(report, file.name);
        setReport(report, meta);

        // Keep an already visible overlay in sync with the new report.
        if (state.overlay?.active) {
            state.overlay = state.match ? await runOverlay('show', buildPayload()) : await runOverlay('hide');
        }
    });
}

async function onRemoveReport() {
    await withBusy(async () => {
        await clearReport();
        if (state.overlay?.active) state.overlay = await runOverlay('hide');
        setReport(null, null);
    });
}

async function onToggleCoverage() {
    await withBusy(async () => {
        state.overlay = state.overlay?.active
            ? await runOverlay('hide')
            : await runOverlay('show', buildPayload());
    });
}

async function onToggleUntested() {
    await withBusy(async () => {
        state.overlay = await runOverlay('setUntested', !state.overlay?.showUntested);
    });
}

async function onPageTests() {
    await withBusy(async () => {
        if (!state.overlay?.active) await runOverlay('show', buildPayload());
        state.overlay = await runOverlay('openPagePanel');
        window.close(); // the panel opens on the right, right under the popup
    });
}

// ------------------------------------------------------------------ rendering

function render() {
    // On the demo the coverage is already on the page: show how to get it for your own app instead.
    const onDemo = Boolean(state.tab?.url?.startsWith(DEMO_PREFIX));
    $('demoGuide').hidden = !onDemo;
    $('openDemo').hidden = onDemo;
    $('reportCard').hidden = onDemo;
    if (onDemo) {
        $('pageCard').hidden = $('pagesCard').hidden = true;
        return;
    }
    renderReport();
    renderPage();
    renderPages();
}

function renderReport() {
    const {report, meta} = state;
    $('dropzone').hidden = Boolean(report);
    $('demoHint').hidden = Boolean(report);
    $('reportInfo').hidden = !report;
    if (!report) return;

    $('reportName').textContent = meta?.fileName || 'report.json';
    $('reportName').title = meta?.fileName || '';
    $('reportMeta').textContent =
        `${plural(state.summary.pages.length, 'page')} · ${plural(state.summary.tests, 'test')}`;
    $('reportDate').textContent = meta?.loadedAt
        ? `Loaded ${new Date(meta.loadedAt).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'})}`
        : '';
    $('removeReport').disabled = state.busy;
}

function renderPage() {
    const card = $('pageCard');
    card.hidden = !state.report;
    if (!state.report) return;

    const status = $('pageStatus');
    const actions = $('pageActions');
    const result = $('scanResult');
    let pageUrl = state.tab?.url || '';
    try {
        pageUrl = normalizePageUrl(pageUrl);
    } catch {
        // keep the raw URL
    }
    $('pageUrl').textContent = pageUrl;

    actions.hidden = true;
    result.hidden = true;
    $('untestedRow').hidden = true;

    if (!canRunOnTab()) {
        setStatus(status, 'off', 'Coverage can’t be shown on this kind of page.');
        return;
    }
    if (!state.match) {
        setStatus(status, 'off', 'This page is not in the report.');
        return;
    }

    const model = buildPageModel(state.report[state.match.key]);
    setStatus(status, 'ok', `${plural(model.locators.length, 'locator')} · ${plural(model.tests.length, 'test')}`);
    if (state.match.matchedBy === 'path') {
        status.append(Object.assign(document.createElement('div'), {
            className: 'small muted',
            textContent: `Matched by path with ${state.match.key}`,
        }));
    }

    actions.hidden = false;
    const active = Boolean(state.overlay?.active);
    $('toggleCoverage').textContent = active ? 'Hide coverage' : 'Show coverage';
    $('toggleCoverage').classList.toggle('primary', !active);
    $('toggleCoverage').disabled = state.busy;
    $('pageTests').disabled = state.busy;

    if (active) {
        const {elements, found, locators, missing} = state.overlay;
        result.hidden = false;
        result.replaceChildren(`${plural(elements, 'element')} marked · ${found}/${locators} locators found`);
        if (missing) {
            const warn = document.createElement('span');
            warn.className = 'warn';
            warn.textContent = ` · ${missing} not found (see “Tests on this page”)`;
            result.append(warn);
        }

        const {interactive = 0, untested = 0, showUntested = false} = state.overlay;
        const percent = interactive ? Math.round(((interactive - untested) / interactive) * 100) : 100;
        $('untestedRow').hidden = interactive === 0;
        $('untestedText').textContent = `Interactive: ${interactive - untested}/${interactive} covered (${percent}%)`;
        const toggle = $('toggleUntested');
        toggle.textContent = showUntested ? 'Hide untested' : `Mark ${untested} untested`;
        toggle.setAttribute('aria-pressed', String(showUntested));
        toggle.disabled = state.busy || (untested === 0 && !showUntested);
    }
}

function setStatus(el, kind, text) {
    el.className = `page-status ${kind}`;
    el.textContent = text;
}

function renderPages() {
    const card = $('pagesCard');
    card.hidden = !state.report;
    if (!state.report) return;

    const pages = state.summary.pages;
    const filter = $('pagesFilter').value.trim().toLowerCase();
    const visible = filter ? pages.filter((page) => page.url.toLowerCase().includes(filter)) : pages;
    $('pagesCount').textContent = String(pages.length);
    $('pagesFilter').hidden = pages.length < 6;

    const items = visible.map((page) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `page-link${page.url === state.match?.key ? ' current' : ''}`;
        button.title = isHttpUrl(page.openUrl) ? `Open ${page.openUrl}` : page.url;
        button.disabled = !isHttpUrl(page.openUrl);
        button.addEventListener('click', () => chrome.tabs.create({url: page.openUrl}));

        const url = Object.assign(document.createElement('span'), {className: 'url', textContent: page.url});
        const count = Object.assign(document.createElement('span'), {
            className: 'count',
            textContent: plural(page.tests, 'test'),
        });
        button.append(url, count);

        const item = document.createElement('li');
        item.append(button);
        return item;
    });

    if (items.length === 0) {
        items.push(Object.assign(document.createElement('li'), {className: 'empty', textContent: 'No pages match.'}));
    }
    $('pagesList').replaceChildren(...items);
}

function showError(message) {
    const el = $('reportError');
    el.textContent = message;
    el.hidden = false;
}

function hideError() {
    $('reportError').hidden = true;
}
