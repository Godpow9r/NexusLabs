// Handoffs, feedback, decisions, search, Copilot and Live Previews.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootDashboard, waitFor, baseProject, baseDevice, CSRF, NOW } from "./hub-helpers.mjs";

const MEMBERS = {
  members: [
    { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
    { id: "user-dev", displayName: "Denzel", email: "denzel@nexuslabs.test", role: "developer" },
  ],
};

test("handoff lifecycle advances through the API and shows 409 errors", async (t) => {
  let status = "open";
  let receivedAt = null;
  let created = null;
  let advanceCall = null;
  let createCall = null;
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
    receivedAt,
    completedAt: null,
  });
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1" && method === "GET") return { status: 200, body: baseProject() };
    if (url === "/api/projects/proj-1/handoffs" && method === "GET") {
      return { status: 200, body: { handoffs: created ? [handoff(), created] : [handoff()] } };
    }
    if (url === "/api/projects/proj-1/handoffs" && method === "POST") {
      createCall = call;
      created = Object.assign(handoff(), { id: "h2", title: "Next shift", status: "open" });
      return { status: 201, body: created };
    }
    if (url === "/api/projects/proj-1/handoffs/h1/advance") {
      advanceCall = call;
      const action = JSON.parse(call.body).action;
      if (action === "receive") {
        status = "received";
        receivedAt = NOW;
        return { status: 200, body: handoff() };
      }
      return { status: 409, body: { detail: "Only a received handoff can be completed." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-tab="handoffs"]'), "project");
  app.document.querySelector('[data-tab="handoffs"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("Pass work"), "handoff list");

  const text = app.document.getElementById("pdTab").textContent;
  assert.match(text, /By Chifundo/);
  assert.match(text, /done part/);
  assert.match(text, /Open/);

  app.document.querySelector('[data-step="receive"]').click();
  await waitFor(() => advanceCall, "advance POST");
  assert.equal(advanceCall.url, "/api/projects/proj-1/handoffs/h1/advance");
  assert.equal(advanceCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(advanceCall.body), { action: "receive" });
  await waitFor(() => app.document.querySelector('[data-step="complete"]'), "received state");

  // A wrong transition returns 409 and the error message is shown.
  app.document.querySelector('[data-step="complete"]').click();
  await waitFor(() => /Only a received handoff can be completed\./.test(app.document.getElementById("ndToasts").textContent), "409 toast");

  // Create a handoff with the camelCase body the API accepts.
  app.document.getElementById("hfTitle").value = "Next shift";
  app.document.getElementById("hfDone").value = "a";
  app.document.getElementById("hfOutstanding").value = "b";
  app.document.getElementById("hfBlockers").value = "c";
  app.document.getElementById("hfNext").value = "d";
  app.submit(app.document.querySelector('[data-form="handoff-create"]'));
  await waitFor(() => createCall, "create POST");
  assert.equal(createCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(createCall.body), {
    title: "Next shift",
    completedWork: "a",
    outstandingWork: "b",
    blockers: "c",
    nextSteps: "d",
  });
  await waitFor(() => /Next shift/.test(app.document.getElementById("pdTab").textContent), "handoff created and reloaded");
});

test("feedback and decisions use the project endpoints", async (t) => {
  let feedbackPost = null;
  let decisionPost = null;
  const feedback = [
    { id: "f1", projectId: "proj-1", authorId: "user-dev", authorName: "Denzel", message: "Looks good", createdAt: NOW },
  ];
  const decisions = [
    { id: "d1", projectId: "proj-1", authorId: "user-owner", authorName: "Chifundo", title: "Use FastAPI", content: "Chosen stack", createdAt: NOW },
  ];
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1") return { status: 200, body: baseProject() };
    if (url === "/api/projects/proj-1/feedback" && method === "GET") return { status: 200, body: { feedback } };
    if (url === "/api/projects/proj-1/feedback" && method === "POST") {
      feedbackPost = call;
      feedback.push({ id: "f2", projectId: "proj-1", authorName: "Chifundo", message: "New note", createdAt: NOW });
      return { status: 200, body: { id: "f2", projectId: "proj-1", authorName: "Chifundo", message: "New note", createdAt: NOW } };
    }
    if (url === "/api/projects/proj-1/decisions" && method === "GET") return { status: 200, body: { decisions } };
    if (url === "/api/projects/proj-1/decisions" && method === "POST") {
      decisionPost = call;
      decisions.push({ id: "d2", projectId: "proj-1", authorName: "Chifundo", title: "Ship it", content: "Now", createdAt: NOW });
      return { status: 200, body: { id: "d2", projectId: "proj-1", authorName: "Chifundo", title: "Ship it", content: "Now", createdAt: NOW } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-tab="feedback"]'), "project");

  app.document.querySelector('[data-tab="feedback"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("Looks good"), "feedback tab");
  assert.match(app.document.getElementById("pdTab").textContent, /Denzel/);
  app.document.getElementById("fbMessage").value = "New note";
  app.submit(app.document.querySelector('[data-form="feedback-create"]'));
  await waitFor(() => feedbackPost, "feedback POST");
  assert.deepEqual(JSON.parse(feedbackPost.body), { message: "New note" });
  assert.equal(feedbackPost.headers["X-CSRF-Token"], CSRF);
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("New note"), "feedback reloaded");

  app.document.querySelector('[data-tab="decisions"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("Use FastAPI"), "decisions tab");
  assert.match(app.document.getElementById("pdTab").textContent, /Chosen stack/);
  app.document.getElementById("dcTitle").value = "Ship it";
  app.document.getElementById("dcContent").value = "Now";
  app.submit(app.document.querySelector('[data-form="decision-create"]'));
  await waitFor(() => decisionPost, "decision POST");
  assert.deepEqual(JSON.parse(decisionPost.body), { title: "Ship it", content: "Now" });
  assert.equal(decisionPost.headers["X-CSRF-Token"], CSRF);
  await waitFor(() => /Ship it/.test(app.document.getElementById("pdTab").textContent), "decision reloaded");
});

test("search rejects an empty query and renders grouped results", async (t) => {
  let searchCall = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/search?q=Alpha") {
      searchCall = call;
      return {
        status: 200,
        body: {
          projects: [{ id: "proj-1", name: "Alpha", description: "desc" }],
          conversations: [{ id: "c1", title: "Alpha chat" }],
          messages: [{ id: "m1", body: "Alpha message" }],
          files: [{ id: "a1", filename: "alpha.txt" }],
          handoffs: [{ id: "h1", title: "Alpha handoff" }],
          feedback: [{ id: "f1", message: "Alpha feedback" }],
          decisions: [{ id: "d1", title: "Alpha decision" }],
        },
      };
    }
    if (url === "/api/search?q=boom") {
      return { status: 500, body: { detail: "Search failed on server." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/search", () => app.document.getElementById("srQuery"), "search view");

  app.submit(app.document.querySelector('[data-form="search"]'));
  await waitFor(() => /Enter a search term\./.test(app.document.getElementById("srResults").textContent), "empty query error");
  assert.equal(searchCall, null);

  app.document.getElementById("srQuery").value = "Alpha";
  app.submit(app.document.querySelector('[data-form="search"]'));
  await waitFor(() => app.document.querySelector(".nd-search-group"), "search results");
  assert.ok(searchCall);
  const results = app.document.getElementById("srResults");
  const headings = [...results.querySelectorAll(".nd-search-group h3")].map((h) => h.textContent.replace(/\s*\(\d+\)\s*/, ""));
  assert.deepEqual(headings, ["Projects", "Conversations", "Messages", "Files", "Handoffs", "Feedback", "Decisions"]);
  assert.equal(results.querySelector('a[href="#/projects/proj-1"]').textContent, "Alpha");
  assert.equal(results.querySelector('a[href="#/conversations/c1"]').textContent, "Alpha chat");
  assert.equal(results.querySelector('a[href="/api/attachments/a1/download"]').textContent, "alpha.txt");

  app.document.getElementById("srQuery").value = "boom";
  app.submit(app.document.querySelector('[data-form="search"]'));
  await waitFor(() => /Search failed on server\./.test(app.document.getElementById("srResults").textContent), "search error state");
});

test("Copilot shows the read-only response, sources and unconfigured notice", async (t) => {
  let askCall = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/projects") return { status: 200, body: { projects: [baseProject()] } };
    if (url === "/api/conversations") {
      return {
        status: 200,
        body: { conversations: [{ id: "c1", title: "Alpha chat", visibility: "shared", projectId: "proj-1", members: [{ id: "user-owner", displayName: "Chifundo" }], messageCount: 0, createdAt: NOW }] },
      };
    }
    if (url === "/api/copilot/ask" && method === "POST") {
      askCall = call;
      return {
        status: 200,
        body: {
          answer: "Nexus Copilot is a read-only assistant in this release. It used only the authorized context you selected. Used context: feedback: Looks good.",
          sources: [{ type: "project", id: "proj-1", name: "Alpha", decisions: 1, feedback: 1, handoffs: 2 }],
          contextCount: 1,
        },
      };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations", () => app.document.getElementById("cpQuestion"), "conversations");

  assert.match(app.document.getElementById("cvRoot").textContent, /No external AI provider is configured in this build/);
  assert.match(app.document.getElementById("cvRoot").textContent, /Unconfigured provider/);

  app.document.getElementById("cpQuestion").value = "What is left?";
  app.document.getElementById("cpProject").value = "proj-1";
  app.submit(app.document.querySelector('[data-form="copilot-ask"]'));
  await waitFor(() => askCall, "copilot POST");
  assert.equal(askCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(askCall.body), { question: "What is left?", projectId: "proj-1" });
  await waitFor(() => !app.document.getElementById("cpResponse").hidden && /read-only assistant/.test(app.document.getElementById("cpResponse").textContent), "copilot response");
  const response = app.document.getElementById("cpResponse").textContent;
  assert.match(response, /Used context: feedback: Looks good\./);
  assert.match(response, /Context items used: 1/);
  assert.match(response, /project — Alpha/);
  assert.match(response, /no external AI provider configured/);
});

test("Live Previews show real status and publisher controls", async (t) => {
  let previews = [
    {
      id: "pv-1",
      status: "active",
      projectName: "Alpha",
      port: 3000,
      deviceName: "Chifundo's workstation",
      registeredServerId: "srv-1",
      publisherConnected: false,
      createdAt: NOW,
      expiresAt: NOW,
      lastActivityAt: NOW,
      revokedAt: null,
    },
  ];
  const servers = [
    { id: "srv-1", projectName: "Alpha", port: 3000, startPath: "/", deviceId: "dev-owner", deviceName: "Chifundo's workstation", createdAt: NOW },
  ];
  const newServer = { id: "srv-2", projectName: "Beta", port: 4000, deviceId: "dev-owner", deviceName: "Chifundo's workstation", createdAt: NOW };
  let createCall = null;
  let serverCall = null;
  let deleteCall = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/previews/servers" && method === "GET") return { status: 200, body: { servers } };
    if (url === "/api/previews/servers" && method === "POST") {
      serverCall = call;
      servers.push(newServer);
      return { status: 201, body: newServer };
    }
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews } };
    if (url === "/api/previews" && method === "POST") {
      createCall = call;
      previews = previews.map((p) => Object.assign({}, p, { publisherConnected: true }));
      return { status: 201, body: { previewId: "pv-1", port: 3000, projectName: "Alpha", status: "active", expiresAt: NOW, inactivityTimeoutSeconds: 300 } };
    }
    if (url === "/api/previews/pv-1" && method === "DELETE") {
      deleteCall = call;
      previews = previews.map((p) => Object.assign({}, p, { status: "revoked", publisherConnected: false }));
      return { status: 204 };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("Alpha"), "previews");

  const root = app.document.getElementById("pvRoot");
  assert.match(root.textContent, /waiting for Nexus Link/);
  assert.match(root.textContent, /not verified as active/);
  assert.ok(!/Live preview active\./.test(root.textContent));
  assert.match(root.textContent, /Nexus Link not connected/);

  // Share a registered server.
  root.querySelector('[data-action="preview-share"]').click();
  await waitFor(() => createCall, "preview create");
  assert.equal(createCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(createCall.body), { registeredServerId: "srv-1", publisherDeviceId: "dev-owner" });
  await waitFor(() => /Live preview active\./.test(app.document.getElementById("pvRoot").textContent), "active preview banner");

  // End the preview.
  app.document.querySelector('[data-action="preview-end"]').click();
  await waitFor(() => deleteCall, "preview delete");
  assert.equal(deleteCall.headers["X-CSRF-Token"], CSRF);
  await waitFor(() => /No live preview is active\./.test(app.document.getElementById("pvRoot").textContent), "ended state");
  assert.match(app.document.getElementById("pvRoot").textContent, /Revoked/);

  // Register a development server.
  app.document.getElementById("pvServerName").value = "Beta";
  app.document.getElementById("pvServerPort").value = "4000";
  app.document.getElementById("pvServerDevice").value = "dev-owner";
  app.submit(app.document.querySelector('[data-form="preview-register"]'));
  await waitFor(() => serverCall, "server register");
  assert.equal(serverCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(serverCall.body), { projectName: "Beta", port: 4000, deviceId: "dev-owner" });
  await waitFor(() => /Beta/.test(app.document.getElementById("pvRoot").textContent), "server list reloaded");
});

test("device defaults used by the preview controls stay honest", () => {
  const device = baseDevice();
  assert.equal(device.status, "approved");
  assert.equal(device.credential.issued, true);
});
