// Firefox exposes the promise based `browser` namespace, Chromium uses `chrome`.
const ext = typeof browser !== "undefined" ? browser : chrome;

// State variables
let selection = null;
let overlay = null;
let startX = 0;
let startY = 0;
let isSelecting = false;
let selectionModeActive = false;

// All UI lives in a shadow root on a custom element, so page CSS
// (for example `div { background: #000 }`) cannot reach it.
const host = document.createElement("altq-root");
host.setAttribute(
  "style",
  [
    "all: initial !important",
    "display: block !important",
    "position: fixed !important",
    "top: 0 !important",
    "left: 0 !important",
    "width: 0 !important",
    "height: 0 !important",
    "margin: 0 !important",
    "padding: 0 !important",
    "border: 0 !important",
    "background: transparent !important",
    "pointer-events: none !important",
    "z-index: 2147483647 !important",
  ].join(";")
);
const uiRoot = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

const stylesheet = document.createElement("link");
stylesheet.rel = "stylesheet";
stylesheet.href = ext.runtime.getURL("styles.css");
uiRoot.appendChild(stylesheet);

// Root container for all UI elements
const rootContainer = document.createElement("div");
rootContainer.className = "altq-root";
uiRoot.appendChild(rootContainer);

function mountHost() {
  if (!host.isConnected) {
    (document.body || document.documentElement).appendChild(host);
  }
}
mountHost();

// Create toast element for notifications
const toast = document.createElement("div");
toast.className = "qr-toast";
rootContainer.appendChild(toast);

// Copy text from the content script. The service worker in Chromium has no
// clipboard, so this is done here and the background page is the last resort.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.debug("navigator.clipboard failed, trying execCommand:", err);
  }

  const active = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute(
    "style",
    "position:fixed!important;top:0!important;left:0!important;opacity:0!important;pointer-events:none!important;"
  );
  document.documentElement.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch (err) {
    console.debug("execCommand copy failed:", err);
  }
  textarea.remove();
  if (active && typeof active.focus === "function") active.focus();
  if (copied) return true;

  try {
    const response = await ext.runtime.sendMessage({
      action: "copyToClipboard",
      text,
    });
    return Boolean(response?.success);
  } catch (err) {
    console.error("Clipboard operation failed:", err);
    return false;
  }
}

function showToast(message, type, options = {}) {
  if (options.preview) {
    // Remove any existing preview toasts only
    rootContainer
      .querySelectorAll(".qr-toast.preview")
      .forEach((t) => t.remove());

    const previewToast = document.createElement("div");
    previewToast.className = `qr-toast preview ${type}`;

    // Create preview container with vertical flex layout
    const container = document.createElement("div");
    container.className = "qr-preview";

    // Add the preview canvas
    const { canvas, code } = options.preview;
    container.appendChild(canvas);

    // Add the QR code data. It stays selectable so it can be copied by hand.
    const textContent = document.createElement("div");
    textContent.className = "qr-text-content";
    textContent.textContent = code ? `${code}` : message;
    container.appendChild(textContent);

    let copyButton = null;
    const actions = document.createElement("div");
    actions.className = "qr-actions";
    if (code) {
      copyButton = document.createElement("button");
      copyButton.type = "button";
      copyButton.className = "qr-button";
      copyButton.textContent = "Copy";
      copyButton.addEventListener("click", async () => {
        const copied = await copyText(code);
        copyButton.textContent = copied ? "Copied" : "Copy failed";
      });
      actions.appendChild(copyButton);
    }
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "qr-button secondary";
    closeButton.textContent = "Close";
    actions.appendChild(closeButton);
    container.appendChild(actions);

    previewToast.appendChild(container);

    // Keep page handlers from reacting to clicks and selection in the toast.
    ["mousedown", "mouseup", "click", "pointerdown", "pointerup"].forEach(
      (name) => previewToast.addEventListener(name, (e) => e.stopPropagation())
    );

    rootContainer.appendChild(previewToast);
    // Force reflow
    previewToast.offsetHeight;
    previewToast.classList.add("show");

    // Hide after a while, but never while the pointer is over the toast.
    let hideTimer = null;
    const hide = () => {
      clearTimeout(hideTimer);
      previewToast.classList.remove("show");
      setTimeout(() => previewToast.remove(), 300);
    };
    const scheduleHide = () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, 8000);
    };
    previewToast.addEventListener("mouseenter", () => clearTimeout(hideTimer));
    previewToast.addEventListener("mouseleave", scheduleHide);
    closeButton.addEventListener("click", hide);
    scheduleHide();

    return { copyButton };
  }

  // Use global toast for simple messages
  toast.textContent = message;
  toast.className = `qr-toast ${type}`;
  // Force reflow
  toast.offsetHeight;
  toast.classList.add("show");
  setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
  return {};
}

function createSelection(x, y) {
  selection = document.createElement("div");
  selection.className = "qr-selection";
  rootContainer.appendChild(selection);
  updateSelection(x, y, x, y);
}

function updateSelection(startX, startY, endX, endY) {
  // Calculate selection dimensions directly in viewport space
  const left = Math.round(Math.min(startX, endX));
  const top = Math.round(Math.min(startY, endY));
  const right = Math.round(Math.max(startX, endX));
  const bottom = Math.round(Math.max(startY, endY));

  // Set selection element dimensions
  selection.style.left = left + "px";
  selection.style.top = top + "px";
  selection.style.width = right - left + "px";
  selection.style.height = bottom - top + "px";
}

function captureArea(dimensions) {
  if (!dimensions) {
    console.error("captureArea: dimensions not provided");
    return;
  }

  // Keep coordinates in viewport space for capture
  const captureRect = {
    x: Math.round(dimensions.rect.left),
    y: Math.round(dimensions.rect.top),
    width: Math.round(dimensions.rect.width),
    height: Math.round(dimensions.rect.height),
  };

  try {
    ext.runtime
      .sendMessage({
        action: "captureVisibleTab",
        area: captureRect,
      })
      .then((imageData) => {
        // Create an image from the screenshot data
        const img = new Image();
        img.onload = () => {
          // Create preview canvas
          const previewCanvas = document.createElement("canvas");
          const size = 180;
          previewCanvas.width = size;
          previewCanvas.height = size;
          previewCanvas.style.borderRadius = "8px";
          previewCanvas.style.verticalAlign = "middle";
          const previewCtx = previewCanvas.getContext("2d");

          // Calculate coordinates and prepare QR detection
          const imageScaleRatio = img.width / window.innerWidth;
          const scaledX = Math.round(captureRect.x * imageScaleRatio);
          const scaledY = Math.round(captureRect.y * imageScaleRatio);
          const scaledWidth = Math.round(captureRect.width * imageScaleRatio);
          const scaledHeight = Math.round(captureRect.height * imageScaleRatio);

          // Create QR detection canvas
          const qrCanvas = document.createElement("canvas");
          const qrCtx = qrCanvas.getContext("2d");
          qrCanvas.width = scaledWidth;
          qrCanvas.height = scaledHeight;

          // Extract region and prepare for QR detection
          qrCtx.drawImage(
            img,
            scaledX,
            scaledY,
            scaledWidth,
            scaledHeight,
            0,
            0,
            scaledWidth,
            scaledHeight
          );
          const qrImageData = qrCtx.getImageData(
            0,
            0,
            scaledWidth,
            scaledHeight
          );

          // Enhanced image processing for colored QR codes
          const data = qrImageData.data;
          for (let i = 0; i < data.length; i += 4) {
            // Extract RGB channels
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];

            // Calculate luminance using perceptual weights
            const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

            // Apply adaptive thresholding with multiple passes
            let threshold = 127;
            if (luminance < threshold - 50) {
              // Definitely dark
              data[i] = data[i + 1] = data[i + 2] = 0;
            } else if (luminance > threshold + 50) {
              // Definitely light
              data[i] = data[i + 1] = data[i + 2] = 255;
            } else {
              // Edge case - check local contrast
              const localAvg = (r + g + b) / 3;
              data[i] =
                data[i + 1] =
                data[i + 2] =
                  localAvg > threshold ? 255 : 0;
            }
          }

          // Multiple detection attempts with different parameters
          let code = null;
          const attempts = [
            () => jsQR(data, scaledWidth, scaledHeight),
            () =>
              jsQR(data, scaledWidth, scaledHeight, {
                inversionAttempts: "attemptBoth",
              }),
            // Try with increased contrast for faded codes
            () => {
              const contrastData = new Uint8ClampedArray(data);
              for (let i = 0; i < contrastData.length; i += 4) {
                const val = contrastData[i];
                contrastData[i] =
                  contrastData[i + 1] =
                  contrastData[i + 2] =
                    val < 127 ? 0 : 255;
              }
              return jsQR(contrastData, scaledWidth, scaledHeight);
            },
          ];

          for (const attempt of attempts) {
            code = attempt();
            if (code) break;
          }

          // Draw preview
          previewCtx.imageSmoothingEnabled = true;
          previewCtx.drawImage(qrCanvas, 0, 0, size, size);

          // Draw QR code polygon if found
          if (code) {
            const scaleX = size / scaledWidth;
            const scaleY = size / scaledHeight;

            previewCtx.strokeStyle = "#00ff00";
            previewCtx.lineWidth = 2;
            previewCtx.beginPath();
            previewCtx.moveTo(
              code.location.topLeftCorner.x * scaleX,
              code.location.topLeftCorner.y * scaleY
            );
            previewCtx.lineTo(
              code.location.topRightCorner.x * scaleX,
              code.location.topRightCorner.y * scaleY
            );
            previewCtx.lineTo(
              code.location.bottomRightCorner.x * scaleX,
              code.location.bottomRightCorner.y * scaleY
            );
            previewCtx.lineTo(
              code.location.bottomLeftCorner.x * scaleX,
              code.location.bottomLeftCorner.y * scaleY
            );
            previewCtx.closePath();
            previewCtx.stroke();
          }

          // Show preview toast
          const { copyButton } = showToast(
            "No QR code found",
            code ? "" : "error",
            {
              preview: {
                canvas: previewCanvas,
                code: code?.data,
              },
            }
          );

          if (code) {
            console.log("QR code found:", code.data);
            copyText(code.data).then((copied) => {
              if (copyButton) copyButton.textContent = copied ? "Copied" : "Copy";
            });
          }
        };
        img.src = imageData;
      })
      .catch((err) => {
        console.error("Screenshot capture error:", err);
        showToast("Error capturing area", "error");
      });
  } catch (error) {
    console.error("captureArea error:", error);
    showToast("Error processing QR code", "error");
  }
}

// Listen for keyboard shortcut command and toolbar clicks
ext.runtime.onMessage.addListener((request) => {
  if (request.command === "activate-qr-select") {
    // A second activation while one is running must not stack another
    // overlay on top: the first one could then never be removed.
    if (selectionModeActive || overlay) return;
    mountHost();
    selectionModeActive = true;
    createOverlay();
  }
});

function handleMouseDown(e) {
  if (!selectionModeActive) return;
  e.preventDefault();
  isSelecting = true;
  startX = e.clientX;
  startY = e.clientY;
  createSelection(startX, startY);
}

function handleMouseMove(e) {
  if (selectionModeActive && isSelecting && selection) {
    e.preventDefault();
    updateSelection(startX, startY, e.clientX, e.clientY);
  }
}

function handleMouseUp() {
  if (selectionModeActive && isSelecting && selection) {
    isSelecting = false;
    selectionModeActive = false;

    // Get dimensions for capture in viewport coordinates
    const rect = selection.getBoundingClientRect();
    const dimensions = {
      rect: {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };

    // Small delay to ensure stable rendering before capture
    setTimeout(() => {
      // Remove overlay and selection so they are not in the screenshot
      removeOverlay();
      removeSelection();

      captureArea(dimensions);
    }, 50);
  }
}

function createOverlay() {
  overlay = document.createElement("div");
  overlay.className = "qr-overlay";
  overlay.addEventListener("mousedown", handleMouseDown);
  overlay.addEventListener("mousemove", handleMouseMove);
  overlay.addEventListener("mouseup", handleMouseUp);
  rootContainer.appendChild(overlay);
}

function removeOverlay() {
  // Remove every overlay, in case one was ever left behind
  rootContainer.querySelectorAll(".qr-overlay").forEach((el) => el.remove());
  overlay = null;
}

function removeSelection() {
  if (selection) {
    selection.remove();
    selection = null;
  }
}

// Disable selection mode on escape key. Capture phase, so page handlers
// that stop the event cannot block it.
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape" && (selectionModeActive || overlay)) {
      selectionModeActive = false;
      isSelecting = false;
      removeOverlay();
      removeSelection();
      showToast("Exited Selection", "error");
    }
  },
  true
);
