/**
 * Pure helpers for the coverage report. No chrome.* APIs here, so the module can be
 * imported by the popup, the options page and tests alike.
 *
 * Report format (produced by https://github.com/JamalZeynalov/ui-coverage-example):
 * {
 *   "<normalized page url>": {
 *     "<xpath>": [
 *       { "allure_id": 123 | null, "test_name": "...", "is_block": false,
 *         "outer_xpath": "..." | null, "original_page_url": "https://..." },
 *       ...one entry per interaction
 *     ]
 *   }
 * }
 */

/**
 * Normalize a page URL the same way the report generator does:
 * origin + path, every digit sequence replaced by "X", no trailing slash,
 * query string and hash dropped.
 */
export function normalizePageUrl(rawUrl) {
    const url = new URL(rawUrl);
    let path = url.pathname.replace(/\d+/g, 'X');
    if (path.endsWith('/')) path = path.slice(0, -1);
    return url.origin + path;
}

function pathOf(normalizedUrl) {
    try {
        return new URL(normalizedUrl).pathname.replace(/\/$/, '');
    } catch {
        return null;
    }
}

/**
 * Find the report entry for a tab URL.
 * Exact match first; otherwise match by path only, so a report recorded on a test
 * environment still works on another host (staging, localhost, ...).
 *
 * @returns {{key: string, matchedBy: 'exact' | 'path'} | null}
 */
export function findPage(report, tabUrl) {
    let normalized;
    try {
        normalized = normalizePageUrl(tabUrl);
    } catch {
        return null;
    }
    if (Object.hasOwn(report, normalized)) return {key: normalized, matchedBy: 'exact'};

    const path = pathOf(normalized);
    const key = Object.keys(report).find((candidate) => pathOf(candidate) === path);
    return key ? {key, matchedBy: 'path'} : null;
}

/** Stable identity of a test: Allure ID when present, the test name otherwise. */
export function testKey(entry) {
    return entry.allure_id != null ? `id:${entry.allure_id}` : `name:${entry.test_name}`;
}

function toTest(entry) {
    return {
        key: testKey(entry),
        id: entry.allure_id != null ? String(entry.allure_id) : null,
        name: entry.test_name || 'Unnamed test',
    };
}

/** Numeric IDs first (ascending), then tests without an ID by name. */
export function compareTests(a, b) {
    if (a.id != null && b.id != null) return Number(a.id) - Number(b.id) || a.id.localeCompare(b.id);
    if (a.id != null) return -1;
    if (b.id != null) return 1;
    return a.name.localeCompare(b.name);
}

/**
 * Turn the raw data of one page into the model the overlay renders.
 * Duplicate interactions of the same test with the same locator are collapsed.
 */
export function buildPageModel(pageData) {
    const locators = [];
    const tests = new Map();
    let originalUrl = null;

    for (const [xpath, entries] of Object.entries(pageData)) {
        if (!Array.isArray(entries) || entries.length === 0) continue;

        const locatorTests = new Map();
        for (const entry of entries) {
            const test = toTest(entry);
            if (!locatorTests.has(test.key)) locatorTests.set(test.key, {...test, actions: []});
            if (!tests.has(test.key)) tests.set(test.key, test);
            // "action" is written by pytest-ui-coverage (click, fill, to_have_text...); older reports have none.
            const actions = locatorTests.get(test.key).actions;
            if (entry.action && !actions.includes(entry.action)) actions.push(entry.action);
            originalUrl ??= entry.original_page_url || null;
        }

        const first = entries[0];
        locators.push({
            xpath,
            lookupXpath: first.outer_xpath || xpath,
            isBlock: Boolean(first.is_block),
            interactions: entries.length,
            tests: [...locatorTests.values()].sort(compareTests),
        });
    }

    return {locators, tests: [...tests.values()].sort(compareTests), originalUrl};
}

/** Per-page summary for the "Covered pages" list. */
export function summarizeReport(report) {
    const allTests = new Set();
    let locatorCount = 0;

    const pages = Object.entries(report).map(([url, pageData]) => {
        const model = buildPageModel(pageData);
        model.tests.forEach((test) => allTests.add(test.key));
        locatorCount += model.locators.length;
        return {
            url,
            openUrl: model.originalUrl || url,
            tests: model.tests.length,
            locators: model.locators.length,
        };
    });
    pages.sort((a, b) => a.url.localeCompare(b.url));

    return {pages, tests: allTests.size, locators: locatorCount};
}

/** Throw a readable error when the file is not a coverage report. */
export function validateReport(data) {
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    if (!isObject(data)) throw new Error('Expected a JSON object with page URLs as keys.');

    const pages = Object.entries(data);
    if (pages.length === 0) throw new Error('The report contains no pages.');

    for (const [url, locators] of pages) {
        if (!isObject(locators)) throw new Error(`"${url}" must map XPath locators to arrays of tests.`);
        for (const [xpath, entries] of Object.entries(locators)) {
            if (!Array.isArray(entries)) throw new Error(`Locator "${xpath}" on "${url}" must be an array.`);
        }
    }
    return data;
}

/** Build a link to a test case from the template in the settings, e.g. "https://allure.example.com/testcase/{id}". */
export function testCaseUrl(template, id) {
    if (!template || id == null) return null;
    const url = template.replaceAll('{id}', encodeURIComponent(id));
    return /^https?:\/\//i.test(url) ? url : null;
}
