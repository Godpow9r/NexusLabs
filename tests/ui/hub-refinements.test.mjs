// Refinements: project status, hidden folder paths, text previews, search links,
// preview tunnel integration and provider display.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootDashboard, waitFor, baseProject, baseDevice, CSRF, NOW } from "./hub-helpers.mjs";

const MEMBERS = {
  members: [
    { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
    { id: "user-dev", displayName: "Denzel", email: "denzel@nexuslabs.test", role: "developer" },
  ],
};

test("project status updates through the API with CSRF", async (t) => {
  let currentStatus = "active";
  let statusPost = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1" && method === "GET") {
      return { status: 200, body: baseProject({ status: currentStatus }) };
    }
    if (url === "/api/projects/proj-1/status" && method === "POST") {
      statusPost = call;
      currentStatus = JSON.parse(call.body).status;
      return { status: 200, body: baseProject({ status: currentStatus }) };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-form="pj-status"]'), "overview");

  const select = app.document.getElementById("pjStatusSelect");
  assert.equal(select.value, "active");
  select.value = "paused";
  app.submit(app.document.querySelector('[data-form="pj-status"]'));
  await waitFor(() => statusPost, "status POST");
  assert.equal(statusPost.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(statusPost.body), { status: "paused" });
  await waitFor(() => app.document.getElementById("pdStatus").textContent === "Paused", "status chip updated");
});

test("folder paths stay visible only when the API returns them", async (t) => {
  const project = baseProject({
    folders: [
      {
        id: "f1",
        deviceId: "dev-owner",
        deviceName: "Denzel's workstation",
        localPath: null,
        localPathVisible: false,
        createdAt: NOW,
      },
    ],
  });
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1") return { status: 200, body: project };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.getElementById("pdRoot").textContent.includes("Denzel's workstation"), "overview");
  const text = app.document.getElementById("pdRoot").textContent;
  assert.match(text, /Path hidden — visible only on the owning device account\./);
  assert.ok(!/C:\//.test(text));
});

test("text attachments preview through the authenticated client and toggle", async (t) => {
  let previewGets = 0;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1") return { status: 200, body: baseProject() };
    if (url === "/api/attachments?projectId=proj-1") {
      return {
        status: 200,
        body: {
          attachments: [
            {
              id: "a1",
              filename: "notes.txt",
              mimeType: "text/plain",
              size: 12,
              storageUrl: "/api/attachments/a1/download",
              uploadedByName: "Chifundo",
              createdAt: NOW,
            },
          ],
        },
      };
    }
    if (url === "/api/attachments/a1/download" && method === "GET") {
      previewGets += 1;
      return new Response("line one\nline two", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      });
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-tab="files"]'), "project");
  app.document.querySelector('[data-tab="files"]').click();
  await waitFor(() => app.document.querySelector('[data-action="attachment-preview"]'), "preview button");

  const button = app.document.querySelector('[data-action="attachment-preview"]');
  const pre = app.document.querySelector(".nd-file-preview");
  assert.equal(pre.hidden, true);
  button.click();
  await waitFor(() => pre.textContent.includes("line one"), "preview text loaded");
  assert.match(pre.textContent, /line two/);
  assert.equal(button.textContent, "Hide preview");
  assert.equal(pre.hidden, false);

  button.click();
  assert.equal(pre.hidden, true);
  assert.equal(button.textContent, "Preview");
  button.click();
  assert.equal(pre.hidden, false);
  assert.equal(previewGets, 1);
});

test("search results link to conversations and projects with context", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/search?q=Alpha") {
      return {
        status: 200,
        body: {
          projects: [{ id: "proj-1", name: "Alpha", description: "desc" }],
          conversations: [{ id: "c1", title: "Alpha chat" }],
          messages: [{ id: "m1", body: "Alpha message", conversationId: "c1", conversationTitle: "Alpha chat" }],
          files: [{ id: "a1", filename: "alpha.txt" }],
          handoffs: [{ id: "h1", title: "Alpha handoff", projectId: "proj-1", projectName: "Alpha" }],
          feedback: [{ id: "f1", message: "Alpha feedback", projectId: "proj-1", projectName: "Alpha" }],
          decisions: [{ id: "d1", title: "Alpha decision", projectId: "proj-1", projectName: "Alpha" }],
        },
      };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/search", () => app.document.getElementById("srQuery"), "search");
  app.document.getElementById("srQuery").value = "Alpha";
  app.submit(app.document.querySelector('[data-form="search"]'));
  await waitFor(() => app.document.querySelector(".nd-search-group"), "results");

  const results = app.document.getElementById("srResults");
  assert.equal(results.querySelector('[data-group="messages"] a').getAttribute("href"), "#/conversations/c1");
  assert.match(results.querySelector('[data-group="messages"]').textContent, /Conversation: Alpha chat/);
  for (const group of ["handoffs", "feedback", "decisions"]) {
    assert.equal(results.querySelector(`[data-group="${group}"] a`).getAttribute("href"), "#/projects/proj-1");
    assert.match(results.querySelector(`[data-group="${group}"]`).textContent, /Project: Alpha/);
  }
});

test("share starts the native tunnel, shows a one-time link and stops on end", async (t) => {
  const invokes = [];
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
  let deleted = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/previews/servers" && method === "GET") return { status: 200, body: { servers } };
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews } };
    if (url === "/api/previews" && method === "POST") {
      previews = previews.map((p) => Object.assign({}, p, { publisherConnected: true }));
      return {
        status: 201,
        body: {
          previewId: "pv-1",
          accessToken: "tok-123",
          previewUrl: "/api/previews/view/pv-1/?token=tok-123",
          expiresAt: NOW,
          inactivityTimeoutSeconds: 300,
          port: 3000,
          projectName: "Alpha",
          status: "active",
        },
      };
    }
    if (url === "/api/previews/pv-1" && method === "DELETE") {
      deleted = call;
      previews = previews.map((p) => Object.assign({}, p, { status: "revoked", publisherConnected: false }));
      return { status: 204 };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  app.window.__TAURI__ = {
    core: {
      invoke: async (name, args) => {
        invokes.push({ name, args });
      },
    },
  };
  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("Alpha"), "previews");

  app.document.querySelector('[data-action="preview-share"]').click();
  await waitFor(() => invokes.length === 1, "native tunnel call");
  assert.equal(invokes[0].name, "start_preview_tunnel");
  assert.equal(invokes[0].args.previewId, "pv-1");
  assert.equal(invokes[0].args.accessToken, "tok-123");
  assert.equal(invokes[0].args.port, 3000);
  await waitFor(() => app.document.querySelector('a[href="/api/previews/view/pv-1/?token=tok-123"]'), "open preview link");
  const openLink = app.document.querySelector('a[href="/api/previews/view/pv-1/?token=tok-123"]');
  assert.equal(openLink.textContent, "Open preview");

  app.document.querySelector('[data-action="preview-end"]').click();
  await waitFor(() => deleted, "preview delete");
  assert.equal(deleted.headers["X-CSRF-Token"], CSRF);
  await waitFor(() => invokes.length === 2, "native stop call");
  assert.equal(invokes[1].name, "stop_preview_tunnel");
  assert.equal(invokes[1].args.previewId, "pv-1");
});

test("a cancelled native tunnel ends the new preview and explains why", async (t) => {
  let previews = [];
  const servers = [
    { id: "srv-1", projectName: "Alpha", port: 3000, startPath: "/", deviceId: "dev-owner", deviceName: "Chifundo's workstation", createdAt: NOW },
  ];
  let deleted = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/previews/servers" && method === "GET") return { status: 200, body: { servers } };
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews } };
    if (url === "/api/previews" && method === "POST") {
      previews = [
        {
          id: "pv-9",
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
      return {
        status: 201,
        body: {
          previewId: "pv-9",
          accessToken: "tok-9",
          previewUrl: "/api/previews/view/pv-9/?token=tok-9",
          port: 3000,
          projectName: "Alpha",
          status: "active",
          expiresAt: NOW,
          inactivityTimeoutSeconds: 300,
        },
      };
    }
    if (url === "/api/previews/pv-9" && method === "DELETE") {
      deleted = call;
      previews = previews.map((p) => Object.assign({}, p, { status: "revoked" }));
      return { status: 204 };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  app.window.__TAURI__ = {
    core: {
      invoke: async () => {
        throw new Error("Preview sharing was cancelled on this workstation.");
      },
    },
  };
  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("Alpha"), "previews");
  app.document.querySelector('[data-action="preview-share"]').click();
  await waitFor(() => deleted, "cleanup delete");
  await waitFor(() => /Preview sharing was cancelled on this workstation\./.test(app.document.getElementById("ndToasts").textContent), "error toast");
  const root = app.document.getElementById("pvRoot");
  assert.ok(!/Open preview/.test(root.textContent));
  assert.ok(!app.window.location.hash.includes("token"));
});

test("messages support replies with a quoted parent and cancel", async (t) => {
  let postCall = null;
  const conv = {
    id: "c1",
    title: "Reply chat",
    visibility: "private",
    createdBy: "user-owner",
    projectId: null,
    createdAt: NOW,
    memberIds: ["user-owner"],
    members: [{ id: "user-owner", displayName: "Chifundo" }],
    messageCount: 1,
  };
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/conversations/c1") return { status: 200, body: conv };
    if (url === "/api/conversations/c1/messages" && method === "GET") {
      return {
        status: 200,
        body: {
          messages: [
            { id: "m1", conversationId: "c1", senderId: "user-dev", senderName: "Denzel", kind: "text", body: "Question?", parentId: null, createdAt: NOW },
          ],
        },
      };
    }
    if (url === "/api/conversations/c1/messages" && method === "POST") {
      postCall = call;
      return {
        status: 200,
        body: { id: "m2", conversationId: "c1", senderId: "user-owner", senderName: "Chifundo", kind: "text", body: "Answer", parentId: "m1", createdAt: NOW },
      };
    }
    if (url.startsWith("/api/attachments?")) return { status: 200, body: { attachments: [] } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations/c1", () => app.document.getElementById("cvMessages") && app.document.getElementById("cvMessages").textContent.includes("Question?"), "conversation");
  assert.match(app.document.getElementById("cdRoot").textContent, /Replies quote the message they answer\./);

  app.document.querySelector('[data-action="message-reply"][data-message-id="m1"]').click();
  await waitFor(() => app.document.querySelector(".nd-reply-banner"), "reply banner");
  assert.match(app.document.querySelector(".nd-reply-banner").textContent, /Replying to Denzel/);
  app.document.querySelector('[data-action="message-reply-cancel"]').click();
  await waitFor(() => !app.document.querySelector(".nd-reply-banner"), "reply cancelled");

  app.document.querySelector('[data-action="message-reply"][data-message-id="m1"]').click();
  await waitFor(() => app.document.querySelector(".nd-reply-banner"), "reply banner again");
  app.document.getElementById("cvMsgBody").value = "Answer";
  app.submit(app.document.querySelector('[data-form="message-send"]'));
  await waitFor(() => postCall, "reply POST");
  assert.equal(postCall.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(postCall.body), { body: "Answer", parentId: "m1" });
  await waitFor(() => app.document.querySelectorAll(".nd-msg").length === 2, "reply rendered");
  const quote = app.document.querySelector('.nd-msg[data-message-id="m2"] .nd-msg-reply');
  assert.ok(quote);
  assert.match(quote.textContent, /Denzel/);
  assert.match(quote.textContent, /Question\?/);
  assert.equal(app.document.querySelector(".nd-reply-banner"), null);
});


test("Copilot shows provider metadata from the response", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/projects") return { status: 200, body: { projects: [baseProject()] } };
    if (url === "/api/conversations") return { status: 200, body: { conversations: [] } };
    if (url === "/api/copilot/ask" && method === "POST") {
      return {
        status: 200,
        body: {
          answer: "Nexus Copilot is a read-only assistant in this release. No external AI provider is configured, so no generated answer is produced.",
          sources: [{ type: "project", id: "proj-1", name: "Alpha", decisions: 0, feedback: 0, handoffs: 0 }],
          contextCount: 0,
          provider: "unconfigured",
          configured: false,
          readOnly: true,
        },
      };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations", () => app.document.getElementById("cpQuestion"), "conversations");
  app.document.getElementById("cpQuestion").value = "Hello?";
  app.submit(app.document.querySelector('[data-form="copilot-ask"]'));
  await waitFor(() => !app.document.getElementById("cpResponse").hidden && /Provider: unconfigured/.test(app.document.getElementById("cpResponse").textContent), "provider metadata");
  const text = app.document.getElementById("cpResponse").textContent;
  assert.match(text, /no external AI provider connected/);
  assert.match(text, /read-only: yes/);
});

test("authorised viewer sees active preview without End preview button when canRevoke is false", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/previews/servers") return { status: 200, body: { servers: [] } };
    if (url === "/api/previews") {
      return {
        status: 200,
        body: {
          previews: [
            {
              id: "pv-shared",
              status: "active",
              projectName: "SharedSite",
              port: 3500,
              deviceName: "Chifundo's workstation",
              registeredServerId: "srv-shared",
              publisherConnected: true,
              canRevoke: false,
              createdAt: NOW,
              expiresAt: NOW,
              lastActivityAt: NOW,
              revokedAt: null,
            },
          ],
        },
      };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/previews", () => app.document.getElementById("pvRoot").textContent.includes("SharedSite"), "previews");
  assert.equal(app.document.querySelector('[data-action="preview-end"]'), null);
});

test("server registration form exposes optional project selector and posts projectId", async (t) => {
  let postedBody = null;
  const servers = [
    { id: "srv-legacy", projectId: null, projectName: "Legacy Site", port: 4173, startPath: "/", deviceId: "dev-owner", deviceName: "Chifundo's workstation", createdAt: NOW },
  ];
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/previews/servers" && method === "GET") {
      return {
        status: 200,
        body: { servers },
      };
    }
    if (url === "/api/previews/servers" && method === "POST") {
      postedBody = JSON.parse(call.body);
      const created = Object.assign({ id: "srv-new", deviceName: "Chifundo's workstation", createdAt: NOW }, postedBody);
      servers.push(created);
      return { status: 201, body: created };
    }
    if (url === "/api/previews" && method === "GET") return { status: 200, body: { previews: [] } };
    if (url === "/api/projects" && method === "GET") {
      return { status: 200, body: { projects: [baseProject({ id: "proj-1", name: "Alpha" })] } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/previews", () => app.document.getElementById("pvServerProject"), "previews");

  const select = app.document.getElementById("pvServerProject");
  assert.ok(select.textContent.includes("No project"));
  assert.ok(select.textContent.includes("Alpha"));
  app.document.getElementById("pvServerName").value = "Alpha Dev";
  app.document.getElementById("pvServerPort").value = "3005";
  select.value = "proj-1";
  app.submit(app.document.querySelector('[data-form="preview-register"]'));
  await waitFor(() => postedBody, "register server POST");
  assert.equal(postedBody.projectName, "Alpha Dev");
  assert.equal(postedBody.port, 3005);
  assert.equal(postedBody.projectId, "proj-1");
  await waitFor(
    () => app.document.getElementById("pvRoot").textContent.includes("Alpha Dev"),
    "registered server list refresh"
  );
});
