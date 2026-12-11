const statusEl = document.getElementById("status");
const btn = document.getElementById("btn-grant");

btn?.addEventListener("click", async () => {
  if (!statusEl) return;
  statusEl.textContent = "Requesting microphone access…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    statusEl.style.color = "#2dd4bf";
    statusEl.textContent = "Microphone enabled! You can close this tab and use Hold to Speak in the Side Panel.";
  } catch (err) {
    statusEl.style.color = "#f87171";
    statusEl.textContent = `Permission failed: ${err instanceof Error ? err.message : String(err)}`;
  }
});
