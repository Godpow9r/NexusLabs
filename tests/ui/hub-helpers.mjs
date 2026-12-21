// Shared helpers for the Dev Hub UI tests. Not a test file itself.

import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const ROOT = new URL("../../", import.meta.url);
export const CSRF = "csrf-test-token";
export const NOW = "2026-12-16T10:00:00+00:00";

export const read = (path) => readFileSync(new URL(path, ROOT), "utf8");

export function waitFor(predicate, label, timeoutMs = 3000) {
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

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function baseDevice(overrides = {}) {
  return Object.assign(
    {
      id: "dev-owner",
      displayName: "Chifundo's workstation",
      ownerId: "user-owner",
      ownerName: "Chifundo",
      platform: "Windows",
      appVersion: "0.1.0-test",
      status: "approved",
      createdAt: NOW,
      approvedAt: NOW,
      revokedAt: null,
      enrolledAt: NOW,
      lastSeenAt: NOW,
      connection: { state: "online", label: "Online" },
      registration: { state: "registered", label: "Approved device" },
      credential: { issued: true, hint: "ab12" },
      permissions: {},
    },
    overrides
  );
}

export function baseProject(overrides = {}) {
  return Object.assign(
    {
      id: "proj-1",
      name: "Alpha",
      vision: "Build the Alpha workspace",
      description: "First collaborative project",
      status: "active",
      createdAt: NOW,
      updatedAt: NOW,
      members: [
        { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
      ],
      folders: [],
      counts: { handoffs: 2, feedback: 1, decisions: 1, conversations: 1 },
      progress: { basis: "handoffsCompleted", handoffsCompleted: 1, handoffsTotal: 2, percent: 50 },
    },
    overrides
  );
}

export function bootDashboard(handler, options = {}) {
  const dom = new JSDOM(read("developers/dashboard/index.html"), {
    url: "http://127.0.0.1:8787/developers/dashboard/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  const calls = [];
  const devices = options.devices || [baseDevice()];

  const defaults = (method, url) => {
    if (url === "/api/auth/me") {
      const role = options.role || "owner";
      const id = role === "owner" ? "user-owner" : "user-developer";
      const name = role === "owner" ? "Chifundo" : "Denzel";
      return {
        status: 200,
        body: {
          user: {
            id,
            email: name.toLowerCase() + "@nexuslabs.test",
            displayName: name,
            role,
            createdAt: NOW,
            lastLoginAt: NOW,
          },
          csrfToken: CSRF,
          sessionExpiresAt: NOW,
        },
      };
    }
    if (url === "/api/workspace/overview") {
      return {
        status: 200,
        body: {
          workspace: { name: "Nexus Labs — Developers", product: "Nexus Dev Hub" },
          viewer: { id: "user-owner", displayName: "Chifundo", role: "owner" },
          counts: { members: 2, sessions: 1, devices: 1, devicesApproved: 1, devicesPending: 0, devicesRevoked: 0 },
          members: [],
          capabilities: {},
          serverTime: NOW,
          onlineWindowSeconds: 90,
        },
      };
    }
    if (url === "/api/devices") {
      return {
        status: 200,
        body: { devices, serverTime: NOW, onlineWindowSeconds: 90, permissionModel: {} },
      };
    }
    return null;
  };

  window.fetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    const call = { url: String(url), method, headers: opts.headers || {}, body: opts.body };
    calls.push(call);
    const handled = handler ? handler(method, String(url), call, window) : null;
    const result = handled !== null && handled !== undefined ? handled : defaults(method, String(url));
    if (result instanceof Response) return result;
    const out = result || { status: 404, body: { detail: "Not stubbed: " + method + " " + url } };
    return jsonResponse(out.body, out.status || 200);
  };

  window.eval(read("developers/shared/dev-api.js"));
  window.eval(read("developers/dashboard/workspace.js"));

  return {
    dom,
    window,
    document: window.document,
    calls,
    async ready() {
      await waitFor(
        () => window.document.getElementById("ndApiStatus").textContent.includes("connected"),
        "the workspace to connect"
      );
      return this;
    },
    async open(hash, predicate, label) {
      window.location.hash = hash;
      if (predicate) await waitFor(predicate, label || "route " + hash);
      return this;
    },
    submit(form) {
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    },
  };
}
