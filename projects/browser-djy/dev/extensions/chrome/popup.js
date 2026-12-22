const el = id => document.getElementById(id);
el("version").textContent = "v" + chrome.runtime.getManifest().version;
let tabId;
let busy = false;
async function run(action) {
  if (busy) return;
  busy = true;
  try {
    tabId ??= (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id;
    const s = await chrome.runtime.sendMessage({ action, tabId });
    if (s.error) throw Error(s.error);
    el("count").textContent = "Ready " + s.readyCount + " / " + s.total + " controlled pages";
    el("unlock").hidden = !s.leaseUntil;
    el("on").hidden = !s.allowed || s.attached || !s.online;
    el("off").hidden = !s.attached;
    el("retry").hidden = !s.enabled || s.online;
    el("toggle").textContent = s.enabled ? "Pause automatic connection" : "Resume automatic connection";
    el("toggle").onclick = () => run(s.enabled ? "pause" : "resume");
    el("status").dataset.state = s.online ? "on" : "idle";
    el("status").textContent = !s.enabled ? "Automatic connection is paused." :
      !s.online ? "Waiting for the local runtime. Run install.cmd on first use." :
      s.leaseUntil ? "Conversation lease expires at " + new Date(s.leaseUntil).toLocaleTimeString() :
      s.connected ? "The current tab is connected." : s.attached ? "Reconnecting..." :
      "Connected to the local runtime. Supported charts and local previews are discovered automatically.";
  } catch (e) {
    el("status").dataset.state = "error";
    el("status").textContent = e.message === "too_many_tabs" ? "The 10 controlled tab limit has been reached." : "Connection failed. Check installation and tab status.";
    await new Promise(resolve => setTimeout(resolve, 2200));
  } finally { busy = false; }
}
el("on").onclick = () => run("connect");
el("unlock").onclick = () => run("unlock");
el("off").onclick = () => run("disconnect");
el("retry").onclick = () => run("retry");
run("status");
setInterval(() => run("status"), 1500);
