// Paper extension: opens the app in the side panel and hands selected text to it.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'paper-check', title: 'Check selection with Paper', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'paper-tab', title: 'Open Paper in a full tab', contexts: ['action'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'paper-tab') {
    chrome.tabs.create({ url: chrome.runtime.getURL('web/index.html') });
    return;
  }
  if (info.menuItemId !== 'paper-check' || !info.selectionText) return;
  // sidePanel.open must run inside the click gesture, so it is called before any await.
  if (tab?.windowId !== undefined) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  chrome.storage.local.set({ paperPending: { text: info.selectionText, title: tab?.title || '', at: Date.now() } });
});
