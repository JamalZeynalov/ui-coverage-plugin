/**
 * Keeps the toolbar icon in sync with the on-page overlay:
 * the icon badge shows how many elements are marked in the tab.
 */
const GREEN = '#16a34a';

chrome.runtime.onMessage.addListener((message, sender) => {
    const tabId = sender.tab?.id;
    if (message?.type !== 'coverage:state' || tabId == null) return;

    const text = message.elements > 0 ? String(message.elements) : '';
    chrome.action.setBadgeText({tabId, text});
    if (text) {
        chrome.action.setBadgeBackgroundColor({tabId, color: GREEN});
        chrome.action.setBadgeTextColor({tabId, color: '#ffffff'});
    }
});

// A page load removes the overlay, so the counter has to go too.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading') chrome.action.setBadgeText({tabId, text: ''}).catch(() => {});
});

// First install: show what the extension does on the built-in demo page.
chrome.runtime.onInstalled.addListener(({reason}) => {
    if (reason === chrome.runtime.OnInstalledReason.INSTALL) {
        chrome.tabs.create({url: chrome.runtime.getURL('src/demo/index.html')});
    }
});
