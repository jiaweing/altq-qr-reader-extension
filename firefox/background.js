// Handle keyboard command
browser.commands.onCommand.addListener((command) => {
  if (command === "activate-qr-select") {
    browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
      browser.tabs.sendMessage(tabs[0].id, { command: "activate-qr-select" });
    });
  }
});

// Handle toolbar icon click (map to same action as Alt+Q)
if (browser.browserAction && browser.browserAction.onClicked) {
  browser.browserAction.onClicked.addListener((tab) => {
    try {
      browser.tabs.sendMessage(tab.id, { command: "activate-qr-select" });
    } catch (err) {
      console.error('Error sending activate-qr-select from browserAction click:', err);
    }
  });
}

// Handle clipboard operations and screenshots
browser.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "copyToClipboard") {
    navigator.clipboard
      .writeText(request.text)
      .then(() => {
        sendResponse({ success: true });
      })
      .catch((error) => {
        sendResponse({ success: false, error: error.message });
      });
    return true; // Required for async response
  }

  if (request.action === "captureVisibleTab") {
    browser.tabs
      .captureVisibleTab(null, { format: "png" })
      .then((dataUrl) => {
        // Send full screenshot, we'll crop in content script
        console.log("Full screenshot captured");
        sendResponse(dataUrl);
      })
      .catch((error) => {
        console.error("Screenshot error:", error);
        sendResponse(null);
      });
    return true; // Required for async response
  }
});
