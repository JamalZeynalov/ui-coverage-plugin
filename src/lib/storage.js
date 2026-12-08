/**
 * Persistence: the uploaded report lives in chrome.storage.local (with "unlimitedStorage"),
 * user settings in chrome.storage.sync so they follow the user between browsers.
 */
import {summarizeReport} from './coverage.js';

const LEGACY_DB = 'UiCoverageDB';

export const DEFAULT_SETTINGS = Object.freeze({
    testLinkTemplate: '',
});

export async function loadReport() {
    const {report = null, reportMeta = null} = await chrome.storage.local.get(['report', 'reportMeta']);
    return {report, meta: reportMeta};
}

export async function saveReport(report, fileName) {
    const summary = summarizeReport(report);
    const meta = {
        fileName,
        loadedAt: Date.now(),
        pages: summary.pages.length,
        tests: summary.tests,
        locators: summary.locators,
    };
    await chrome.storage.local.set({report, reportMeta: meta});
    return meta;
}

export async function clearReport() {
    await chrome.storage.local.remove(['report', 'reportMeta']);
}

/**
 * Accepts either a full template with "{id}" or just the Allure TestOps base URL
 * (the format of v1), which is expanded to "<base>/testcase/{id}".
 */
export function toLinkTemplate(input) {
    const value = (input || '').trim();
    if (!value || value.includes('{id}')) return value;
    return `${value.replace(/\/+$/, '')}/testcase/{id}`;
}

export async function getSettings() {
    const {settings} = await chrome.storage.sync.get('settings');
    if (settings) return {...DEFAULT_SETTINGS, ...settings};

    // v1 kept the Allure base URL in the extension's localStorage.
    const legacyBaseUrl = globalThis.localStorage?.getItem('baseUrl');
    if (legacyBaseUrl) {
        const migrated = {...DEFAULT_SETTINGS, testLinkTemplate: toLinkTemplate(legacyBaseUrl)};
        await saveSettings(migrated);
        localStorage.removeItem('baseUrl');
        return migrated;
    }
    return {...DEFAULT_SETTINGS};
}

export async function saveSettings(settings) {
    await chrome.storage.sync.set({settings: {...DEFAULT_SETTINGS, ...settings}});
}

/**
 * One-time move of a report uploaded with v1 (IndexedDB "UiCoverageDB") into chrome.storage.
 * Deletes the old database afterwards. Returns the migrated report or null.
 */
export async function migrateLegacyReport() {
    if (!globalThis.indexedDB?.databases) return null;
    const databases = await indexedDB.databases();
    if (!databases.some((db) => db.name === LEGACY_DB)) return null;

    const readLatest = (db, storeName) => new Promise((resolve) => {
        if (!db.objectStoreNames.contains(storeName)) return resolve(null);
        const request = db.transaction(storeName).objectStore(storeName).openCursor(null, 'prev');
        request.onsuccess = () => resolve(request.result?.value ?? null);
        request.onerror = () => resolve(null);
    });

    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(LEGACY_DB);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    let migrated = null;
    try {
        const content = await readLatest(db, 'jsonFileContent');
        const name = await readLatest(db, 'jsonFileName');
        if (content) {
            delete content.id; // auto-increment key added by IndexedDB
            await saveReport(content, name?.name || 'report.json');
            migrated = content;
        }
    } finally {
        db.close();
        indexedDB.deleteDatabase(LEGACY_DB);
    }
    return migrated;
}
