import {testCaseUrl} from '../lib/coverage.js';
import {getSettings, saveSettings, toLinkTemplate} from '../lib/storage.js';

const form = document.getElementById('settingsForm');
const input = document.getElementById('testLinkTemplate');
const preview = document.getElementById('preview');
const saved = document.getElementById('saved');

document.getElementById('version').textContent = chrome.runtime.getManifest().version;

function renderPreview() {
    const template = toLinkTemplate(input.value);
    const example = testCaseUrl(template, '12345');
    if (!input.value.trim()) preview.textContent = 'No link: test IDs are shown as plain text.';
    else preview.textContent = example ? `Example: ${example}` : 'The link must start with http:// or https://';
}

input.value = (await getSettings()).testLinkTemplate;
renderPreview();

input.addEventListener('input', () => {
    saved.hidden = true;
    renderPreview();
});

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const template = toLinkTemplate(input.value);
    if (template && !testCaseUrl(template, '1')) {
        input.focus();
        return;
    }
    await saveSettings({testLinkTemplate: template});
    input.value = template;
    renderPreview();
    saved.hidden = false;
});
