/* Nexus Link window. Runs inside Tauri; outside it, controls stay disabled. */
(function () {
  "use strict";

  var tauri = window.__TAURI__;
  var invoke = tauri && tauri.core ? tauri.core.invoke : null;
  var listen = tauri && tauri.event ? tauri.event.listen : null;

  var els = {
    statusPill: document.getElementById("statusPill"),
    statusText: document.getElementById("statusText"),
    notice: document.getElementById("envNotice"),
    device: document.getElementById("factDevice"),
    registered: document.getElementById("factRegistered"),
    approved: document.getElementById("factApproved"),
    heartbeat: document.getElementById("factHeartbeat"),
    message: document.getElementById("statusMessage"),
    apiBase: document.getElementById("apiBase"),
    deviceName: document.getElementById("deviceName"),
    settingsForm: document.getElementById("settingsForm"),
    enrollForm: document.getElementById("enrollForm"),
    enrollToken: document.getElementById("enrollToken"),
    enrollError: document.getElementById("enrollError"),
    requests: document.getElementById("requests"),
    autostart: document.getElementById("autostart"),
    disconnect: document.getElementById("disconnect"),
    openDashboard: document.getElementById("openDashboard"),
    milestone: document.getElementById("milestoneNote")
  };

  var LABELS = {
    online: "Connected",
    awaiting_approval: "Awaiting approval",
    not_registered: "Not enrolled",
    api_unreachable: "API unreachable",
    offline: "Offline",
    error: "Error"
  };

  function formatTime(value) {
    if (!value) return "Never";
    var date = new Date(value);
    if (isNaN(date.getTime())) return "Unknown";
    return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }

  function setBusy(busy) {
    document.querySelectorAll("button, input").forEach(function (node) {
      if (node.id === "disconnect") return;
      node.disabled = busy;
    });
  }

  function render(state) {
    var status = state.status || {};
    var config = state.config || {};
    var connection = status.connection || "offline";

    els.statusPill.setAttribute("data-state", connection);
    els.statusText.textContent = LABELS[connection] || connection;
    els.device.textContent = status.device_name || config.display_name || "—";
    els.registered.textContent = status.registered ? "Credential stored" : "No credential";
    els.approved.textContent = status.approved ? "Yes" : status.registered ? "Not yet" : "—";
    els.heartbeat.textContent = formatTime(status.last_heartbeat);
    els.message.textContent = status.message || "No status yet.";
    els.milestone.textContent = status.milestone_note || "";
    if (status.preview_active) {
      els.message.textContent = "Preview active on port " + (status.preview_port || "?") + ". Session: " + (status.preview_session_id || "");
    }
    els.apiBase.value = config.api_base || "";
    els.deviceName.value = config.display_name || "";
    els.autostart.checked = !!config.background_startup;

    var requests = status.pending_requests || [];
    if (!requests.length) {
      els.requests.innerHTML = '<li class="empty">No pending requests.</li>';
    } else {
      els.requests.innerHTML = requests.map(function (request) {
        return (
          '<li data-request="' + request.id.replace(/"/g, "") + '">' +
            "<strong>View-only request</strong>" +
            "<span>" + (request.note || "No note.") + "</span>" +
            "<time>Expires " + formatTime(request.expires_at) + " · screen streaming is not implemented</time>" +
            '<span class="req-actions">' +
              '<button class="btn" type="button" data-decision="approve">Approve locally</button>' +
              '<button class="btn btn-danger" type="button" data-decision="deny">Deny</button>' +
            "</span>" +
          "</li>"
        );
      }).join("");
    }
  }

  async function refresh() {
    if (!invoke) return;
    try {
      render(await invoke("get_state"));
    } catch (error) {
      els.message.textContent = "Could not read local state: " + error;
    }
  }

  function disableOutsideTauri() {
    els.notice.hidden = false;
    document.querySelectorAll("button, input").forEach(function (node) { node.disabled = true; });
  }

  if (!invoke) {
    disableOutsideTauri();
    els.statusText.textContent = "Not running";
    els.message.textContent = "Open this window from the Nexus Link desktop app.";
    return;
  }

  els.settingsForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    setBusy(true);
    try {
      await invoke("save_settings", {
        apiBase: els.apiBase.value,
        displayName: els.deviceName.value
      });
      await refresh();
    } catch (error) {
      els.message.textContent = String(error);
    } finally {
      setBusy(false);
    }
  });

  els.enrollForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    els.enrollError.hidden = true;
    var token = els.enrollToken.value.trim();
    if (!token) {
      els.enrollError.textContent = "Paste the enrolment token first.";
      els.enrollError.hidden = false;
      return;
    }
    setBusy(true);
    try {
      await invoke("register_device", { enrollmentToken: token });
      els.enrollToken.value = "";
      await refresh();
    } catch (error) {
      els.enrollError.textContent = String(error);
      els.enrollError.hidden = false;
    } finally {
      setBusy(false);
    }
  });

  els.autostart.addEventListener("change", async function () {
    try {
      await invoke("set_background_startup", { enabled: els.autostart.checked });
      await refresh();
    } catch (error) {
      els.message.textContent = "Could not change startup: " + error;
      els.autostart.checked = !els.autostart.checked;
    }
  });

  els.disconnect.addEventListener("click", async function () {
    try {
      await invoke("disconnect_device");
      await refresh();
    } catch (error) {
      els.message.textContent = "Could not disconnect: " + error;
    }
  });

  els.openDashboard.addEventListener("click", function () {
    invoke("open_dashboard").catch(function (error) {
      els.message.textContent = "Could not open Dev Hub: " + error;
    });
  });

  els.requests.addEventListener("click", async function (event) {
    var button = event.target.closest("[data-decision]");
    if (!button) return;
    var row = button.closest("[data-request]");
    if (!row) return;
    var approve = button.getAttribute("data-decision") === "approve";
    try {
      await invoke("respond_to_request", { requestId: row.getAttribute("data-request"), approve: approve });
      await refresh();
    } catch (error) {
      els.message.textContent = "Could not record the decision: " + error;
    }
  });

  listen("nexus://status", function (event) {
    refresh();
    if (event && event.payload) render({ config: {}, status: event.payload });
  });

  refresh();
})();
