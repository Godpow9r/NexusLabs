// Navigation, project gallery, project creation, project detail and the
// native folder picker contract.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootDashboard, waitFor, baseProject, read, CSRF, NOW } from "./hub-helpers.mjs";

const MEMBERS = {
  members: [
    { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
    { id: "user-dev", displayName: "Denzel", email: "denzel@nexuslabs.test", role: "developer" },
  ],
};

test("sidebar uses the two-person IA and has no top-level feedback", () => {
  const html = read("developers/dashboard/index.html");
  const order = [...html.matchAll(/data-route="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(order, [
    "overview",
    "projects",
    "conversations",
    "shared",
    "activity",
    "settings",
  ]);
  assert.ok(!order.includes("feedback"));
  assert.ok(!order.includes("devices"));
  assert.ok(!order.includes("previews"));
  assert.match(html, /href="#\/devices"[^>]*>Manage computers<\/a>/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  const css = read("developers/dashboard/workspace.css");
  assert.match(css, /\.nd-project-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.nd-content\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.nd-view\s*\{\s*min-width:\s*0;\s*\}/);
  assert.match(css, /\.nd-tabs\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.nd-table-wrap\s*\{[^}]*position:\s*relative;[^}]*overflow-x:\s*auto/);
});

test("project gallery renders real data and progress from the API", async (t) => {
  const projects = [
    baseProject(),
    baseProject({
      id: "proj-empty",
      name: "Empty",
      description: "No handoffs yet",
      progress: { basis: "handoffsCompleted", handoffsCompleted: 0, handoffsTotal: 0, percent: null },
    }),
  ];
  const app = bootDashboard((method, url) => {
    if (url === "/api/projects") return { status: 200, body: { projects } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects", () => app.document.querySelectorAll(".nd-project-card").length === 2, "gallery");

  const cards = [...app.document.querySelectorAll(".nd-project-card")];
  assert.match(cards[0].textContent, /Alpha/);
  assert.match(cards[0].textContent, /First collaborative project/);
  assert.match(cards[0].textContent, /Active/);
  assert.match(cards[0].textContent, /1 of 2 handoffs completed/);
  assert.match(cards[0].textContent, /50%/);
  assert.match(cards[1].textContent, /No handoffs yet — progress is not measured\./);
  assert.ok(!cards[1].textContent.includes("%"));
});

test("project gallery shows at most 16 cards", async (t) => {
  const projects = Array.from({ length: 18 }, (_, index) =>
    baseProject({ id: "proj-" + index, name: "Project " + index })
  );
  const app = bootDashboard((method, url) => {
    if (url === "/api/projects") return { status: 200, body: { projects } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects", () => app.document.querySelectorAll(".nd-project-card").length === 16, "gallery");
  assert.equal(app.document.querySelectorAll(".nd-project-card").length, 16);
  assert.match(app.document.getElementById("pjNote").textContent, /Showing 16 of 18 projects/);
});

test("creates a project with JSON body and CSRF header", async (t) => {
  let posted = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects" && method === "GET") return { status: 200, body: { projects: [] } };
    if (url === "/api/projects" && method === "POST") {
      posted = call;
      return { status: 201, body: baseProject({ id: "proj-new", name: "Gamma" }) };
    }
    if (url === "/api/projects/proj-new") return { status: 200, body: baseProject({ id: "proj-new", name: "Gamma" }) };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects", () => app.document.querySelector('[data-action="open-project-dialog"]'), "projects");

  app.document.querySelector('[data-action="open-project-dialog"]').click();
  await waitFor(() => app.document.getElementById("pjCollaborators").textContent.includes("Denzel"), "collaborators");
  app.document.getElementById("pjName").value = "Gamma";
  app.document.getElementById("pjVision").value = "Ship Gamma";
  app.document.getElementById("pjDesc").value = "Project description";
  app.document.querySelector('#pjCollaborators input[value="user-dev"]').checked = true;

  app.submit(app.document.getElementById("pjCreateForm"));
  await waitFor(() => app.window.location.hash === "#/projects/proj-new", "navigation to the new project");
  await waitFor(() => app.document.getElementById("pdRoot").textContent.includes("Gamma"), "project view");

  assert.ok(posted, "POST /api/projects must be sent");
  assert.equal(posted.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(posted.body), {
    name: "Gamma",
    vision: "Ship Gamma",
    description: "Project description",
    collaborators: ["user-dev"],
  });
});

test("project detail shows members, folders and the simplified workspace sections", async (t) => {
  const project = baseProject({
    members: MEMBERS.members.slice(0, 2).map((m) => ({ id: m.id, displayName: m.displayName, email: m.email, role: m.role })),
    folders: [{ id: "folder-1", deviceId: "dev-owner", localPath: "C:/work/alpha", createdAt: NOW }],
  });
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1") return { status: 200, body: project };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.getElementById("pdRoot").textContent.includes("Alpha"), "project");

  const root = app.document.getElementById("pdRoot");
  assert.match(root.textContent, /Denzel/);
  assert.match(root.textContent, /C:\/work\/alpha/);
  assert.match(root.textContent, /Chifundo's workstation/);
  assert.match(root.textContent, /1 of 2 handoffs completed/);

  const tabs = [...root.querySelectorAll(".nd-tab")].map((tab) => tab.textContent);
  assert.deepEqual(tabs, [
    "Overview",
    "Chat",
    "Files",
    "Preview",
    "Passing work",
    "Feedback",
    "Decisions",
    "Activity",
  ]);

  // The native picker button is disabled outside Nexus Link and no manual path input exists.
  const picker = root.querySelector('[data-action="pj-pick-folder"]');
  assert.ok(picker);
  assert.equal(picker.disabled, true);
  assert.equal(app.document.querySelectorAll('input[name="localPath"]').length, 0);
  assert.equal(app.document.querySelectorAll('input[name="path"]').length, 0);

  // Nexus Intelligence is no longer a main project tab; it lives in Settings as advanced info.
  assert.equal(root.querySelector('[data-tab="intelligence"]'), null);
});

test("project detail shows the 403 error for a non-member", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/projects/proj-secret") {
      return { status: 403, body: { detail: "You do not have access to this project." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-secret", () => /You do not have access to this project/.test(app.document.getElementById("pdRoot").textContent), "403 state");
});

test("native folder picker maps the chosen folder to the project and device", async (t) => {
  let invoked = null;
  let folderPost = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1") return { status: 200, body: baseProject() };
    if (url === "/api/projects/proj-1/folders" && method === "POST") {
      folderPost = call;
      return { status: 200, body: { id: "folder-2", deviceId: "dev-owner", localPath: "C:/work/picked", createdAt: NOW } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  app.window.__TAURI__ = {
    core: {
      invoke: async (name) => {
        invoked = name;
        return { path: "C:/work/picked", deviceId: "dev-owner", displayName: "Chifundo's workstation" };
      },
    },
  };
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-action="pj-pick-folder"]'), "project");
  const button = app.document.querySelector('[data-action="pj-pick-folder"]');
  assert.equal(button.disabled, false);
  button.click();
  await waitFor(() => folderPost, "folder mapping POST");
  assert.equal(invoked, "pick_project_folder");
  assert.equal(folderPost.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(folderPost.body), {
    deviceId: "dev-owner",
    localPath: "C:/work/picked",
  });
});
