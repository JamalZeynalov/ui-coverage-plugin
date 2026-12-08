/**
 * Built-in demo: opened from the popup (or right after install) as an extension page.
 * Shows the coverage of the bundled report at once, without uploading anything.
 * When the page is served over http (README / tests), it behaves like any other site.
 */
import {buildPageModel, findPage} from '../lib/coverage.js';

for (const form of document.querySelectorAll('form')) {
    form.addEventListener('submit', (event) => event.preventDefault());
}
// Two-state button groups (billing period): just move the pressed state.
for (const group of document.querySelectorAll('.billing')) {
    group.addEventListener('click', (event) => {
        const pressed = event.target.closest('button');
        if (!pressed) return;
        for (const button of group.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button === pressed));
    });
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
    const filter = document.getElementById('demoFilter');
    const showButton = document.getElementById('demoShow');
    let view = 'all';

    // Keep the banner in sync with the overlay: its own toggle and ✕ change the state too.
    window.__uiCoverage.onChange = (state) => {
        filter.hidden = !state.active;
        showButton.hidden = state.active;
        if (state.active) view = state.view;
        for (const button of filter.querySelectorAll('button')) {
            button.setAttribute('aria-pressed', String(button.dataset.view === view));
        }
    };
    filter.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-view]');
        if (button) window.__uiCoverage.setView(button.dataset.view);
    });
    const show = () => {
        const wanted = view; // show() reports its own state first
        window.__uiCoverage.show(payload);
        window.__uiCoverage.setView(wanted);
    };
    showButton.addEventListener('click', show);
    show();
}

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const script = Object.assign(document.createElement('script'), {src, onload: resolve, onerror: reject});
        document.head.append(script);
    });
}
