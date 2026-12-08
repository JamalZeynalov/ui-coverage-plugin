/**
 * Built-in demo: opened from the popup (or right after install) as an extension page.
 * Shows the coverage of the bundled report at once, without uploading anything.
 * When the page is served over http (README / tests), it behaves like any other site.
 */
import {buildPageModel, findPage} from '../lib/coverage.js';

for (const form of document.querySelectorAll('form')) {
    form.addEventListener('submit', (event) => event.preventDefault());
}

if (location.protocol === 'chrome-extension:') {
    await loadScript('../content/overlay.js');
    const report = await (await fetch('report.json')).json();
    const match = findPage(report, location.href);
    const model = buildPageModel(report[match.key]);
    const payload = {
        pageUrl: match.key,
        originalUrl: null,
        tests: model.tests,
        locators: model.locators,
    };
    const show = () => {
        window.__uiCoverage.show(payload);
        if (document.body.dataset.demoUntested !== undefined) window.__uiCoverage.setUntested(true);
    };

    const button = document.getElementById('demoShow');
    button.hidden = false;
    button.addEventListener('click', show);
    show();
}

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const script = Object.assign(document.createElement('script'), {src, onload: resolve, onerror: reject});
        document.head.append(script);
    });
}
