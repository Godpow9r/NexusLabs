// Conversations, messages, visibility, attachment listing and upload validation.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bootDashboard, waitFor, baseProject, CSRF, NOW } from "./hub-helpers.mjs";

const MEMBERS = {
  members: [
    { id: "user-owner", displayName: "Chifundo", email: "chifundo@nexuslabs.test", role: "owner" },
    { id: "user-dev", displayName: "Denzel", email: "denzel@nexuslabs.test", role: "developer" },
  ],
};

const SHARED = {
  id: "c1",
  title: "Shared chat",
  visibility: "shared",
  createdBy: "user-owner",
  projectId: "proj-1",
  createdAt: NOW,
  memberIds: ["user-owner", "user-dev"],
  members: [
    { id: "user-owner", displayName: "Chifundo" },
    { id: "user-dev", displayName: "Denzel" },
  ],
  messageCount: 1,
};

test("conversation list renders API data and private creation omits members", async (t) => {
  let posted = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects") return { status: 200, body: { projects: [baseProject()] } };
    if (url === "/api/conversations" && method === "GET") {
      return { status: 200, body: { conversations: [SHARED] } };
    }
    if (url === "/api/conversations" && method === "POST") {
      posted = call;
      return {
        status: 201,
        body: { id: "c-new", title: "Secret", visibility: "private", projectId: "proj-1", memberIds: ["user-owner"], members: [{ id: "user-owner", displayName: "Chifundo" }], createdAt: NOW },
      };
    }
    if (url === "/api/conversations/c-new") {
      return {
        status: 200,
        body: { id: "c-new", title: "Secret", visibility: "private", projectId: "proj-1", members: [{ id: "user-owner", displayName: "Chifundo" }], memberIds: ["user-owner"], createdAt: NOW },
      };
    }
    if (url === "/api/conversations/c-new/messages") return { status: 200, body: { messages: [] } };
    if (url.startsWith("/api/attachments?")) return { status: 200, body: { attachments: [] } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations", () => app.document.getElementById("cvRoot").textContent.includes("Shared chat"), "conversation list");

  assert.match(app.document.getElementById("cvList").textContent, /Shared chat/);
  assert.match(app.document.getElementById("cvList").textContent, /Shared/);

  app.document.querySelector('[data-action="open-conversation-dialog"]').click();
  await waitFor(() => app.document.getElementById("cvParticipants").textContent.includes("Denzel"), "dialog participants");
  app.document.getElementById("cvTitle").value = "Secret";
  const visibility = app.document.getElementById("cvVisibility");
  visibility.value = "private";
  visibility.dispatchEvent(new app.window.Event("change", { bubbles: true }));
  assert.equal(app.document.getElementById("cvParticipantsField").hidden, true);
  assert.equal(app.document.getElementById("cvPrivateNote").hidden, false);
  app.document.getElementById("cvProject").value = "proj-1";

  app.submit(app.document.getElementById("cvCreateForm"));
  await waitFor(() => posted, "conversation POST");
  assert.equal(posted.headers["X-CSRF-Token"], CSRF);
  const body = JSON.parse(posted.body);
  assert.deepEqual(body, { title: "Secret", visibility: "private", projectId: "proj-1" });
  assert.ok(!("members" in body));
  await waitFor(() => app.document.getElementById("cdRoot").textContent.includes("Secret"), "new conversation rendered");
});

test("a private conversation with a members list shows the API 400 error", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects") return { status: 200, body: { projects: [] } };
    if (url === "/api/conversations" && method === "GET") return { status: 200, body: { conversations: [] } };
    if (url === "/api/conversations" && method === "POST") {
      return { status: 400, body: { detail: "Private conversations have no extra members." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations", () => app.document.querySelector('[data-action="open-conversation-dialog"]'), "conversations");
  app.document.querySelector('[data-action="open-conversation-dialog"]').click();
  await waitFor(() => app.document.getElementById("cvParticipants").textContent.includes("Denzel"), "dialog");
  app.document.getElementById("cvTitle").value = "Bad";
  app.document.getElementById("cvVisibility").value = "private";
  app.submit(app.document.getElementById("cvCreateForm"));
  await waitFor(() => !app.document.getElementById("cvCreateError").hidden, "inline error");
  assert.match(app.document.getElementById("cvCreateError").textContent, /Private conversations have no extra members\./);
});

test("conversation shows messages and sends a message with CSRF", async (t) => {
  let sent = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/conversations/c1") return { status: 200, body: SHARED };
    if (url === "/api/conversations/c1/messages" && method === "GET") {
      return {
        status: 200,
        body: { messages: [{ id: "m1", conversationId: "c1", senderId: "user-dev", senderName: "Denzel", kind: "text", body: "Hello from Denzel", createdAt: NOW }] },
      };
    }
    if (url === "/api/conversations/c1/messages" && method === "POST") {
      sent = call;
      return {
        status: 200,
        body: { id: "m2", conversationId: "c1", senderId: "user-owner", senderName: "Chifundo", kind: "text", body: "Reply from Chifundo", createdAt: NOW },
      };
    }
    if (url.startsWith("/api/attachments?")) return { status: 200, body: { attachments: [] } };
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations/c1", () => app.document.getElementById("cvMessages") && app.document.getElementById("cvMessages").textContent.includes("Hello from Denzel"), "messages");

  const message = app.document.querySelector(".nd-msg");
  assert.match(message.textContent, /Denzel/);
  assert.match(message.textContent, /Hello from Denzel/);
  assert.ok(message.querySelector("time").getAttribute("datetime"));

  app.document.getElementById("cvMsgBody").value = "Reply from Chifundo";
  app.submit(app.document.querySelector('[data-form="message-send"]'));
  await waitFor(() => sent, "message POST");
  assert.equal(sent.headers["X-CSRF-Token"], CSRF);
  assert.deepEqual(JSON.parse(sent.body), { body: "Reply from Chifundo" });
  await waitFor(() => app.document.getElementById("cvMessages").textContent.includes("Reply from Chifundo"), "message rendered");
  assert.equal(app.document.querySelectorAll(".nd-msg").length, 2);
});

test("an inaccessible conversation shows the 403 error", async (t) => {
  const app = bootDashboard((method, url) => {
    if (url === "/api/conversations/c2") {
      return { status: 403, body: { detail: "You do not have access to this conversation." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations/c2", () => /You do not have access to this conversation/.test(app.document.getElementById("cdRoot").textContent), "403 state");
});

test("project files list downloads and reject invalid uploads before sending", async (t) => {
  const uploads = [];
  let fileGets = 0;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/workspace/members") return { status: 200, body: MEMBERS };
    if (url === "/api/projects/proj-1") return { status: 200, body: baseProject() };
    if (url === "/api/attachments?projectId=proj-1" && method === "GET") {
      fileGets += 1;
      return {
        status: 200,
        body: {
          attachments: [
            {
              id: "a1",
              filename: "design.png",
              mimeType: "image/png",
              size: 2048,
              storageUrl: "/api/attachments/a1/download",
              uploadedByName: "Chifundo",
              createdAt: NOW,
            },
          ],
        },
      };
    }
    if (url === "/api/attachments?projectId=proj-1" && method === "POST") {
      uploads.push(call);
      return {
        status: 200,
        body: { id: "a2", filename: "notes.txt", mimeType: "text/plain", size: 5, storageUrl: "/api/attachments/a2/download", projectId: "proj-1" },
      };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/projects/proj-1", () => app.document.querySelector('[data-tab="files"]'), "project");
  app.document.querySelector('[data-tab="files"]').click();
  await waitFor(() => app.document.getElementById("pdTab").textContent.includes("design.png"), "files tab");

  const filesText = app.document.getElementById("pdTab").textContent;
  assert.ok(!filesText.includes("storage_key"));
  assert.ok(!filesText.includes("uploads/"));
  const preview = app.document.querySelector(".nd-file-thumb img");
  assert.ok(preview);
  assert.equal(preview.getAttribute("src"), "/api/attachments/a1/download");
  const download = app.document.querySelector('.nd-file-actions a[download]');
  assert.equal(download.getAttribute("href"), "/api/attachments/a1/download");

  const form = app.document.querySelector('[data-form="file-upload-project"]');
  const input = form.querySelector('input[type="file"]');
  const attach = (file) => Object.defineProperty(input, "files", { value: [file], configurable: true });

  // Oversize file is rejected before any request.
  attach(new app.window.File([Buffer.alloc(5 * 1024 * 1024 + 1)], "big.txt", { type: "text/plain" }));
  app.submit(form);
  await waitFor(() => /File is too large/.test(app.document.getElementById("ndToasts").textContent), "size error");
  assert.equal(uploads.length, 0);

  // Disallowed MIME type is rejected before any request.
  attach(new app.window.File(["MZ"], "evil.exe", { type: "application/x-msdownload" }));
  app.submit(form);
  await waitFor(() => /File type not allowed/.test(app.document.getElementById("ndToasts").textContent), "type error");
  assert.equal(uploads.length, 0);

  // Valid text file uploads as multipart with CSRF.
  attach(new app.window.File(["hello"], "notes.txt", { type: "text/plain" }));
  app.submit(form);
  await waitFor(() => uploads.length === 1, "upload request");
  assert.equal(uploads[0].headers["X-CSRF-Token"], CSRF);
  assert.equal(uploads[0].headers["Content-Type"], undefined);
  assert.ok(uploads[0].body instanceof app.window.FormData);
  assert.equal(uploads[0].body.get("file").name, "notes.txt");
  await waitFor(() => fileGets >= 2 && /design\.png/.test(app.document.getElementById("pdTab").textContent), "files reloaded");
});

test("a server 413 on a message attachment keeps the message and shows the error", async (t) => {
  let attachmentUpload = null;
  const app = bootDashboard((method, url, call) => {
    if (url === "/api/conversations/c1") return { status: 200, body: SHARED };
    if (url === "/api/conversations/c1/messages" && method === "GET") return { status: 200, body: { messages: [] } };
    if (url === "/api/conversations/c1/messages" && method === "POST") {
      return { status: 200, body: { id: "m9", conversationId: "c1", senderId: "user-owner", senderName: "Chifundo", body: "hi", createdAt: NOW } };
    }
    if (url === "/api/attachments?conversationId=c1") return { status: 200, body: { attachments: [] } };
    if (url === "/api/attachments?messageId=m9" && method === "POST") {
      attachmentUpload = call;
      return { status: 413, body: { detail: "File is too large." } };
    }
    return null;
  });
  t.after(() => app.window.close());
  await app.ready();
  await app.open("#/conversations/c1", () => app.document.getElementById("cvMsgBody"), "conversation");
  app.document.getElementById("cvMsgBody").value = "hi";
  const fileInput = app.document.getElementById("cvMsgFile");
  Object.defineProperty(fileInput, "files", {
    value: [new app.window.File(["hello"], "notes.txt", { type: "text/plain" })],
    configurable: true,
  });
  app.submit(app.document.querySelector('[data-form="message-send"]'));
  await waitFor(() => attachmentUpload, "attachment upload attempt");
  await waitFor(() => app.document.getElementById("cvMessages").textContent.includes("hi"), "message kept");
  await waitFor(() => /File is too large\./.test(app.document.getElementById("cvComposerError").textContent), "413 error shown");
  assert.equal(attachmentUpload.headers["X-CSRF-Token"], CSRF);
});
