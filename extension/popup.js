function send(mode) {
    chrome.runtime.sendMessage({ type: "PS_POPUP_CAPTURE", mode });
  }
  document.getElementById("full").addEventListener("click", () => send("full"));
  document.getElementById("viewport").addEventListener("click", () => send("viewport"));
  document.getElementById("copyFull").addEventListener("click", () => send("copy-full"));
  document.getElementById("copyViewport").addEventListener("click", () => send("copy-viewport"));
  document.getElementById("opts").addEventListener("click", (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
  