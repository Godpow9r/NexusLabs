// Redesign regression tests: overview dashboard, guided computer setup,
// one-click preview sharing, advanced disclosures and simplified wording.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootDashboard, waitFor, baseDevice, baseProject, read, CSRF, NOW } from "./hub-helpers.mjs";

const MEMBERS = {
  members: [
    { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
    { id: "user-dev", displayName: "Denzel", email: "denzel@nexuslabs.test", role: "developer" },
  ],
};

test("redesign keeps responsive rules, guided setup and advanced disclosures", () => {
  const html = read("developers/dashboard/index.html");
  const css = read("developers/dashboard/workspace.css");
  const js = read("developers/dashboard/workspace.js");

  // Responsive contracts preserved: two-column desktop gallery, one-column mobile.
  assert.match(css, /\.nd-project-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?\.nd-project-grid\s*\{\s*grid-template-columns:\s*1fr;/);
  assert.match(css, /@media \(max-width: 980px\)[\s\S]*?\.nd-side\s*\{/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);

  // General workspace link color must not out-rank component colors such as anchor buttons.
  assert.match(css, /:where\(\.nd-body\) a \{ color: inherit; \}/);
  assert.doesNotMatch(css, /(^|\n)\.nd-body a \{/);

  // Guided Connect this computer uses the real one-time-code flow.
  assert.match(html, /id="ndEnrollDialog"/);
  assert.match(html, /Create a one-time code/);
  assert.match(html, /one-time code/);
  assert.match(html, /Connect this computer/);

  // Technical setup is kept behind clearly labelled Advanced settings.
  assert.match(html, /<details class="nd-adv"/);
  assert.match(js, /id="pvAdvanced"/);
  assert.match(js, /Advanced settings <span class="nd-adv-note">Optional<\/span>/);
  assert.match(js, /data-action="preview-start"/);
  assert.match(js, /data-action="copy-preview-link"/);
  assert.match(js, /function openEnrollDialog\(/);
  assert.doesNotMatch(html, /Registered servers/);
});

test("overview answers what we are working on, what needs attention and what is next", async (t) => {
  const project = baseProject({
    members: [
      { id: "user-owner", displayName: "Chifundo", role: "owner" },
      { id: "user-dev", displayName: "Denzel", role: "developer" },
    ],
  });
  const app = bootDashboard(
    (method, url) => {
      if (url === "/api/devices") return { status: 200, body: { devices: [], serverTime: NOW, onlineWindowSeconds: 90 } };
      if (url === "/api/projects" && method === "GET") return { status: 200, body: { projects: [project] } };
      if (url === "/api/conversations" && method === "GET") {
        return {
          status: 200,
          body: {
            conversations: [
              {
                id: "conv-1",
                title: "Launch notes",
                visibility: "shared",
                projectId: "proj-1",
                messageCount: 2,
                members: [{ id: "user-owner", displayName: "Chifundo" }, { id: "user-dev", displayName: "Denzel" }],
                createdAt: NOW,
              },
            ],
          },
        };
      }
      if (url === "/api/previews" && method === "GET") {
        return {
          status: 200,
          body: {
            previews: [
              {
                id: "pv-1",
                status: "active",
                projectName: "Alpha",
                deviceName: "Studio laptop",
                publisherConnected: true,
                canRevoke: true,
                expiresAt: NOW,
              },
            ],
          },
        };
      }
      if (url === "/api/previews/servers") return { status: 200, body: { servers: [] } };
      return null;
    },
    { devices: [] }
  );
  t.after(() => app.window.close());
  await app.ready();
  await waitFor(
    () => /Good (morning|afternoon|evening), Chifundo\./.test(app.document.getElementById("ovRoot").textContent),
    "overview renders"
  );
  const root = app.document.getElementById("ovRoot");
  const text = root.textContent;
  assert.match(text, /What we're working on\./);
  assert.match(text, /Continue working/);
  assert.match(text, /Alpha/);
  assert.match(text, /1 of 2 handoffs completed/);
  assert.match(text, /Needs attention/);
  assert.match(text, /Connect this computer/);
  assert.match(text, /Between us/);
  assert.match(text, /Recent chats/);
  assert.match(text, /Launch notes/);
  assert.match(text, /Live previews/);
  assert.match(text, /Studio laptop/);
  assert.match(text, /Live now/);
  assert.match(text, /What's happening/);

  // Old non-actionable stat tiles are gone from the overview.
  assert.equal(root.querySelector(".nd-stat"), null);

  // The attention action opens the guided enrollment dialog.
  const connect = root.querySelector('[data-action="open-enroll-dialog"]');
  assert.ok(connect, "connect action is present");
  connect.click();
  await waitFor(() => app.document.getElementById("ndEnrollDialog").hasAttribute("open"), "enroll dialog opens");
  assert.match(app.document.getElementById("ndEnrollDialog").textContent, /Create a one-time code, then enter it in Nexus Link/);
  assert.equal(app.document.activeElement.id, "ndEnrollName");
});

test("Computers header Connect this computer button opens the guided dialog", async (t) => {
  const app = bootDashboard();
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/devices", () => !app.document.getElementById("nd-view-devices").hidden, "devices");
  app.document.getElementById("ndEnrollOpen").click();
  await waitFor(() => app.document.getElementById("ndEnrollDialog").hasAttribute("open"), "enroll dialog opens");
  assert.match(app.document.getElementById("ndEnrollDialog").textContent, /Connect this computer/);
  app.document.querySelector('#ndEnrollDialog [data-close="ndEnrollDialog"]').click();
  await waitFor(() => !app.document.getElementById("ndEnrollDialog").hasAttribute("open"), "enroll dialog closes");
});

test("Share preview shares the only ready preview and Copy link copies the absolute link", async (t) => {
  const device = baseDevice();
  let previews = [];
  let postCall = null;
  let copied = null;
  const servers = [
    {
      id: "srv-1",
      projectName: "Alpha",
      port: 3105,
      startPath: "/",
      deviceId: device.id,
      deviceName: device.displayName,
      createdAt: NOW,
    },
  ];
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/devices") return { status: 200, body: { devices: [device], onlineWindowSeconds: 90 } };
    if (url === "/api/previews/servers" && method === "GET") return { status: 200, body: { servers } };
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews } };
    if (url === "/api/projects" && method === "GET") return { status: 200, body: { projects: [baseProject()] } };
    if (url === "/api/previews" && method === "POST") {
      postCall = call;
      previews = [
        {
          id: "pv-new",
          status: "active",
          projectId: "proj-1",
          projectName: "Alpha",
          port: 3105,
          deviceName: device.displayName,
          registeredServerId: "srv-1",
          publisherConnected: true,
          canRevoke: true,
          createdAt: NOW,
          expiresAt: NOW,
        },
      ];
      return {
        status: 201,
        body: {
          previewId: "pv-new",
          accessToken: "tok-new",
          previewUrl: "/api/previews/view/pv-new/?token=tok-new",
          expiresAt: NOW,
          port: 3105,
          projectName: "Alpha",
          status: "active",
        },
      };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  const invokes = [];
  app.window.__TAURI__ = {
    core: {
      invoke: async (name, args) => {
        invokes.push({ name, args });
      },
    },
  };
  Object.defineProperty(app.window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (value) => {
        copied = value;
      },
    },
  });

  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("Alpha"), "previews");
  assert.equal(app.document.getElementById("pvAdvanced").open, false, "advanced setup starts collapsed");
  app.document.querySelector('[data-action="preview-start"]').click();
  await waitFor(() => postCall, "preview POST from central Share preview");
  assert.equal(postCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(postCall.body), { registeredServerId: "srv-1", publisherDeviceId: device.id });
  await waitFor(() => invokes.length === 1, "native preview tunnel start");
  assert.equal(invokes[0].name, "start_preview_tunnel");
  await waitFor(() => app.document.querySelector("#pvRoot a[href*='/api/previews/view/pv-new/']"), "Open preview appears after tunnel");
  assert.match(app.document.getElementById("pvRoot").textContent, /Live preview active\./);
  assert.match(app.document.getElementById("pvRoot").textContent, /Open preview/);

  app.document.querySelector('[data-action="copy-preview-link"]').click();
  await waitFor(() => copied, "clipboard write");
  assert.equal(copied, "http://127.0.0.1:8787/api/previews/view/pv-new/?token=tok-new");
  await waitFor(() => app.document.getElementById("ndToasts").textContent.includes("Copied to clipboard."), "copy toast");
  const storage = JSON.stringify({
    local: { ...app.window.localStorage },
    session: { ...app.window.sessionStorage },
    hash: app.window.location.hash,
  });
  assert.equal(storage.includes("tok-new"), false, "preview token stays out of storage and the URL hash");
});

test("central Share preview with several previews asks which one to share", async (t) => {
  const device = baseDevice();
  let posted = false;
  const servers = [
    { id: "srv-1", projectName: "Alpha", port: 3101, deviceId: device.id, deviceName: device.displayName, createdAt: NOW },
    { id: "srv-2", projectName: "Beta", port: 3102, deviceId: device.id, deviceName: device.displayName, createdAt: NOW },
  ];
  const app = bootDashboard((method, url) => {
    if (url === "/api/devices") return { status: 200, body: { devices: [device] } };
    if (url === "/api/previews/servers") return { status: 200, body: { servers } };
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews: [] } };
    if (url === "/api/previews" && method === "POST") {
      posted = true;
      return { status: 201, body: {} };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("Beta"), "previews");

  app.document.querySelector('[data-action="preview-start"]').click();
  await waitFor(() => app.document.getElementById("ndToasts").textContent.includes("Choose the preview you want to share."), "choose preview toast");
  assert.equal(posted, false, "no preview is shared before a choice");
  assert.ok(app.document.getElementById("pvAvailable").classList.contains("nd-highlight"));
  assert.equal(app.document.activeElement.getAttribute("data-server-id"), "srv-1");
});

test("Share preview opens guided setup when no computer is ready and Advanced settings when no preview is saved", async (t) => {
  // No approved computer: guided enrollment dialog opens.
  const noDevice = bootDashboard(
    (method, url) => {
      if (url === "/api/devices") return { status: 200, body: { devices: [] } };
      if (url === "/api/previews/servers") return { status: 200, body: { servers: [] } };
      if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews: [] } };
      return null;
    },
    { devices: [] }
  );
  t.after(() => noDevice.window.close());
  await noDevice.ready();
  await noDevice.open("#/previews", () => noDevice.document.getElementById("pvRoot").textContent.includes("Connect a computer first"), "previews");
  noDevice.document.querySelector('[data-action="preview-start"]').click();
  await waitFor(() => noDevice.document.getElementById("ndEnrollDialog").hasAttribute("open"), "enroll dialog opens");
  assert.match(noDevice.document.getElementById("ndToasts").textContent, /Connect a computer first/);

  // Approved computer but no saved preview: open Advanced settings and focus the name field.
  const ready = bootDashboard((method, url) => {
    if (url === "/api/devices") return { status: 200, body: { devices: [baseDevice()] } };
    if (url === "/api/previews/servers") return { status: 200, body: { servers: [] } };
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews: [] } };
    return null;
  });
  t.after(() => ready.window.close());
  await ready.ready();
  await ready.open("#/previews", () => ready.document.getElementById("pvRoot").textContent.includes("No preview is set up yet"), "previews");
  assert.equal(ready.document.getElementById("pvAdvanced").open, false);
  ready.document.querySelector('[data-action="preview-start"]').click();
  await waitFor(() => ready.document.getElementById("pvAdvanced").open, "advanced settings expand");
  assert.equal(ready.document.activeElement.id, "pvServerName");
  assert.match(ready.document.getElementById("ndToasts").textContent, /Set up a preview once/);
});

test("handoffs use plain Open, Received and Completed wording", async (t) => {
  let status = "open";
  const handoff = () => ({
    id: "h1",
    projectId: "proj-1",
    authorId: "user-owner",
    authorName: "Chifundo",
    title: "Pass work",
    completedWork: "done part",
    outstandingWork: "rest",
    blockers: "none",
    nextSteps: "finish",
    status,
    createdAt: NOW,
    receivedAt: status === "open" ? null : NOW,
    completedAt: status === "completed" ? NOW : null,
  });
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1" && method === "GET") return { status: 200, body: baseProject() };
    if (url === "/api/projects/proj-1/handoffs" && method === "GET") return { status: 200, body: { handoffs: [handoff()] } };
    if (url === "/api/projects/proj-1/handoffs/h1/advance") {
      const action = JSON.parse(call.body).action;
      status = action === "receive" ? "received" : "completed";
      return { status: 200, body: handoff() };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-tab="handoffs"]'), "project");
  app.document.querySelector('[data-tab="handoffs"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("Pass work"), "handoff list");
  const tab = app.document.getElementById("pdTab");
  assert.match(tab.textContent, /Open · waiting to be received/);
  assert.match(tab.textContent, /Still to do/);
  assert.match(tab.textContent, /Create a handoff/);
  assert.match(tab.textContent, /Receive handoff/);

  tab.querySelector('[data-step="receive"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("Received · acknowledged"), "received wording");
  assert.match(app.document.getElementById("pdTab").textContent, /Complete handoff/);
  app.document.querySelector('[data-step="complete"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("Completed · finished"), "completed wording");
});

test("owner without their own computer still sees guided setup when a teammate's computer is approved", async (t) => {
  const teammate = baseDevice({
    id: "dev-dev",
    displayName: "Denzel's laptop",
    ownerId: "user-dev",
    ownerName: "Denzel",
  });
  const app = bootDashboard(
    (method, url) => {
      if (url === "/api/previews/servers") return { status: 200, body: { servers: [] } };
      if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews: [] } };
      return null;
    },
    { devices: [teammate] }
  );
  t.after(() => app.window.close());
  await app.ready();

  // Overview points the owner at their own missing computer instead of claiming all clear.
  await app.open("#/overview", () => app.document.getElementById("ovRoot").textContent.includes("Continue working"), "overview");
  assert.match(app.document.getElementById("ovRoot").textContent, /Connect this computer/);

  // Live Previews keeps the plain-language setup card and routes Share preview to guided setup.
  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("No preview is set up yet"), "previews");
  const root = app.document.getElementById("pvRoot");
  assert.match(root.textContent, /Connect a computer first/);
  root.querySelector('[data-action="preview-start"]').click();
  await waitFor(() => app.document.getElementById("ndEnrollDialog").hasAttribute("open"), "enroll dialog opens");
  assert.match(app.document.getElementById("ndToasts").textContent, /Connect a computer first/);
});

test("opening Computers refreshes device status so external Nexus Link registration is visible", async (t) => {
  const pending = baseDevice({
    id: "dev-owner",
    status: "pending",
    approvedAt: null,
    credential: { issued: false, hint: "" },
  });
  const enrolled = baseDevice({
    id: "dev-owner",
    status: "pending",
    approvedAt: null,
    credential: { issued: true, hint: "ab12" },
  });
  let deviceCalls = 0;
  const app = bootDashboard(
    (method, url) => {
      if (url === "/api/devices") {
        deviceCalls += 1;
        return { status: 200, body: { devices: [deviceCalls > 1 ? enrolled : pending], serverTime: NOW, onlineWindowSeconds: 90, permissionModel: {} } };
      }
      return null;
    },
    { devices: [pending] }
  );
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/devices", () => app.document.getElementById("ndDeviceRows").textContent.includes("Waiting for approval"), "devices refreshed");
  assert.ok(deviceCalls >= 2, "route refreshes /api/devices");
  assert.match(app.document.getElementById("ndDeviceRows").textContent, /Waiting for approval/);
});
