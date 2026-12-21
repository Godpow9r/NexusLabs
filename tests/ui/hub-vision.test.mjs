// Vision reset: two-person "Our Space" IA, personalisation, Shared Work,
// plain-language Activity, Computers under Settings and project deep links.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootDashboard, waitFor, baseProject, baseDevice, read, CSRF, NOW } from "./hub-helpers.mjs";

const MEMBERS = {
  members: [
    { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
    { id: "user-dev", displayName: "Denzel", email: "denzel@nexuslabs.test", role: "developer" },
  ],
};

const TWO_MEMBERS = [
  { id: "user-owner", displayName: "Chifundo", role: "owner" },
  { id: "user-dev", displayName: "Denzel", role: "developer" },
];

function overviewResponse() {
  return {
    workspace: { name: "Nexus Labs — Our Space", product: "Our Space" },
    viewer: { id: "user-owner", displayName: "Chifundo", role: "owner" },
    counts: { members: 2, sessions: 1, devices: 1, devicesApproved: 1, devicesPending: 0, devicesRevoked: 0 },
    members: TWO_MEMBERS,
    capabilities: {},
    serverTime: NOW,
    onlineWindowSeconds: 90,
  };
}

const PROJECT = baseProject({ members: TWO_MEMBERS });

test("vision layer keeps the two-person IA, display typography and calm responsive rules", () => {
  const html = read("developers/dashboard/index.html");
  const css = read("developers/dashboard/workspace.css");

  assert.match(html, /Our space/);
  assert.match(html, /Our Space/);
  assert.match(html, /Shared Work/);
  assert.match(html, /Settings/);
  assert.match(html, /class="nd-settings-link"[^>]*data-route="settings"/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/);

  // Warm serif display type and new two-person surfaces.
  assert.match(css, /--nd-display:/);
  assert.match(css, /\.nd-home-intro h2\s*\{[^}]*font-family:\s*var\(--nd-display\)/);
  assert.match(css, /\.nd-greeting\s*\{[^}]*font-style:\s*italic/);
  assert.match(css, /\.nd-settings-link\s*\{/);
  assert.match(css, /\.nd-shared-grid\s*\{/);
  assert.match(css, /\.nd-feed-item\s*\{/);
  assert.match(css, /@media \(max-width: 980px\)[\s\S]*?\.nd-home-grid,\s*\.nd-shared-grid\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?\.nd-feed-item\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.nd-view:not\(\[hidden\]\)\s*\{\s*animation:\s*none/);
});

test("Our Space greets each person, shows passed work and reads activity in plain language", async (t) => {
  const activityItem = {
    id: "message:m1",
    kind: "message",
    at: NOW,
    actorId: "user-dev",
    actorName: "Denzel",
    detail: "Looks good to me",
    conversationId: "c1",
    conversationTitle: "Launch notes",
    projectId: "proj-1",
    projectName: "Alpha",
  };
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/overview") return { status: 200, body: overviewResponse() };
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/devices") return { status: 200, body: { devices: [baseDevice()], onlineWindowSeconds: 90 } };
    if (url === "/api/projects" && method === "GET") return { status: 200, body: { projects: [PROJECT] } };
    if (url === "/api/conversations" && method === "GET") {
      return {
        status: 200,
        body: {
          conversations: [
            {
              id: "c1",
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
              projectId: "proj-1",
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
    if (url === "/api/workspace/shared") {
      return {
        status: 200,
        body: {
          workWaiting: [
            {
              id: "h1",
              title: "Design review",
              status: "open",
              projectId: "proj-1",
              projectName: "Alpha",
              authorId: "user-dev",
              authorName: "Denzel",
              createdAt: NOW,
            },
          ],
          files: [],
        },
      };
    }
    if (url === "/api/workspace/activity?limit=8") return { status: 200, body: { items: [activityItem] } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await waitFor(
    () => /Good (morning|afternoon|evening), Chifundo\./.test(app.document.getElementById("ovRoot").textContent),
    "personal overview"
  );

  const text = app.document.getElementById("ovRoot").textContent;
  assert.equal(app.document.getElementById("ndSideFor").textContent, "Chifundo & Denzel");
  assert.match(text, /What we're working on\./);
  assert.match(text, /Between us/);
  assert.match(text, /Waiting for you/);
  assert.match(text, /Denzel passed “Design review” to you/);
  assert.match(text, /Studio laptop · Live now/);
  assert.match(text, /What's happening/);
  assert.match(text, /Denzel sent a message in “Launch notes”/);

  // Personal, plain language: no internal ids or raw record keys leak into the page text.
  assert.equal(text.includes("user-dev"), false);
  assert.equal(text.includes("proj-1"), false);
  assert.equal(text.includes("message:m1"), false);

  const waitingLink = app.document.querySelector('#ovRoot a[data-shared-waiting="h1"]');
  assert.ok(waitingLink);
  assert.equal(waitingLink.getAttribute("href"), "#/projects/proj-1/handoffs");
  assert.equal(app.document.title, "Our Space — Nexus Labs");
});

test("Shared Work brings previews, passed work and shared files together and keeps #/previews as an alias", async (t) => {
  const shared = {
    workWaiting: [
      {
        id: "h1",
        title: "Design review",
        status: "open",
        projectId: "proj-1",
        projectName: "Alpha",
        authorId: "user-dev",
        authorName: "Denzel",
        createdAt: NOW,
      },
      {
        id: "h2",
        title: "Build notes",
        status: "received",
        projectId: "proj-1",
        projectName: "Alpha",
        authorId: "user-owner",
        authorName: "Chifundo",
        createdAt: NOW,
      },
    ],
    files: [
      {
        id: "att-1",
        filename: "launch-notes.pdf",
        mimeType: "application/pdf",
        size: 4096,
        projectId: "proj-1",
        projectName: "Alpha",
        uploadedByName: "Denzel",
        createdAt: NOW,
        storageUrl: "/api/attachments/att-1/download",
      },
    ],
  };
  let sharedCalls = 0;
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/overview") return { status: 200, body: overviewResponse() };
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/devices") return { status: 200, body: { devices: [baseDevice()], onlineWindowSeconds: 90 } };
    if (url === "/api/projects" && method === "GET") return { status: 200, body: { projects: [PROJECT] } };
    if (url === "/api/previews/servers") return { status: 200, body: { servers: [] } };
    if (url === "/api/previews" && method === "GET") {
      return {
        status: 200,
        body: {
          previews: [
            {
              id: "pv-1",
              status: "active",
              projectId: "proj-1",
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
    if (url === "/api/workspace/shared") {
      sharedCalls += 1;
      return { status: 200, body: shared };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/shared", () => app.document.getElementById("pvRoot").textContent.includes("Files we've shared"), "shared work");

  const root = app.document.getElementById("pvRoot");
  const text = root.textContent;
  assert.equal(app.document.getElementById("nd-view-shared").hidden, false);
  assert.equal(app.document.getElementById("ndTitle").textContent, "Shared Work");
  assert.match(text, /Passed between us/);
  assert.match(text, /Denzel passed “Design review” to you/);
  assert.match(text, /You passed “Build notes” to Denzel/);
  assert.match(text, /Waiting for you/);
  assert.match(text, /Received/);
  assert.match(text, /Files we've shared/);
  assert.match(text, /launch-notes\.pdf/);
  assert.match(text, /4\.0 KB/);
  assert.match(text, /Alpha/);
  assert.match(text, /Your previews/);
  assert.match(text, /Studio laptop/);
  assert.ok(sharedCalls >= 1);

  const download = root.querySelector('a[href="/api/attachments/att-1/download"]');
  assert.ok(download);
  assert.equal(download.hasAttribute("download"), true);
  assert.equal(root.innerHTML.includes("storageKey"), false);

  // Legacy Live Previews links open the same Shared Work page inside the new shell.
  const callsBeforeAlias = sharedCalls;
  await app.open(
    "#/previews",
    () => sharedCalls > callsBeforeAlias && app.document.getElementById("ndTitle").textContent === "Shared Work",
    "previews alias"
  );
  assert.equal(app.document.getElementById("nd-view-shared").hidden, false);
  assert.equal(app.document.getElementById("nd-view-previews"), null);
  assert.equal(app.document.querySelector('.nd-nav a[data-route="shared"]').getAttribute("aria-current"), "page");
});

test("Activity turns collaboration records into a calm plain-language history", async (t) => {
  const items = [
    { id: "message:m1", kind: "message", at: NOW, actorId: "user-dev", actorName: "Denzel", detail: "Ready for review", conversationId: "c1", conversationTitle: "Launch notes", projectId: "proj-1", projectName: "Alpha" },
    { id: "handoff:h1", kind: "handoff", at: NOW, actorId: "user-owner", actorName: "Chifundo", title: "Hero section", projectId: "proj-1", projectName: "Alpha" },
    { id: "handoff_received:h1", kind: "handoff_received", at: NOW, actorId: "user-dev", actorName: "Denzel", title: "Hero section", projectId: "proj-1", projectName: "Alpha" },
    { id: "handoff_completed:h1", kind: "handoff_completed", at: NOW, actorId: "user-dev", actorName: "Denzel", title: "Hero section", projectId: "proj-1", projectName: "Alpha" },
    { id: "preview:p1", kind: "preview", at: NOW, actorId: "user-dev", actorName: "Denzel", projectId: "proj-1", projectName: "Alpha" },
    { id: "preview_ended:p1", kind: "preview_ended", at: NOW, actorId: "user-dev", actorName: "Denzel", projectId: "proj-1", projectName: "Alpha" },
    { id: "feedback:f1", kind: "feedback", at: NOW, actorId: "user-dev", actorName: "Denzel", detail: "Looks calm", projectId: "proj-1", projectName: "Alpha" },
    { id: "decision:d1", kind: "decision", at: NOW, actorId: "user-owner", actorName: "Chifundo", title: "Use serif display", detail: "", projectId: "proj-1", projectName: "Alpha" },
  ];
  let activityCalls = 0;
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/overview") return { status: 200, body: overviewResponse() };
    if (url === "/api/workspace/activity?limit=50") {
      activityCalls += 1;
      if (activityCalls >= 2) {
        return {
          status: 200,
          body: { items: [{ id: "decision:d2", kind: "decision", at: NOW, actorId: "user-dev", actorName: "Denzel", title: "Ship the calm layout", detail: "", projectId: "proj-1", projectName: "Alpha" }] },
        };
      }
      return { status: 200, body: { items } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/activity", () => app.document.querySelectorAll("#acList .nd-feed-item").length === items.length, "activity feed");

  const root = app.document.getElementById("acRoot");
  const text = root.textContent;
  assert.equal(app.document.getElementById("ndTitle").textContent, "Activity");
  assert.match(text, /Our activity/);
  assert.match(text, /Denzel sent a message in “Launch notes”/);
  assert.match(text, /You passed “Hero section” in Alpha/);
  assert.match(text, /Waiting for Denzel to pick it up\./);
  assert.match(text, /“Hero section” was picked up/);
  assert.match(text, /“Hero section” is complete/);
  assert.match(text, /Denzel shared a preview of Alpha/);
  assert.match(text, /Alpha preview ended/);
  assert.match(text, /Denzel left feedback on Alpha/);
  assert.match(text, /You recorded “Use serif display”/);
  assert.equal(text.includes("user-dev"), false);
  assert.equal(text.includes("proj-1"), false);
  assert.equal(text.includes("message:m1"), false);
  assert.equal(text.includes("handoff:h1"), false);

  assert.equal(root.querySelector('[data-kind="message"] a').getAttribute("href"), "#/conversations/c1");
  assert.equal(root.querySelector('[data-kind="handoff"] a').getAttribute("href"), "#/projects/proj-1/handoffs");
  assert.equal(root.querySelector('[data-kind="preview"] a').getAttribute("href"), "#/shared");
  assert.equal(root.querySelector('[data-kind="decision"] a').getAttribute("href"), "#/projects/proj-1/decisions");
  assert.match(root.querySelector('[data-kind="decision"]').textContent, /Decision/);
  assert.match(root.querySelector('[data-kind="decision"] a').textContent, /You recorded “Use serif display”/);

  // Refresh asks the API again and redraws the feed.
  root.querySelector('[data-action="activity-refresh"]').click();
  await waitFor(
    () => activityCalls >= 2 && app.document.getElementById("acRoot").textContent.includes("Denzel recorded “Ship the calm layout”"),
    "activity refresh fetch"
  );
});

test("Activity shows a clear error state when the history endpoint fails", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/overview") return { status: 200, body: overviewResponse() };
    if (url === "/api/workspace/activity?limit=50") {
      return { status: 500, body: { detail: "Activity is unavailable right now." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/activity", () => app.document.getElementById("acRoot").textContent.includes("Activity could not load"), "activity error");
  assert.match(app.document.getElementById("acRoot").textContent, /Activity is unavailable right now\./);
});

test("Computers live under Settings and keep the guided setup path", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/overview") return { status: 200, body: overviewResponse() };
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/workspace/invites") return { status: 200, body: { invites: [] } };
    if (url === "/api/workspace/sessions") return { status: 200, body: { sessions: [] } };
    if (url === "/api/devices") return { status: 200, body: { devices: [baseDevice()], onlineWindowSeconds: 90 } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open(
    "#/settings",
    () => !app.document.getElementById("nd-view-settings").hidden &&
      app.document.getElementById("stCredentials").textContent.includes("Chifundo's workstation"),
    "settings"
  );

  const manage = app.document.querySelector('#nd-view-settings a[href="#/devices"]');
  assert.ok(manage);
  assert.equal(manage.textContent.trim(), "Manage computers");
  const settingsNav = app.document.querySelector('.nd-side a[data-route="settings"]');
  assert.equal(settingsNav.getAttribute("aria-current"), "page");

  await app.open(
    "#/devices",
    () => !app.document.getElementById("nd-view-devices").hidden &&
      app.document.getElementById("ndDeviceRows").textContent.includes("Chifundo's workstation"),
    "computers"
  );
  assert.equal(app.document.getElementById("nd-view-devices").hidden, false);
  assert.equal(app.document.getElementById("ndTitle").textContent, "Computers");
  assert.equal(app.document.querySelector("#nd-view-devices a.nd-back").getAttribute("href"), "#/settings");
  assert.equal(settingsNav.getAttribute("aria-current"), "page");

  app.document.getElementById("ndEnrollOpen").click();
  await waitFor(() => app.document.getElementById("ndEnrollDialog").hasAttribute("open"), "guided setup opens");
  assert.match(app.document.getElementById("ndEnrollDialog").textContent, /Create a one-time code, then enter it in Nexus Link/);
});

test("project deep links open the chosen section and keep the selected tab in the URL", async (t) => {
  const handoff = {
    id: "h1",
    projectId: "proj-1",
    authorId: "user-owner",
    authorName: "Chifundo",
    title: "Hero section",
    completedWork: "Layout",
    outstandingWork: "Copy",
    blockers: "none",
    nextSteps: "Finish",
    status: "open",
    createdAt: NOW,
    receivedAt: null,
    completedAt: null,
  };
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/overview") return { status: 200, body: overviewResponse() };
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1" && method === "GET") return { status: 200, body: PROJECT };
    if (url === "/api/projects/proj-1/handoffs" && method === "GET") return { status: 200, body: { handoffs: [handoff] } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open(
    "#/projects/proj-1/handoffs",
    () => {
      var tab = app.document.getElementById("pdTab");
      return !!(tab && tab.textContent.includes("Hero section"));
    },
    "handoff deep link"
  );

  assert.equal(app.document.getElementById("ndTitle").textContent, "Alpha");
  const selected = app.document.querySelector('#pdRoot .nd-tab[aria-selected="true"]');
  assert.equal(selected.getAttribute("data-tab"), "handoffs");
  assert.equal(selected.textContent, "Passing work");
  assert.match(app.document.getElementById("pdTab").textContent, /Passing work/);
  assert.match(app.document.getElementById("pdTab").textContent, /Create a handoff/);

  const memberCallsBefore = app.calls.filter((call) => call.url === "/api/workspace/members").length;
  app.document.querySelector('#pdRoot [data-tab="overview"]').click();
  await waitFor(
    () => app.document.getElementById("pdTab").textContent.includes("About this project") &&
      app.calls.filter((call) => call.url === "/api/workspace/members").length > memberCallsBefore,
    "overview tab"
  );
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(app.window.location.hash, "#/projects/proj-1/overview");
  assert.equal(app.document.querySelector('#pdRoot .nd-tab[aria-selected="true"]').textContent, "Overview");
  assert.match(app.document.getElementById("pdTab").textContent, /Denzel/);
  assert.match(app.document.getElementById("pdTab").textContent, /Advanced settings/);
});
