const OFFSCREEN_PATH = "offscreen.html";

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

async function ensureOffscreenDocument() {
  const existing = await chrome.offscreen.hasDocument();
  if (!existing) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["USER_MEDIA"],
      justification: "Capture active meeting tab audio for live DE<->EN interpretation."
    });
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "START_TAB_CAPTURE") {
    (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) {
          sendResponse({ ok: false, error: "No active meeting tab found." });
          return;
        }
        await ensureOffscreenDocument();
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        chrome.runtime.sendMessage({ type: "OFFSCREEN_START", streamId });
        sendResponse({ ok: true, tabTitle: tab.title || "Meeting Tab" });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (message?.type === "STOP_TAB_CAPTURE") {
    chrome.runtime.sendMessage({ type: "OFFSCREEN_STOP" }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "INJECT_CALL_AUDIO") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs[0];
      if (!activeTab?.id) {
        sendResponse({ ok: false, error: "No active call tab" });
        return;
      }
      chrome.tabs.sendMessage(activeTab.id, message).catch(() => {});
      sendResponse({ ok: true });
    });
    return true;
  }

  return false;
});
