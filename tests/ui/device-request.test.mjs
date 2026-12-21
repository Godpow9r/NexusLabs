// Ends an approved view-only request through the device screen.
//
// The dashboard is plain JavaScript, so this test loads the real page in jsdom,
// lets the real workspace.js boot against a stubbed API, clicks the "End request"
// control, and checks the request the screen sends and the state it renders.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const ROOT = new URL("../../", import.meta.url);

const DEVICE_ID = "dev-denzel";
const REQUEST_ID = "req-approved-1";
const CSRF = "csrf-from-session";

const read = (path) => readFileSync(new URL(path, ROOT), "utf8");

function waitFor(predicate, label, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let value;
      try {
        value = predicate();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("Timed out waiting for: " + label));
        return;
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("the device screen ends an approved view-only request", async (t) => {
  const now = new Date().toISOString();
  let requestStatus = "approved";
  const calls = [];

  const device = {
    id: DEVICE_ID,
    displayName: "Denzel's workstation",
    ownerId: "user-denzel",
    ownerName: "Denzel",
    platform: "Windows",
    appVersion: "0.1.0-test",
    status: "approved",
    createdAt: now,
    approvedAt: now,
    revokedAt: null,
    enrolledAt: now,
    lastSeenAt: now,
    connection: { state: "online", label: "Online" },
    registration: { state: "registered", label: "Approved device" },
    credential: { issued: true, hint: "ab12" },
    permissions: {
      screenView: "requires_local_approval",
      remoteMouse: "not_granted",
      remoteKeyboard: "not_granted",
      fileAccess: "not_granted",
      commandExecution: "not_granted",
      previewSharing: "planned",
      credentialRevocable: true,
    },
  };

  const viewRequest = () => ({
    id: REQUEST_ID,
    status: requestStatus,
    note: "Review the services section.",
    createdAt: now,
    expiresAt: now,
    respondedAt: now,
    endedAt: requestStatus === "cancelled" ? now : null,
    requestedBy: "Chifundo",
  });

  const dom = new JSDOM(read("developers/dashboard/index.html"), {
    url: "http://127.0.0.1:8787/developers/dashboard/",
    runScripts: "outside-only",
  });
  const { window } = dom;

  window.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    calls.push({ url, method, headers: options.headers || {} });

    if (url === "/api/auth/me") {
      return jsonResponse({
        user: {
          id: "user-chifundo",
          email: "chifundo@nexuslabs.test",
          displayName: "Chifundo",
          role: "owner",
          createdAt: now,
          lastLoginAt: now,
        },
        csrfToken: CSRF,
        sessionExpiresAt: now,
      });
    }
    if (url === "/api/workspace/overview") {
      return jsonResponse({
        workspace: { name: "Nexus Labs — Developers", product: "Nexus Dev Hub" },
        viewer: { id: "user-chifundo", displayName: "Chifundo", role: "owner" },
        counts: { members: 2, sessions: 1, devices: 1, devicesApproved: 1, devicesPending: 0, devicesRevoked: 0 },
        members: [],
        capabilities: {},
        serverTime: now,
        onlineWindowSeconds: 90,
      });
    }
    if (url === "/api/devices") {
      return jsonResponse({
        devices: [device],
        serverTime: now,
        onlineWindowSeconds: 90,
        permissionModel: {},
      });
    }
    if (url === "/api/devices/" + DEVICE_ID) {
      return jsonResponse({
        device,
        viewRequests: [viewRequest()],
        pendingViewRequests: 0,
        serverTime: now,
        onlineWindowSeconds: 90,
        transport: { screenStreaming: "not_implemented", note: "No stream." },
      });
    }
    if (
      method === "POST" &&
      url === "/api/devices/" + DEVICE_ID + "/view-requests/" + REQUEST_ID + "/cancel"
    ) {
      requestStatus = "cancelled";
      return jsonResponse({ ok: true, status: "cancelled" });
    }
    return jsonResponse({ detail: "Not stubbed: " + method + " " + url }, 404);
  };

  t.after(() => window.close());

  window.eval(read("developers/shared/dev-api.js"));
  window.eval(read("developers/dashboard/workspace.js"));

  // Wait for the real boot sequence to finish.
  await waitFor(
    () => window.document.getElementById("ndApiStatus").textContent.includes("connected"),
    "the workspace to connect"
  );

  // Open the device screen the same way the app does.
  window.location.hash = "#/devices/" + DEVICE_ID;
  await waitFor(
    () => window.document.getElementById("dvName").textContent === "Denzel's workstation",
    "the device screen to render"
  );

  const endButton = await waitFor(
    () => window.document.querySelector("[data-end-request]"),
    "the End request control for an approved request"
  );
  assert.equal(endButton.getAttribute("data-end-request"), REQUEST_ID);
  assert.match(window.document.getElementById("dvRequests").textContent, /Approved locally/);

  endButton.click();

  await waitFor(
    () => requestStatus === "cancelled" && /Cancelled/.test(window.document.getElementById("dvRequests").textContent),
    "the screen to show the ended request"
  );

  const cancelCall = calls.find(
    (call) => call.method === "POST" && call.url.endsWith("/view-requests/" + REQUEST_ID + "/cancel")
  );
  assert.ok(cancelCall, "the screen must POST to the cancel endpoint");
  assert.equal(
    cancelCall.url,
    "/api/devices/" + DEVICE_ID + "/view-requests/" + REQUEST_ID + "/cancel"
  );
  assert.equal(cancelCall.headers["X-CSRF-Token"], CSRF, "the cancel call must carry the CSRF token");

  const endButtons = window.document.querySelectorAll("[data-end-request]");
  assert.equal(endButtons.length, 0, "an ended request offers no End request control");
});
