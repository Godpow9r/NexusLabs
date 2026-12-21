/* ==========================================================================
   Our Space — workspace behaviour
   A private workspace for Chifundo and Denzel.
   The API enforces authentication, roles and device rules. This file renders
   state and sends requests; it never decides access by itself.
   ========================================================================== */

(function () {
  "use strict";

  var API = window.NexusAPI;
  var esc = API.esc;

  var VIEWS = ["overview", "projects", "project", "conversations", "conversation", "shared", "activity", "search", "settings", "devices", "device"];
  var META = {
    overview: ["Our Space", "What we're working on together"],
    projects: ["Projects", "Everything we're building, in one place"],
    project: ["Project", "Work, conversations and decisions"],
    conversations: ["Chat", "Where we talk things through"],
    conversation: ["Chat", "Messages and shared files"],
    shared: ["Shared Work", "Previews, files and work we've passed to each other"],
    activity: ["Activity", "What we've been working on together"],
    search: ["Search", "Find anything across our workspace"],
    settings: ["Settings", "Account, us two and computers"],
    devices: ["Computers", "Computers that help us share previews"],
    device: ["Computer", "Connection details and view-only access"]
  };
  var CAPS = {
    deviceIdentity: ["Device identity and heartbeat", "available", "Registration, approval, last seen"],
    localApprovalRecords: ["View-only approval records", "available", "Local decision stored; no stream"],
    screenStreaming: ["Screen streaming", "planned", "Not implemented"],
    previewTransport: ["Live preview sharing", "available", "Phase 1 implemented"],
    projects: ["Project workspaces", "available", "Projects, conversations and handoffs"],
    feedback: ["Project feedback", "available", "Feedback linked to a project"],
    conversations: ["Conversations and files", "available", "Private and shared conversations"],
    copilot: ["Nexus Copilot", "planned", "Read-only local responder; no external AI provider"]
  };
  var PERMISSIONS = [
    { key: "screenView", label: "Screen viewing", allowed: function (v) { return v === "requires_local_approval"; },
      note: function (v) { return v === "requires_local_approval" ? "Approved on the computer for each request" : "Not granted"; } },
    { key: "remoteMouse", label: "Remote mouse control", allowed: function () { return false; }, note: function () { return "Never granted"; } },
    { key: "remoteKeyboard", label: "Remote keyboard control", allowed: function () { return false; }, note: function () { return "Never granted"; } },
    { key: "fileAccess", label: "File access", allowed: function () { return false; }, note: function () { return "Never granted"; } },
    { key: "commandExecution", label: "Command execution", allowed: function () { return false; }, note: function () { return "Never granted"; } },
    { key: "previewSharing", label: "Preview sharing", allowed: function (v) { return v === "available" || v === "planned"; }, note: function (v) { return v === "available" || v === "planned" ? "Share a local preview through Nexus Link" : "Not available"; } },
    { key: "credentialRevocable", label: "Credential revocation", allowed: function (v) { return v === true; }, note: function () { return "Owner can revoke access immediately"; } }
  ];

  var state = {
    me: null,
    overview: null,
    overviewExtras: false,
    devices: [],
    detail: null,
    deviceId: null,
    onlineWindow: 90,
    view: "overview",
    booted: false,
    sessionExpiresAt: null,
    members: [],
    projects: [],
    projectId: null,
    project: null,
    projectTab: "overview",
    projectTabData: {},
    conversations: [],
    conversationId: null,
    conversation: null,
    conversationMessages: [],
    conversationAttachments: [],
    messageAttachments: {},
    replyTo: null,
    servers: [],
    previews: [],
    shared: null,
    activity: null,
    sharedRequest: 0,
    activityRequest: 0,
    previewLinks: {},
    searchQuery: "",
    searchResults: null,
    searchError: null
  };

  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }

  function roleLabel(role) {
    if (role === "owner") return "Workspace owner";
    if (role === "developer") return "Developer";
    return role || "Unknown";
  }

  function initials(name) {
    return String(name || "?")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(function (part) { return part.charAt(0).toUpperCase(); })
      .join("");
  }

  function relative(iso) {
    if (!iso) return "Never";
    var then = new Date(iso).getTime();
    if (isNaN(then)) return "Unknown";
    var seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (seconds < 15) return "Just now";
    if (seconds < 90) return seconds + " seconds ago";
    var minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
    var hours = Math.round(minutes / 60);
    if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
    var days = Math.round(hours / 24);
    if (days < 30) return days + (days === 1 ? " day ago" : " days ago");
    return new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  function dateTime(iso) {
    if (!iso) return "—";
    var value = new Date(iso);
    if (isNaN(value.getTime())) return "Unknown";
    return value.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  function timeOnly(iso) {
    var value = new Date(iso);
    if (isNaN(value.getTime())) return "an unknown time";
    return value.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function dlRow(label, valueHtml, mono) {
    return "<div><dt>" + esc(label) + "</dt><dd" + (mono ? ' class="nd-mono"' : "") + ">" + valueHtml + "</dd></div>";
  }

  function statusTag(label, stateName) {
    return '<span class="status-tag" data-state="' + esc(stateName) + '">' + esc(label) + "</span>";
  }

  function show(element, visible) {
    if (!element) return;
    element.hidden = !visible;
  }

  function toast(message, kind) {
    var host = $("#ndToasts");
    if (!host) return;
    var node = document.createElement("div");
    node.className = "nd-toast";
    node.setAttribute("data-kind", kind || "success");
    node.setAttribute("role", "status");
    node.textContent = message;
    host.appendChild(node);
    window.setTimeout(function () {
      node.remove();
    }, 5200);
  }

  function setApiStatus(status, label) {
    var pill = $("#ndApiStatus");
    if (!pill) return;
    pill.setAttribute("data-state", status);
    pill.textContent = label;
  }

  function showAlert(message) {
    var box = $("#ndAlert");
    if (!box) return;
    $("#ndAlertText").innerHTML = message;
    box.hidden = false;
  }

  function hideAlert() {
    var box = $("#ndAlert");
    if (box) box.hidden = true;
  }

  function goToLogin() {
    var next = window.location.pathname + window.location.hash;
    window.location.replace("/developers/login/?next=" + encodeURIComponent(next));
  }

  function handleError(error, fallback) {
    if (error && error.status === 401) {
      goToLogin();
      return;
    }
    if (error && error.offline) {
      setApiStatus("offline", "Workspace offline");
      showAlert(
        "<strong>The workspace can't reach the Nexus service right now.</strong> " +
        "Start the service, then retry. No data is shown from memory."
      );
      return;
    }
    toast((error && error.message) || fallback || "Something went wrong.", "error");
  }

  function skeleton(rows) {
    var count = rows || 3;
    var html = '<div class="nd-skeleton">';
    for (var i = 0; i < count; i += 1) html += "<span></span>";
    return html + "</div>";
  }

  function emptyState(title, copy) {
    return (
      '<div class="nd-empty">' +
        '<span class="nd-empty-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M3 8.5h18M9 21h6M12 17v4"/></svg></span>' +
        "<strong>" + esc(title) + "</strong><p>" + esc(copy) + "</p>" +
      "</div>"
    );
  }

  /* ---------------------------------------------------------------- routing */
  function showView(view, options) {
    options = options || {};
    if (VIEWS.indexOf(view) === -1) view = "overview";
    state.view = view;

    $$(".nd-view").forEach(function (section) {
      section.hidden = section.getAttribute("data-view") !== view;
    });

    var meta = META[view] || META.overview;
    $("#ndTitle").textContent = meta[0];
    $("#ndSubtitle").textContent = meta[1];
    document.title = meta[0] + " — Nexus Labs";

    $$(".nd-side [data-route]").forEach(function (link) {
      var route = link.getAttribute("data-route");
      var inMainNav = !!link.closest(".nd-nav");
      var active = inMainNav
        ? (route === view ||
          (view === "device" && route === "devices") ||
          (view === "project" && route === "projects") ||
          (view === "conversation" && route === "conversations"))
        : (route === "settings" && (view === "settings" || view === "devices" || view === "device"));
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    var searchLink = $(".nd-top-search");
    if (searchLink) {
      if (view === "search") searchLink.setAttribute("aria-current", "page");
      else searchLink.removeAttribute("aria-current");
    }

    if (options.focus !== false && state.booted) {
      $("#ndTitle").focus({ preventScroll: true });
    }
    closeMenu();
  }

  function route() {
    if (!state.booted) return;
    var raw = window.location.hash.replace(/^#\/?/, "");
    var parts = raw.split("/").filter(Boolean);
    var name = parts[0] || "overview";

    // Older Shared Work links used #/previews. They open the same page.
    if (name === "previews") name = "shared";

    if (name === "devices" && parts[1]) {
      openDevice(parts[1]);
      return;
    }
    if (name === "projects" && parts[1]) {
      openProject(decodeURIComponent(parts[1]), parts[2] ? decodeURIComponent(parts[2]) : "");
      return;
    }
    if (name === "conversations" && parts[1]) {
      openConversation(decodeURIComponent(parts[1]));
      return;
    }
    if (name === "device" || name === "project" || name === "conversation") name = "overview";
    if (VIEWS.indexOf(name) === -1) name = "overview";

    showView(name);
    if (name === "overview") {
      if (state.overview) renderOverview();
      loadOverviewExtras();
    }
    if (name === "devices") {
      renderDevices();
      refreshDevices().catch(function (error) {
        handleError(error, "Could not load computers.");
      });
    }
    if (name === "settings") loadSettings();
    if (name === "shared") loadPreviews();
    if (name === "activity") loadActivity();
    if (name === "projects") loadProjects();
    if (name === "conversations") loadConversationsView();
    if (name === "search") renderSearchView();
  }

  /* ------------------------------------------------------------------ render */
  function deviceStatusInfo(device) {
    if (device.status === "approved") return ["Approved", "online"];
    if (device.status === "revoked") return ["Access removed", "revoked"];
    if (!device.credential || !device.credential.issued) return ["Not set up yet", "unregistered"];
    return ["Waiting for approval", "awaiting_approval"];
  }

  function peopleHtml(members, max) {
    var list = members || [];
    if (!list.length) return "";
    var limit = max || 4;
    var names = list.map(function (m) { return m.displayName || m.name || "Unknown"; });
    return '<div class="nd-people">' +
      list.slice(0, limit).map(function (m) {
        return '<span class="nd-avatar nd-avatar-sm" aria-hidden="true" title="' + esc(m.displayName || m.name || "") + '">' + esc(initials(m.displayName || m.name)) + "</span>";
      }).join("") +
      '<span class="nd-people-copy">' + esc(names.slice(0, 2).join(", ")) + (names.length > 2 ? " +" + (names.length - 2) : "") + "</span>" +
    "</div>";
  }

  function homeProjectHtml(project) {
    var status = projectStatus(project.status);
    return '<article class="nd-home-item">' +
      '<div class="nd-home-item-top"><h3><a href="#/projects/' + esc(project.id) + '">' + esc(project.name) + "</a></h3>" +
        '<span class="nd-chip" data-state="' + status[1] + '">' + esc(status[0]) + "</span></div>" +
      '<p class="nd-home-item-desc">' + esc(project.description || project.vision || "No description yet.") + "</p>" +
      progressHtml(project) +
      '<div class="nd-home-item-foot">' + peopleHtml(project.members, 3) +
        '<a class="nd-btn nd-btn-quiet nd-btn-sm" href="#/projects/' + esc(project.id) + '">Open project</a>' +
      "</div>" +
    "</article>";
  }

  function overviewAttentionItems() {
    var items = [];
    (state.devices || []).forEach(function (device) {
      if (device.status !== "pending") return;
      if (device.credential && device.credential.issued) {
        items.push({
          tone: "amber",
          title: device.displayName + " is waiting for approval",
          body: "Approve it so Nexus Link can use this computer.",
          href: "#/devices/" + encodeURIComponent(device.id),
          cta: "Review computer"
        });
      } else {
        items.push({
          tone: "amber",
          title: "Finish setting up " + device.displayName,
          body: "Enter its one-time code in Nexus Link on that computer.",
          href: "#/devices/" + encodeURIComponent(device.id),
          cta: "View setup"
        });
      }
    });
    (state.previews || []).forEach(function (preview) {
      if (preview.status !== "active" || preview.publisherConnected) return;
      items.push({
        tone: "amber",
        title: "Waiting for Nexus Link",
        body: preview.projectName + " preview needs " + (preview.deviceName || "its computer") + " to connect.",
        href: "#/shared",
        cta: "Open Shared Work"
      });
    });
    var hasOwnApproved = (state.devices || []).some(function (device) {
      if (!state.me) return false;
      return device.ownerId === state.me.id &&
        device.status === "approved" && device.credential && device.credential.issued;
    });
    var hasPending = (state.devices || []).some(function (device) { return device.status === "pending"; });
    if (!hasOwnApproved && !hasPending) {
      items.push({
        tone: "green",
        title: "Connect this computer",
        body: "You'll need a connected computer to share live previews.",
        action: "open-enroll-dialog",
        cta: "Connect this computer"
      });
    }
    return items;
  }

  var overviewExtrasRequest = 0;

  function greetingForNow() {
    var hour = new Date().getHours();
    if (hour < 12) return "Good morning";
    if (hour < 18) return "Good afternoon";
    return "Good evening";
  }

  function teammateName() {
    var other = (state.members || []).filter(function (member) {
      return state.me && member.id !== state.me.id && member.displayName;
    })[0];
    if (other) return String(other.displayName).split(/\s+/)[0];
    var fromOverview = (state.overview && state.overview.members) || [];
    var match = fromOverview.filter(function (member) {
      return state.me && member.id !== state.me.id && member.displayName;
    })[0];
    return match ? String(match.displayName).split(/\s+/)[0] : "your teammate";
  }

  function sidebarForLabel() {
    var names = ((state.overview && state.overview.members) || [])
      .map(function (member) { return member.displayName; })
      .filter(Boolean);
    if (names.length === 2) return names[0] + " & " + names[1];
    if (names.length > 2) return names.slice(0, 2).join(" & ") + " +" + (names.length - 2);
    if (state.me && state.me.displayName) return "Just " + String(state.me.displayName).split(/\s+/)[0];
    return "Our workspace";
  }

  /* Turn activity records into plain-language sentences. No internal IDs or roles. */
  function activityLine(item) {
    var me = state.me || {};
    var mine = !!(item.actorId && me.id && item.actorId === me.id);
    var who = mine ? "You" : (item.actorName || "Someone");
    var project = item.projectName || "";
    var projectHref = item.projectId ? "#/projects/" + encodeURIComponent(item.projectId) : "";
    var detail = item.detail || "";
    var tag = "Update";
    var title = "";
    var href = "";

    if (item.kind === "message") {
      tag = "Chat";
      title = who + " sent a message" + (item.conversationTitle ? " in “" + item.conversationTitle + "”" : "");
      href = item.conversationId ? "#/conversations/" + encodeURIComponent(item.conversationId) : "";
    } else if (item.kind === "conversation") {
      tag = "Chat";
      title = who + " started a chat" + (item.title ? " “" + item.title + "”" : "");
      detail = project ? "In " + project : detail;
      href = item.conversationId ? "#/conversations/" + encodeURIComponent(item.conversationId) : "";
    } else if (item.kind === "handoff") {
      tag = "Passing work";
      title = who + " passed “" + (item.title || "work") + "”" + (project ? " in " + project : "");
      detail = mine ? "Waiting for " + teammateName() + " to pick it up." : "Waiting to be picked up.";
      href = projectHref ? projectHref + "/handoffs" : "";
    } else if (item.kind === "handoff_received") {
      tag = "Passing work";
      title = "“" + (item.title || "Work") + "” was picked up";
      detail = project ? "In " + project : detail;
      href = projectHref ? projectHref + "/handoffs" : "";
    } else if (item.kind === "handoff_completed") {
      tag = "Passing work";
      title = "“" + (item.title || "Work") + "” is complete";
      detail = project ? "In " + project : detail;
      href = projectHref ? projectHref + "/handoffs" : "";
    } else if (item.kind === "feedback") {
      tag = "Feedback";
      title = who + " left feedback" + (project ? " on " + project : "");
      href = projectHref ? projectHref + "/feedback" : "";
    } else if (item.kind === "decision") {
      tag = "Decision";
      title = who + " recorded " + (item.title ? "“" + item.title + "”" : "a decision");
      detail = detail || (project ? "In " + project : "");
      href = projectHref ? projectHref + "/decisions" : "";
    } else if (item.kind === "preview") {
      tag = "Preview";
      title = who + " shared a preview" + (project ? " of " + project : "");
      detail = "Open it from Shared Work while the computer is connected.";
      href = "#/shared";
    } else if (item.kind === "preview_ended") {
      tag = "Preview";
      title = (project ? project + " preview ended" : "A preview ended");
      detail = "Sharing has stopped.";
      href = "#/shared";
    } else {
      title = who + " updated the workspace";
    }
    return { title: title, detail: detail, href: href, tag: tag };
  }

  function sharedWaitCopy(item) {
    var me = state.me || {};
    var other = teammateName();
    var mine = !!(item.authorId && me.id && item.authorId === me.id);
    if (mine) {
      return {
        title: "You passed “" + (item.title || "work") + "” to " + other,
        detail: (item.projectName ? item.projectName + " · " : "") +
          (item.status === "received" ? other + " has picked it up" : "Waiting to be picked up")
      };
    }
    var from = String(item.authorName || other).split(/\s+/)[0];
    return {
      title: from + " passed “" + (item.title || "work") + "” to you",
      detail: (item.projectName ? item.projectName + " · " : "") +
        (item.status === "received" ? "You've received it — complete it when it's done" : "Waiting for you")
    };
  }

  function renderOverview() {
    var host = document.getElementById("ovRoot");
    if (!host) return;
    var data = state.overview;
    if (!data) return;

    state.onlineWindow = data.onlineWindowSeconds || state.onlineWindow || 90;
    var windowEl = document.getElementById("ndOnlineWindow");
    if (windowEl) windowEl.textContent = state.onlineWindow;
    var foot = document.getElementById("ndFootTime");
    if (foot) foot.textContent = "Updated " + timeOnly(data.serverTime);

    if (!state.overviewExtras) {
      host.innerHTML =
        '<section class="nd-card nd-home-intro"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>' +
        '<div class="nd-home-grid">' +
          '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span><span></span></div></section>' +
          '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>' +
        "</div>";
      return;
    }

    var viewerName = (data.viewer && data.viewer.displayName) || (state.me && state.me.displayName) || "there";
    var firstName = String(viewerName).split(/\s+/)[0] || "there";
    var other = teammateName();

    var projects = (state.projects || []).slice().sort(function (a, b) {
      var aActive = a.status === "active" ? 0 : 1;
      var bActive = b.status === "active" ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });
    var working = projects.slice(0, 2);
    var projectHtml = working.length
      ? working.map(homeProjectHtml).join("")
      : '<div class="nd-empty nd-empty-compact"><strong>No projects yet</strong><p>Start a project to keep chats, files, previews and decisions together.</p><button class="nd-btn" type="button" data-action="open-project-dialog">Start a project</button></div>';

    var attention = overviewAttentionItems();
    var attentionHtml = attention.length
      ? '<ul class="nd-attention-list">' + attention.map(function (item) {
          var action = item.href
            ? '<a class="nd-btn nd-btn-quiet nd-btn-sm" href="' + esc(item.href) + '">' + esc(item.cta) + "</a>"
            : '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="' + esc(item.action) + '">' + esc(item.cta) + "</button>";
          return '<li class="nd-attention-item" data-tone="' + esc(item.tone) + '">' +
            '<span class="nd-attention-dot" aria-hidden="true"></span>' +
            '<div class="nd-attention-copy"><strong>' + esc(item.title) + "</strong><span>" + esc(item.body) + "</span></div>" +
            action +
          "</li>";
        }).join("") + "</ul>"
      : '<div class="nd-all-clear"><span class="nd-all-clear-ico" aria-hidden="true">✓</span><div><strong>You\'re all set</strong><p>Nothing needs your attention right now.</p></div></div>';

    var waiting = ((state.shared && state.shared.workWaiting) || []).slice(0, 4);
    var waitingHtml = waiting.length
      ? '<ul class="nd-home-list">' + waiting.map(function (item) {
          var copy = sharedWaitCopy(item);
          var href = "#/projects/" + encodeURIComponent(item.projectId) + "/handoffs";
          return '<li><a class="nd-home-link" href="' + esc(href) + '" data-shared-waiting="' + esc(item.id) + '">' +
            '<span class="nd-home-link-copy"><strong>' + esc(copy.title) + "</strong><span>" + esc(copy.detail) + "</span></span>" +
            '<span class="nd-chip" data-state="' + (item.status === "received" ? "online" : "awaiting_approval") + '">' +
              (item.status === "received" ? "Received" : "Waiting") + "</span>" +
          "</a></li>";
        }).join("") + "</ul>"
      : '<div class="nd-empty nd-empty-compact"><strong>Nothing passed between you</strong><p>When one of you passes work to the other, it shows up here.</p></div>';

    var activePreviews = (state.previews || []).filter(function (p) { return p.status === "active"; }).slice(0, 3);
    var previewHtml = activePreviews.length
      ? '<ul class="nd-home-list">' + activePreviews.map(function (p) {
          var ready = !!p.publisherConnected;
          return '<li><a class="nd-home-link" href="#/shared">' +
            '<span class="nd-home-link-copy"><strong>' + esc(p.projectName) + "</strong><span>" +
              esc(p.deviceName || "Unknown computer") + (ready ? " · Live now" : " · Waiting for Nexus Link") +
            "</span></span>" +
            '<span class="nd-chip" data-state="' + (ready ? "online" : "awaiting_approval") + '">' + (ready ? "Live" : "Waiting") + "</span>" +
          "</a></li>";
        }).join("") + "</ul>"
      : '<div class="nd-empty nd-empty-compact"><strong>No live previews right now</strong><p>Share a local site with ' + esc(other) + ' in a few clicks.</p></div>';

    var recentActivity = ((state.activity && state.activity.items) || []).slice(0, 4);
    var activityHtml = recentActivity.length
      ? '<ul class="nd-home-list nd-home-feed">' + recentActivity.map(function (item) {
          var line = activityLine(item);
          var copy = '<span class="nd-home-link-copy"><strong>' + esc(line.title) + "</strong><span>" +
            (line.detail ? esc(line.detail) + " · " : "") + esc(relative(item.at)) + "</span></span>";
          var body = '<span class="nd-feed-tag">' + esc(line.tag) + "</span>";
          return "<li>" + (line.href
            ? '<a class="nd-home-link" href="' + esc(line.href) + '">' + copy + body + "</a>"
            : '<div class="nd-home-link nd-home-link-static">' + copy + body + "</div>") + "</li>";
        }).join("") + "</ul>"
      : '<div class="nd-empty nd-empty-compact"><strong>It\'s quiet for now</strong><p>Messages, previews, feedback and passed work will appear here.</p></div>';

    var projectNames = {};
    projects.forEach(function (project) { projectNames[project.id] = project.name; });
    var conversations = (state.conversations || []).slice().sort(function (a, b) {
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    }).slice(0, 4);
    var conversationHtml = conversations.length
      ? '<ul class="nd-home-list">' + conversations.map(function (conv) {
          var meta = [];
          var members = (conv.members || []).map(function (m) { return m.displayName; }).filter(Boolean);
          if (members.length) meta.push(members.slice(0, 2).join(", ") + (members.length > 2 ? " +" + (members.length - 2) : ""));
          else if (conv.visibility === "private") meta.push("Only you");
          if (conv.projectId && projectNames[conv.projectId]) meta.push(projectNames[conv.projectId]);
          meta.push((conv.messageCount || 0) + (conv.messageCount === 1 ? " message" : " messages"));
          var visChip = conv.visibility === "private"
            ? '<span class="nd-chip" data-state="unavailable">Private</span>'
            : '<span class="nd-chip" data-state="online">Shared</span>';
          return '<li><a class="nd-home-link" href="#/conversations/' + esc(conv.id) + '">' +
            '<span class="nd-home-link-copy"><strong>' + esc(conv.title) + "</strong><span>" + esc(meta.join(" · ")) + "</span></span>" +
            visChip +
          "</a></li>";
        }).join("") + "</ul>"
      : '<div class="nd-empty nd-empty-compact"><strong>No chats yet</strong><p>Start a chat to share notes, files and decisions.</p></div>';

    host.innerHTML =
      '<section class="nd-card nd-home-intro">' +
        '<p class="nd-eyebrow nd-greeting">' + esc(greetingForNow()) + ", " + esc(firstName) + ".</p>" +
        "<h2>What we're working on.</h2>" +
        '<p class="nd-home-lead">Just the two of you: pick up where you left off, see what ' + esc(other) + ' has been up to, and share what\'s next.</p>' +
        '<div class="nd-hero-actions">' +
          '<button class="nd-btn" type="button" data-action="open-project-dialog">New project</button>' +
          '<a class="nd-btn nd-btn-quiet" href="#/shared">Share a preview</a>' +
          '<a class="nd-btn nd-btn-quiet" href="#/conversations">Open chat</a>' +
        "</div>" +
      "</section>" +
      '<div class="nd-home-grid">' +
        '<section class="nd-card nd-home-working">' +
          '<header class="nd-home-card-head"><div><h2>Continue working</h2><p>What we\'re building together.</p></div><a class="nd-home-more" href="#/projects">All projects</a></header>' +
          projectHtml +
        "</section>" +
        '<section class="nd-card nd-home-attention">' +
          '<header class="nd-home-card-head"><div><h2>Needs attention</h2><p>Things waiting on you.</p></div></header>' +
          attentionHtml +
        "</section>" +
      "</div>" +
      '<div class="nd-home-grid">' +
        '<section class="nd-card nd-home-shared">' +
          '<header class="nd-home-card-head"><div><h2>Between us</h2><p>Work we\'ve passed to each other and what\'s live right now.</p></div><a class="nd-home-more" href="#/shared">Shared Work</a></header>' +
          '<h3 class="nd-subhead">Waiting for you</h3>' + waitingHtml +
          '<h3 class="nd-subhead nd-home-subhead">Live previews</h3>' + previewHtml +
        "</section>" +
        '<section class="nd-card nd-home-happening">' +
          '<header class="nd-home-card-head"><div><h2>What\'s happening</h2><p>What ' + esc(other) + ' and you worked on lately.</p></div><a class="nd-home-more" href="#/activity">All activity</a></header>' +
          activityHtml +
        "</section>" +
      "</div>" +
      '<div class="nd-home-grid">' +
        '<section class="nd-card nd-home-chats">' +
          '<header class="nd-home-card-head"><div><h2>Recent chats</h2><p>Latest messages between you.</p></div>' +
            '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="open-conversation-dialog">New chat</button></header>' +
          conversationHtml +
        "</section>" +
        '<section class="nd-card nd-home-quiet">' +
          '<header class="nd-home-card-head"><div><h2>Share a preview</h2><p>Show ' + esc(other) + ' what you\'re building.</p></div></header>' +
          '<p class="nd-hint">Open Shared Work, pick the local site you want to show, and Nexus handles the rest. Only the site you choose is shared, and only while the computer is connected.</p>' +
          '<div class="nd-hero-actions nd-home-quiet-actions">' +
            '<a class="nd-btn" href="#/shared">Open Shared Work</a>' +
            '<a class="nd-btn nd-btn-quiet" href="#/activity">View activity</a>' +
          "</div>" +
        "</section>" +
      "</div>";
  }

  async function loadOverviewExtras() {
    if (!state.booted) return;
    var requestId = ++overviewExtrasRequest;
    var results = await Promise.allSettled([
      API.get("/api/projects"),
      API.get("/api/conversations"),
      API.get("/api/previews"),
      API.get("/api/previews/servers"),
      API.get("/api/workspace/shared"),
      API.get("/api/workspace/activity?limit=8")
    ]);
    if (requestId !== overviewExtrasRequest || state.view !== "overview") return;
    if (results[0].status === "fulfilled") state.projects = results[0].value.projects || [];
    if (results[1].status === "fulfilled") state.conversations = results[1].value.conversations || [];
    if (results[2].status === "fulfilled") state.previews = results[2].value.previews || [];
    if (results[3].status === "fulfilled") state.servers = results[3].value.servers || [];
    if (results[4].status === "fulfilled") state.shared = results[4].value || { workWaiting: [], files: [] };
    if (results[5].status === "fulfilled") state.activity = results[5].value || { items: [] };
    state.overviewExtras = true;
    renderOverview();
  }

  function deviceRow(device) {
    var status = deviceStatusInfo(device);
    var connection = device.connection || { state: "offline", label: "Not connected" };
    return (
      "<tr>" +
        '<td><a class="nd-device-name" href="#/devices/' + esc(device.id) + '">' + esc(device.displayName) + "</a>" +
          '<span class="nd-sub">' + esc(device.ownerName || "Unknown owner") +
            (device.platform ? " · " + esc(device.platform) : "") + "</span></td>" +
        '<td><span class="nd-chip" data-state="' + esc(connection.state) + '">' + esc(connection.label) + "</span></td>" +
        '<td><span class="nd-chip" data-state="' + esc(status[1]) + '">' + esc(status[0]) + "</span></td>" +
        "<td>" + esc(relative(device.lastSeenAt)) + "</td>" +
        '<td><a class="nd-row-link" href="#/devices/' + esc(device.id) + '">Open</a></td>' +
      "</tr>"
    );
  }

  function renderDevices() {
    var body = $("#ndDeviceRows");
    if (!body) return;
    if (!state.booted) return;
    if (!state.devices.length) {
      body.innerHTML = '<tr><td colspan="5">No computers yet. Use Connect this computer to add one.</td></tr>';
      return;
    }
    body.innerHTML = state.devices.map(deviceRow).join("");
  }

  async function refreshDevices() {
    var data = await API.get("/api/devices");
    state.devices = data.devices;
    state.onlineWindow = data.onlineWindowSeconds;
    var windowEl = $("#ndOnlineWindow");
    if (windowEl) windowEl.textContent = state.onlineWindow;
    renderDevices();
    if (state.overview && state.view === "overview") renderOverview();
    populateEnrollDevices();
    if (state.view === "settings") renderCredentials();
  }

  /* ------------------------------------------------------------ device detail */
  function renderPermissions(permissions) {
    $("#dvPerms").innerHTML = PERMISSIONS.map(function (perm) {
      var value = permissions ? permissions[perm.key] : undefined;
      var allowed = perm.allowed(value);
      return (
        '<li data-allowed="' + (allowed ? "yes" : "no") + '">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true">' +
            (allowed ? '<path d="M4 12.5 9 17.5 20 6.5"/>' : '<path d="M6 6l12 12M18 6 6 18"/>') +
          "</svg>" +
          "<div><strong>" + esc(perm.label) + "</strong>" +
            '<span class="nd-perm-state">' + esc(perm.note(value)) + "</span></div>" +
        "</li>"
      );
    }).join("");
  }

  function requestRow(request) {
    var labels = {
      awaiting_local_approval: ["Waiting for approval", "awaiting_approval"],
      approved: ["Approved locally", "online"],
      denied: ["Declined locally", "revoked"],
      cancelled: ["Cancelled", "offline"],
      expired: ["Expired", "offline"],
      ended: ["Ended", "offline"]
    };
    var entry = labels[request.status] || [request.status, "offline"];
    return (
      "<li>" +
        '<div class="nd-req-top">' +
          '<span class="nd-chip" data-state="' + esc(entry[1]) + '">' + esc(entry[0]) + "</span>" +
          "<span>" + esc(request.requestedBy) + " requested</span>" +
          "<time datetime=\"" + esc(request.createdAt) + "\">" + esc(relative(request.createdAt)) + "</time>" +
        "</div>" +
        (request.note ? '<span class="nd-req-note">“' + esc(request.note) + "”</span>" : "") +
        '<span class="nd-req-note">Expires ' + esc(dateTime(request.expiresAt)) +
          (request.respondedAt ? " · decided " + esc(dateTime(request.respondedAt)) : "") +
        "</span>" +
        ([ "awaiting_local_approval", "approved" ].indexOf(request.status) !== -1
          ? '<span class="nd-req-actions"><button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-end-request="' +
            esc(request.id) + '">End request</button></span>'
          : "") +
      "</li>"
    );
  }

  function renderDeviceDetail() {
    if (!state.detail) return;
    var device = state.detail.device;
    var isOwner = state.me && state.me.role === "owner";
    var statusInfo = deviceStatusInfo(device);

    $("#dvName").textContent = device.displayName;
    $("#dvOwner").textContent = "Connected by " + device.ownerName + (device.platform ? " · " + device.platform : "");
    var status = $("#dvStatus");
    status.textContent = statusInfo[0];
    status.setAttribute("data-state", statusInfo[1]);

    $("#dvFacts").innerHTML = [
      dlRow("Owner", esc(device.ownerName)),
      dlRow("Connection", esc(device.connection.label)),
      dlRow("Setup", esc(statusInfo[0])),
      dlRow("Last seen", device.lastSeenAt ? esc(relative(device.lastSeenAt)) : "Never connected"),
      dlRow("Preview access", device.status === "approved" && device.credential.issued ? "Ready to share previews" : "Not ready yet")
    ].join("");

    $("#dvTech").innerHTML = [
      dlRow("Device ID", esc(device.id), true),
      dlRow("Platform", esc(device.platform || "Not reported")),
      dlRow("App version", esc(device.appVersion || "Not reported")),
      dlRow("Nexus Link connection", esc(device.connection.label)),
      dlRow("Registration status", esc(device.registration.label)),
      dlRow("Last seen", device.lastSeenAt ? esc(dateTime(device.lastSeenAt)) : "Never connected"),
      dlRow("Credential", device.credential.issued ? "Issued · ends " + esc(device.credential.hint || "····") : "No credential issued"),
      dlRow("Enrolled", esc(dateTime(device.enrolledAt))),
      dlRow("Approved", device.approvedAt ? esc(dateTime(device.approvedAt)) : "Not approved"),
      dlRow("Approved by", device.approvedAt ? "Workspace owner" : "—"),
      dlRow("Screen streaming", esc((state.detail.transport || {}).screenStreaming === "not_implemented" ? "Not available yet" : ((state.detail.transport || {}).screenStreaming || "Not available yet")))
    ].join("");

    renderPermissions(device.permissions);

    show($("#dvApprove"), isOwner && device.status === "pending" && device.credential.issued);
    show($("#dvRevoke"), isOwner && device.credential.issued);
    show($("#dvReset"), isOwner && device.status === "revoked");

    var requestButton = $("#dvRequest");
    var canRequest = device.status === "approved" && device.credential.issued;
    requestButton.disabled = !canRequest;
    requestButton.title = canRequest ? "" : "Connect and approve this computer first.";

    $("#dvTransportTag").textContent = "Not available yet";
    $("#dvTransportTag").setAttribute("data-state", "unavailable");

    var requests = state.detail.viewRequests || [];
    $("#dvRequests").innerHTML = requests.length
      ? requests.map(requestRow).join("")
      : '<li><span class="nd-req-note">No access requests yet. Requesting one only records a local approval task; no screen is shared.</span></li>';

    var pending = state.detail.pendingViewRequests || 0;
    var pendingChip = $("#dvPending");
    pendingChip.textContent = pending ? pending + " waiting for approval" : "No pending requests";
    pendingChip.setAttribute("data-state", pending ? "awaiting_approval" : "offline");
  }

  async function openDevice(deviceId) {
    state.deviceId = deviceId;
    showView("device", { focus: false });
    $("#dvName").textContent = "Loading computer…";
    $("#dvOwner").textContent = "—";
    $("#dvFacts").innerHTML = skeleton(4);
    $("#dvTech").innerHTML = "";
    $("#dvPerms").innerHTML = "";
    $("#dvRequests").innerHTML = "<li>Loading requests…</li>";
    $("#dvApprove").hidden = true;
    $("#dvRevoke").hidden = true;
    $("#dvReset").hidden = true;
    $("#dvRequest").disabled = true;

    try {
      state.detail = await API.get("/api/devices/" + encodeURIComponent(deviceId));
      renderDeviceDetail();
    } catch (error) {
      if (error.status === 404) {
        $("#dvName").textContent = "Computer not found";
        $("#dvOwner").textContent = "This computer is not part of the workspace.";
        $("#dvFacts").innerHTML = "";
        $("#dvTech").innerHTML = "";
        $("#dvRequests").innerHTML = "<li>Nothing to show.</li>";
        return;
      }
      handleError(error, "Could not load this computer.");
    }
  }

  async function deviceAction(action, options) {
    if (!state.deviceId) return;
    if (options && options.confirm) {
      var confirmed = await askConfirm(options.confirm);
      if (!confirmed) return;
    }
    try {
      await API.post("/api/devices/" + encodeURIComponent(state.deviceId) + "/" + action);
      toast(options.success);
      await refreshDevices();
      await openDevice(state.deviceId);
    } catch (error) {
      handleError(error, "The device action failed.");
    }
  }

  /* ---------------------------------------------------------------- settings */
  function renderAccount() {
    if (!state.me) return;
    $("#stAccount").innerHTML = [
      dlRow("Name", esc(state.me.displayName)),
      dlRow("Email", esc(state.me.email)),
      dlRow("Role", esc(roleLabel(state.me.role))),
      dlRow("Member since", esc(dateTime(state.me.createdAt)))
    ].join("");
    $("#stApiBase").textContent = API.base || (window.location.origin + " (same origin)");
  }

  function renderMembers(members) {
    $("#stMembers").innerHTML = members.map(function (member) {
      return (
        "<li>" +
          '<span class="nd-avatar" aria-hidden="true">' + esc(initials(member.displayName)) + "</span>" +
          '<span class="nd-member-copy">' +
            "<strong>" + esc(member.displayName) + "</strong>" +
            "<span>" + esc(member.email) + " · " + member.approvedDeviceCount + " of " + member.deviceCount + (member.deviceCount === 1 ? " computer connected" : " computers connected") + "</span>" +
          "</span>" +
          statusTag(member.role === "owner" ? "Owner" : "Developer", member.role === "owner" ? "available" : "") +
        "</li>"
      );
    }).join("");
  }

  function renderInvites(invites) {
    if (!invites.length) {
      $("#stInvites").innerHTML = '<li><span class="nd-rows-copy"><span>No open invitations.</span></span></li>';
      return;
    }
    $("#stInvites").innerHTML = invites.map(function (invite) {
      var label = invite.acceptedAt ? "Accepted" : invite.expired ? "Expired" : "Open";
      return (
        "<li>" +
          '<span class="nd-rows-copy">' +
            "<strong>" + esc(invite.email) + "</strong>" +
            "<span>" + esc(roleLabel(invite.role)) + " · expires " + esc(dateTime(invite.expiresAt)) + "</span>" +
          "</span>" +
          statusTag(label, invite.acceptedAt ? "available" : invite.expired ? "planned" : "awaiting_approval") +
          (!invite.acceptedAt ? '<span class="nd-rows-actions"><button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-revoke-invite="' + esc(invite.id) + '" aria-label="Delete invitation for ' + esc(invite.email) + '">Delete</button></span>' : "") +
        "</li>"
      );
    }).join("");
  }

  function renderSessions(sessions) {
    if (!sessions.length) {
      $("#stSessions").innerHTML = '<li><span class="nd-rows-copy"><span>No sessions.</span></span></li>';
      return;
    }
    $("#stSessions").innerHTML = sessions.map(function (session) {
      var status = session.current ? "This browser" : session.active ? "Active" : "Signed out";
      return (
        "<li>" +
          '<span class="nd-rows-copy">' +
            "<strong>" + esc(session.owner) + (session.current ? " · this browser" : "") + "</strong>" +
            '<span class="nd-rows-meta">' + esc(session.userAgent || "Unknown browser") + "</span>" +
            '<span class="nd-rows-meta">Started ' + esc(dateTime(session.createdAt)) + " · expires " + esc(dateTime(session.expiresAt)) + "</span>" +
          "</span>" +
          statusTag(status, session.current ? "available" : session.active ? "online" : "revoked") +
          (session.active && !session.current
            ? '<span class="nd-rows-actions"><button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-revoke-session="' + esc(session.id) + '" aria-label="Sign out this browser">Sign out</button></span>'
            : "") +
        "</li>"
      );
    }).join("");
  }

  function renderCredentials() {
    var issued = state.devices.filter(function (device) { return device.credential.issued; });
    if (!issued.length) {
      $("#stCredentials").innerHTML = '<li><span class="nd-rows-copy"><span>No computer is connected yet. Connect one from the Computers page.</span></span></li>';
      return;
    }
    var isOwner = state.me && state.me.role === "owner";
    $("#stCredentials").innerHTML = issued.map(function (device) {
      return (
        "<li>" +
          '<span class="nd-rows-copy">' +
            "<strong>" + esc(device.displayName) + "</strong>" +
            '<span class="nd-rows-meta">' + esc(device.ownerName || "") + " · " + esc(device.connection.label) + " · access ends " + esc(device.credential.hint || "····") + "</span>" +
          "</span>" +
          (!isOwner ? '<span class="nd-rows-actions"><span class="nd-hint">Owner only</span></span>' : "") +
          (isOwner ? '<span class="nd-rows-actions"><button class="nd-btn nd-btn-danger nd-btn-sm" type="button" data-revoke-device="' + esc(device.id) + '" data-device-name="' + esc(device.displayName) + '">Remove access</button></span>' : "") +
        "</li>"
      );
    }).join("");
  }

  async function loadSessions() {
    try {
      var data = await API.get("/api/workspace/sessions");
      renderSessions(data.sessions);
    } catch (error) {
      handleError(error, "Could not load sessions.");
    }
  }

  async function loadSettings() {
    if (!state.me) return;
    renderAccount();
    renderCredentials();
    $("#stSessionInfo").textContent = "HttpOnly cookie · SameSite=Lax · expires " + dateTime(state.sessionExpiresAt);

    try {
      var members = await API.get("/api/workspace/members");
      renderMembers(members.members);
    } catch (error) {
      handleError(error, "Could not load members.");
    }
    await loadSessions();

    if (state.me.role === "owner") {
      $("#stInviteForm").hidden = false;
      try {
        var invites = await API.get("/api/workspace/invites");
        renderInvites(invites.invites);
      } catch (error) {
        handleError(error, "Could not load invitations.");
      }
    } else {
      $("#stInviteForm").hidden = true;
      $("#stInvites").innerHTML = '<li><span class="nd-rows-copy"><span>Only the workspace owner can invite founders.</span></span></li>';
    }
  }

  /* ----------------------------------------------------------- enroll dialog */
  function populateEnrollDevices() {
    var select = $("#ndEnrollDevice");
    if (!select) return;
    var available = state.devices.filter(function (device) {
      return !device.credential.issued && device.status !== "revoked";
    });
    select.innerHTML = '<option value="">New computer…</option>' + available.map(function (device) {
      return '<option value="' + esc(device.id) + '">' + esc(device.displayName) + " — " + esc(device.ownerName || "") + "</option>";
    }).join("");
  }

  function showEnrollError(message) {
    var box = $("#ndEnrollError");
    box.textContent = message;
    box.hidden = false;
  }

  function copyText(value) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(
        function () { toast("Copied to clipboard.", "info"); },
        function () { toast("Copy failed. Select the code or link and copy it by hand.", "error"); }
      );
    } else {
      toast("Clipboard is unavailable here. Select the code or link and copy it by hand.", "error");
    }
  }

  async function createEnrollmentToken() {
    var button = $("#ndEnrollSubmit");
    var errorBox = $("#ndEnrollError");
    errorBox.hidden = true;
    $("#ndEnrollResult").hidden = true;

    var deviceId = $("#ndEnrollDevice").value;
    var name = $("#ndEnrollName").value.trim();
    if (!deviceId && !name) {
      showEnrollError("Give the new computer a name.");
      $("#ndEnrollName").focus();
      return;
    }

    button.disabled = true;
    button.textContent = "Creating…";
    try {
      var body = deviceId ? { deviceId: deviceId } : { displayName: name };
      var result = await API.post("/api/devices/enrollment-tokens", body);
      var host = $("#ndEnrollResult");
      host.innerHTML =
        '<div class="nd-token">' +
          '<span class="nd-label">One-time code · shown once</span>' +
          "<code>" + esc(result.token) + "</code>" +
          '<div class="nd-token-actions">' +
            '<button class="nd-btn nd-btn-sm" type="button" id="ndCopyToken">Copy code</button>' +
            '<span class="nd-hint">For ' + esc(result.deviceName) + ". Expires " + esc(dateTime(result.expiresAt)) + ".</span>" +
          "</div>" +
          '<p class="nd-hint">Open Nexus Link on that computer, enter this one-time code, then approve the computer on the Computers page.</p>' +
        "</div>";
      host.hidden = false;
      $("#ndCopyToken").addEventListener("click", function () { copyText(result.token); });
      $("#ndEnrollName").value = "";
      await refreshDevices();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      showEnrollError((error && error.message) || "Could not create the one-time code.");
    } finally {
      button.disabled = false;
      button.textContent = "Create code";
    }
  }

  function openEnrollDialog() {
    var dialog = $("#ndEnrollDialog");
    if (!dialog) return;
    var errorBox = $("#ndEnrollError");
    if (errorBox) errorBox.hidden = true;
    var result = $("#ndEnrollResult");
    if (result) { result.hidden = true; result.innerHTML = ""; }
    var name = $("#ndEnrollName");
    if (name) name.value = "";
    populateEnrollDevices();
    var select = $("#ndEnrollDevice");
    if (select) select.value = "";
    var field = $("#ndEnrollNameField");
    if (field) field.hidden = false;
    openModal(dialog);
    if (name) name.focus();
  }

  function startPreviewFlow() {
    var buttons = $$('#pvAvailable [data-action="preview-share"]');
    var enabled = buttons.filter(function (button) { return !button.disabled; });
    if (enabled.length === 1) {
      sharePreview(enabled[0].getAttribute("data-server-id"), enabled[0].getAttribute("data-device-id"));
      return;
    }
    if (enabled.length > 1) {
      var section = document.getElementById("pvAvailable");
      if (section) {
        if (section.scrollIntoView) section.scrollIntoView({ behavior: "smooth", block: "center" });
        section.classList.add("nd-highlight");
        window.setTimeout(function () { section.classList.remove("nd-highlight"); }, 1800);
      }
      enabled[0].focus();
      toast("Choose the preview you want to share.", "info");
      return;
    }
    var ownDevices = state.devices.filter(function (d) {
      return state.me && d.ownerId === state.me.id;
    });
    var hasApproved = ownDevices.some(function (d) {
      return d.status === "approved" && d.credential && d.credential.issued;
    });
    if (!hasApproved) {
      toast("Connect a computer first so it can share a preview.", "info");
      openEnrollDialog();
      return;
    }
    if (buttons.length) {
      toast("Connect and approve this preview's computer first.", "info");
      return;
    }
    var details = document.getElementById("pvAdvanced");
    if (details) details.open = true;
    var nameInput = document.getElementById("pvServerName");
    if (details && details.scrollIntoView) details.scrollIntoView({ behavior: "smooth", block: "center" });
    if (nameInput) nameInput.focus();
    toast("Set up a preview once — add its name and local port.", "info");
  }

  /* ----------------------------------------------------------------- dialogs */
  var confirmResolver = null;

  function askConfirm(options) {
    return new Promise(function (resolve) {
      var dialog = $("#ndConfirmDialog");
      $("#ndConfirmTitle").textContent = options.title;
      $("#ndConfirmBody").textContent = options.body;
      $("#ndConfirmOk").textContent = options.confirmLabel || "Confirm";
      confirmResolver = resolve;
      openModal(dialog);
    });
  }

  function settleConfirm(value) {
    var dialog = $("#ndConfirmDialog");
    closeModal(dialog);
    var resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(value);
  }

  function closeMenu() {
    var shell = $("#ndShell");
    if (shell) shell.classList.remove("nav-open");
    var button = $("#ndMenuBtn");
    if (button) button.setAttribute("aria-expanded", "false");
  }

  /* ----------------------------------------------------------------- previews */
  function previewStatusChip(status) {
    if (status === "active") return '<span class="nd-chip" data-state="online">Active</span>';
    if (status === "revoked") return '<span class="nd-chip" data-state="revoked">Revoked</span>';
    return '<span class="nd-chip" data-state="offline">Expired</span>';
  }

  function previewLinkUrl(previewId) {
    var link = state.previewLinks[previewId];
    if (!link || !link.url) return null;
    return link.url;
  }

  function absoluteUrl(url) {
    try { return new URL(url, window.location.origin).href; } catch (error) { return url; }
  }

  function previewDeviceReady(deviceId) {
    var device = state.devices.filter(function (d) { return d.id === deviceId; })[0];
    return !!(device && device.status === "approved" && device.credential && device.credential.issued);
  }

  async function loadPreviews() {
    var host = $("#pvRoot");
    if (host) host.innerHTML = '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    try {
      var results = await Promise.all([
        API.get("/api/previews/servers"),
        API.get("/api/previews"),
        API.get("/api/projects").catch(function () { return { projects: [] }; }),
        API.get("/api/devices").catch(function () { return null; }),
        API.get("/api/workspace/shared").catch(function () { return { workWaiting: [], files: [] }; })
      ]);
      state.servers = results[0].servers || [];
      state.previews = results[1].previews || [];
      state.projects = results[2].projects || [];
      state.shared = results[4] || { workWaiting: [], files: [] };
      if (results[3] && results[3].devices) {
        state.devices = results[3].devices;
        state.onlineWindow = results[3].onlineWindowSeconds || state.onlineWindow;
      }
      var activeIds = {};
      state.previews.forEach(function (p) { if (p.status === "active") activeIds[p.id] = true; });
      Object.keys(state.previewLinks).forEach(function (id) {
        if (!activeIds[id]) delete state.previewLinks[id];
      });
      if (state.view === "shared" || state.view === "previews") renderPreviews();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (host) host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Shared Work could not load</strong><p>' + esc((error && error.message) || "The request failed.") + "</p></div></section>";
      handleError(error, "Could not load Shared Work.");
    }
  }

  function projectNameById(projectId) {
    if (!projectId) return "";
    var match = state.projects.filter(function (p) { return p.id === projectId; })[0];
    return match ? match.name : "";
  }

  function renderPreviews() {
    var host = $("#pvRoot");
    if (!host) return;
    var active = state.previews.filter(function (p) { return p.status === "active"; });
    var banner;
    if (active.length) {
      banner = active.map(function (p) {
        var link = state.previewLinks[p.id];
        var open = p.publisherConnected && link
          ? ' <a class="nd-btn nd-btn-sm" href="' + esc(link.url) + '" target="_blank" rel="noopener">Open preview</a>'
          : "";
        if (p.publisherConnected) {
          return '<div class="nd-pv-banner-item"><p><strong>Live preview active.</strong> ' + esc(p.projectName) + " is ready to open. Sharing ends " + esc(dateTime(p.expiresAt)) + "." + open + "</p></div>";
        }
        return '<div class="nd-pv-banner-item"><p><strong>Preview started — waiting for Nexus Link.</strong> ' + esc(p.projectName) + " is not verified as active until Nexus Link connects on " + esc(p.deviceName || "its computer") + ".</p></div>";
      }).join("");
    } else {
      banner = '<div class="nd-pv-banner-item"><p><strong>No live preview is active.</strong> Share a preview below to get a link your team can open.</p></div>';
    }

    var serverRows = state.servers.map(function (server) {
      var ready = previewDeviceReady(server.deviceId);
      var linkedProject = projectNameById(server.projectId);
      return '<li class="nd-preview-item">' +
        '<div class="nd-pv-copy">' +
          '<div class="nd-pv-top"><strong>' + esc(server.projectName) + "</strong>" +
            '<span class="nd-chip" data-state="' + (ready ? "online" : "awaiting_approval") + '">' + (ready ? "Ready" : "Needs setup") + "</span></div>" +
          '<span class="nd-pv-meta">' + (linkedProject ? esc(linkedProject) + " · " : "") + esc(server.deviceName || "Unknown computer") + "</span>" +
        "</div>" +
        '<div class="nd-pv-actions"><button class="nd-btn nd-btn-sm" type="button" data-action="preview-share" data-server-id="' + esc(server.id) + '" data-device-id="' + esc(server.deviceId) + '"' +
          (ready ? "" : ' disabled title="Connect and approve this computer first."') +
          ' aria-label="Share ' + esc(server.projectName) + ' preview">Share</button></div>' +
      "</li>";
    }).join("");

    var previewRows = state.previews.map(function (p) {
      var linkedProject = projectNameById(p.projectId);
      var link = state.previewLinks[p.id];
      var canOpen = p.status === "active" && p.publisherConnected && link;
      var openLink = canOpen
        ? '<a class="nd-btn nd-btn-sm" href="' + esc(link.url) + '" target="_blank" rel="noopener">Open preview</a>'
        : "";
      var copyButton = canOpen
        ? '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="copy-preview-link" data-preview-id="' + esc(p.id) + '">Copy link</button>'
        : "";
      var endButton = p.status === "active" && p.canRevoke !== false
        ? '<button class="nd-btn nd-btn-danger nd-btn-sm" type="button" data-action="preview-end" data-id="' + esc(p.id) + '">End preview</button>'
        : "";
      return '<li class="nd-preview-item">' +
        '<div class="nd-pv-copy">' +
          '<div class="nd-pv-top"><strong>' + esc(p.projectName) + "</strong>" + previewStatusChip(p.status) + "</div>" +
          '<span class="nd-pv-meta">' + esc(p.deviceName || "Unknown computer") +
            (linkedProject ? " · " + esc(linkedProject) : "") +
            " · expires " + esc(dateTime(p.expiresAt)) + "</span>" +
          '<span class="nd-pv-meta">' + (p.publisherConnected ? "Preview connection ready" : "Nexus Link not connected") + "</span>" +
          (p.status === "active" && p.publisherConnected && !link
            ? '<span class="nd-pv-meta">Preview is ready. Open the link you received from the person sharing it.</span>'
            : "") +
          (canOpen ? '<div class="nd-link-box"><code>' + esc(absoluteUrl(link.url)) + "</code>" + copyButton + "</div>" : "") +
        "</div>" +
        ((openLink || endButton) ? '<div class="nd-pv-actions">' + openLink + endButton + "</div>" : "") +
      "</li>";
    }).join("");

    var ownDevices = state.devices.filter(function (d) {
      return state.me && (d.ownerId === state.me.id || state.me.role === "owner");
    });
    var hasApprovedOwn = state.devices.some(function (d) {
      return state.me && d.ownerId === state.me.id && d.status === "approved" && d.credential && d.credential.issued;
    });
    var deviceOptions = ownDevices.length
      ? ownDevices.map(function (d) {
        var statusInfo = deviceStatusInfo(d);
        return '<option value="' + esc(d.id) + '">' + esc(d.displayName) + " — " + esc(statusInfo[0]) + "</option>";
      }).join("")
      : '<option value="">No computer available</option>';
    var projectOptions = '<option value="">No project (private to you and owner)</option>' +
      state.projects.map(function (proj) {
        return '<option value="' + esc(proj.id) + '">' + esc(proj.name) + "</option>";
      }).join("");

    var sharedData = state.shared || { workWaiting: [], files: [] };
    var waitingRows = (sharedData.workWaiting || []).slice(0, 8).map(function (item) {
      var copy = sharedWaitCopy(item);
      var href = "#/projects/" + encodeURIComponent(item.projectId) + "/handoffs";
      return '<li class="nd-preview-item nd-shared-item" data-shared-id="' + esc(item.id) + '">' +
        '<div class="nd-pv-copy">' +
          '<div class="nd-pv-top"><strong>' + esc(copy.title) + "</strong>" +
            '<span class="nd-chip" data-state="' + (item.status === "received" ? "online" : "awaiting_approval") + '">' +
              (item.status === "received" ? "Received" : "Waiting") + "</span></div>" +
          '<span class="nd-pv-meta">' + esc(copy.detail) + "</span>" +
        "</div>" +
        '<div class="nd-pv-actions"><a class="nd-btn nd-btn-quiet nd-btn-sm" href="' + esc(href) + '">Open project</a></div>' +
      "</li>";
    }).join("");
    var sharedFileRows = (sharedData.files || []).slice(0, 8).map(function (item) {
      var href = "/api/attachments/" + encodeURIComponent(item.id) + "/download";
      var context = item.projectName || item.conversationTitle || "";
      return '<li class="nd-file">' +
        '<div class="nd-file-copy"><strong>' + esc(item.filename || "File") + "</strong>" +
        '<span class="nd-hint">' + esc(formatSize(item.size)) +
          (item.uploadedByName ? " · " + esc(item.uploadedByName) : "") +
          (context ? " · " + esc(context) : "") + "</span></div>" +
        '<div class="nd-file-actions"><a class="nd-btn nd-btn-quiet nd-btn-sm" href="' + esc(href) + '" download>Download</a></div>' +
      "</li>";
    }).join("");

    host.innerHTML =
      '<div class="nd-view-bar"><p class="nd-hint">Previews, files and work we\'ve passed to each other — all in one calm place.</p>' +
        '<button class="nd-btn" type="button" data-action="preview-start">Share preview</button>' +
      "</div>" +
      '<div class="nd-home-grid nd-shared-grid" style="margin-top:16px;">' +
        '<section class="nd-card" id="shPassed">' +
          '<header class="nd-card-head"><div><h2>Passed between us</h2><p>Work one of us handed to the other. Open the project to receive it, then complete it when it\'s done.</p></div></header>' +
          (waitingRows
            ? '<ul class="nd-preview-list">' + waitingRows + "</ul>"
            : '<div class="nd-empty"><strong>Nothing is waiting right now</strong><p>Pass work from a project and it will show up here for the other person.</p></div>') +
        "</section>" +
        '<section class="nd-card" id="shFiles">' +
          '<header class="nd-card-head"><div><h2>Files we\'ve shared</h2><p>Recent files from projects and chats you can open.</p></div></header>' +
          (sharedFileRows
            ? '<ul class="nd-file-list">' + sharedFileRows + "</ul>"
            : '<div class="nd-empty"><strong>No shared files yet</strong><p>Files uploaded to a project or chat appear here for you.</p></div>') +
        "</section>" +
      "</div>" +
      '<section class="nd-card nd-pv-status-card" style="margin-top:16px;">' +
        '<div class="nd-pv-banner">' + banner + "</div>" +
      "</section>" +
      (hasApprovedOwn ? "" :
        '<section class="nd-card" style="margin-top:16px;">' +
          '<header class="nd-card-head"><div><h2>Connect a computer first</h2><p>Previews are shared from a computer running Nexus Link. Connect this computer once, then sharing takes one click.</p></div>' +
            '<button class="nd-btn" type="button" data-action="open-enroll-dialog">Connect this computer</button></header>' +
        "</section>") +
      '<section class="nd-card" id="pvAvailable" style="margin-top:16px;">' +
        '<header class="nd-card-head"><div><h2>Your previews</h2><p>Choose the site you want to share. Only that local server is exposed — never the whole computer or network.</p></div></header>' +
        (serverRows ? '<ul class="nd-preview-list">' + serverRows + "</ul>" : '<div class="nd-empty"><strong>No preview is set up yet</strong><p>Open Advanced settings below to add a local website once. After that, sharing takes one click.</p></div>') +
      "</section>" +
      '<section class="nd-card" style="margin-top:16px;">' +
        '<header class="nd-card-head"><div><h2>Shared previews</h2><p>Links stay private, expire automatically and can be ended at any time.</p></div></header>' +
        (previewRows ? '<ul class="nd-preview-list">' + previewRows + "</ul>" : '<div class="nd-empty"><strong>No previews shared yet</strong><p>Share one of your previews above to start a session.</p></div>') +
      "</section>" +
      '<details class="nd-adv nd-card nd-adv-card" id="pvAdvanced" style="margin-top:16px;">' +
        '<summary>Advanced settings <span class="nd-adv-note">Optional</span></summary>' +
        '<div class="nd-adv-body">' +
          '<h3 class="nd-subhead">Set up a local preview</h3>' +
          '<p class="nd-hint">Add a local website once per computer. Only the server you register can be shared — never the whole computer or network. Linking it to a project lets project members see its previews; unlinked previews stay private to you and the workspace owner. Ports must be between 1024 and 65535.</p>' +
          '<form class="nd-form" data-form="preview-register" style="margin-top:14px;">' +
            '<div class="nd-form-row">' +
              '<div class="nd-field"><label for="pvServerName">Preview name</label><input id="pvServerName" name="projectName" type="text" maxlength="80" required placeholder="e.g. Nexus Portal Dev" /></div>' +
              '<div class="nd-field"><label for="pvServerPort">Local port</label><input id="pvServerPort" name="port" type="number" min="1024" max="65535" required placeholder="3000" /></div>' +
            "</div>" +
            '<div class="nd-form-row">' +
              '<div class="nd-field"><label for="pvServerDevice">Computer</label><select id="pvServerDevice" name="deviceId">' + deviceOptions + "</select></div>" +
              '<div class="nd-field"><label for="pvServerProject">Project (optional)</label><select id="pvServerProject" name="projectId">' + projectOptions + "</select></div>" +
            "</div>" +
            '<div class="nd-field"><label for="pvServerPath">Start path (optional)</label><input id="pvServerPath" name="startPath" type="text" maxlength="200" placeholder="/" /></div>' +
            '<button class="nd-btn" type="submit"' + (ownDevices.length ? "" : " disabled") + ">Save preview</button>" +
          "</form>" +
          '<div class="nd-adv-section">' +
            '<h3 class="nd-subhead">How sharing is protected</h3>' +
            '<ul class="nd-denied">' +
              "<li>Expose only the selected development server.</li>" +
              "<li>Never expose the whole computer.</li>" +
              "<li>Never expose the local network.</li>" +
              "<li>Never expose arbitrary folders.</li>" +
              "<li>Use short-lived access credentials.</li>" +
              "<li>Support expiry and revocation at any time.</li>" +
              "<li>No screen sharing.</li>" +
            "</ul>" +
          "</div>" +
        "</div>" +
      "</details>";
  }

  async function sharePreview(serverId, deviceId) {
    if (!serverId || !deviceId) return;
    try {
      var result = await API.post("/api/previews", { registeredServerId: serverId, publisherDeviceId: deviceId });
      if (result.previewUrl || result.accessToken) {
        var url = result.previewUrl || ("/api/previews/view/" + encodeURIComponent(result.previewId) + "/?token=" + encodeURIComponent(result.accessToken));
        state.previewLinks[result.previewId] = { url: url, port: result.port, projectName: result.projectName };
      }
      if (nativeTunnelAvailable()) {
        try {
          await window.__TAURI__.core.invoke("start_preview_tunnel", {
            previewId: result.previewId,
            accessToken: result.accessToken,
            port: result.port
          });
          toast("Preview started. Copy the link below — it is only kept in this browser and expires in 15 minutes.");
        } catch (tunnelError) {
          var reason = typeof tunnelError === "string" ? tunnelError : (tunnelError && tunnelError.message) || "Nexus Link did not start the preview connection.";
          try { await API.del("/api/previews/" + encodeURIComponent(result.previewId)); } catch (cleanupError) { /* the session expires on its own */ }
          delete state.previewLinks[result.previewId];
          handleError({ status: 0, message: reason, offline: false }, "Could not start the preview connection.");
          await loadPreviews();
          return;
        }
      } else {
        toast("Preview started. Open this dashboard in Nexus Link to connect it, then copy the link from Shared Work. The link expires in 15 minutes.");
      }
      await loadPreviews();
      if (state.view === "project" && state.projectTab === "previews") await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not start the preview.");
    }
  }

  async function endPreview(previewId) {
    if (nativeTunnelAvailable()) {
      try { await window.__TAURI__.core.invoke("stop_preview_tunnel", { previewId: previewId }); } catch (error) { /* server revocation closes the tunnel too */ }
    }
    try {
      await API.del("/api/previews/" + encodeURIComponent(previewId));
      delete state.previewLinks[previewId];
      toast("Preview ended. Sharing has stopped.");
      await loadPreviews();
      if (state.view === "project" && state.projectTab === "previews") await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not end the preview.");
    }
  }

  async function registerServer(form) {
    var projectName = formValue(form, "projectName");
    var port = parseInt(formValue(form, "port"), 10);
    var deviceId = formValue(form, "deviceId");
    var projectId = formValue(form, "projectId");
    var startPath = formValue(form, "startPath");
    if (!projectName) { toast("Enter a name for this preview.", "error"); return; }
    if (!port || port < 1024 || port > 65535) { toast("Enter a port between 1024 and 65535.", "error"); return; }
    var body = { projectName: projectName, port: port };
    if (deviceId) body.deviceId = deviceId;
    if (projectId) body.projectId = projectId;
    if (startPath) body.startPath = startPath;
    try {
      await API.post("/api/previews/servers", body);
      toast("Preview saved. You can share it now.");
      await loadPreviews();
      if (state.view === "project" && state.projectTab === "previews") await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not save the preview.");
    }
  }

  /* --------------------------------------------------------------- activity */
  function renderActivity() {
    var host = $("#acRoot");
    if (!host) return;
    if (!state.activity) {
      host.innerHTML =
        '<div class="nd-view-bar"><p class="nd-hint">What we\'ve been doing together, newest first.</p>' +
          '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="activity-refresh">Refresh</button></div>' +
        '<section class="nd-card" style="margin-top:16px;"><div class="nd-skeleton"><span></span><span></span><span></span><span></span></div></section>';
      return;
    }
    var items = state.activity.items || [];
    var rows = items.map(function (item) {
      var line = activityLine(item);
      var copy = '<span class="nd-feed-copy"><strong>' + esc(line.title) + "</strong>" +
        (line.detail ? "<span>" + esc(line.detail) + "</span>" : "") + "</span>";
      return '<li class="nd-feed-item" data-kind="' + esc(item.kind) + '">' +
        '<span class="nd-feed-tag">' + esc(line.tag) + "</span>" +
        (line.href ? '<a class="nd-feed-link" href="' + esc(line.href) + '">' + copy + "</a>" : '<div class="nd-feed-link">' + copy + "</div>") +
        '<time datetime="' + esc(item.at || "") + '" title="' + esc(dateTime(item.at)) + '">' + esc(relative(item.at)) + "</time>" +
      "</li>";
    }).join("");
    host.innerHTML =
      '<div class="nd-view-bar"><p class="nd-hint">What we\'ve been doing together, newest first. Only things you can access are shown.</p>' +
        '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="activity-refresh">Refresh</button></div>' +
      '<section class="nd-card" style="margin-top:16px;">' +
        '<header class="nd-card-head"><div><h2>Our activity</h2><p>Messages, previews, feedback, decisions and work we\'ve passed to each other.</p></div></header>' +
        (rows
          ? '<ul class="nd-feed" id="acList">' + rows + "</ul>"
          : '<div class="nd-empty" id="acList"><strong>Nothing has happened yet</strong><p>Send a message, share a preview, or pass work in a project and it will show up here.</p></div>') +
      "</section>";
  }

  async function loadActivity() {
    if (!state.booted) return;
    var host = $("#acRoot");
    var requestId = ++state.activityRequest;
    if (host && !state.activity) renderActivity();
    try {
      var data = await API.get("/api/workspace/activity?limit=50");
      if (requestId !== state.activityRequest || state.view !== "activity") return;
      state.activity = data || { items: [] };
      renderActivity();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (requestId !== state.activityRequest || state.view !== "activity") return;
      state.activity = { items: [] };
      if (host) {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Activity could not load</strong><p>' +
          esc((error && error.message) || "The request failed.") + "</p></div></section>";
      }
      handleError(error, "Could not load activity.");
    }
  }

  /* -------------------------------------------------------------- hub helpers */
  var ALLOWED_EXACT_MIME = [
    "application/pdf",
    "application/javascript",
    "application/json",
    "application/xml",
    "application/x-javascript"
  ];
  var MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
  var PROJECT_TABS = [
    ["overview", "Overview"],
    ["conversations", "Chat"],
    ["files", "Files"],
    ["previews", "Preview"],
    ["handoffs", "Passing work"],
    ["feedback", "Feedback"],
    ["decisions", "Decisions"],
    ["activity", "Activity"]
  ];

  function showFormError(box, message) {
    if (!box) { toast(message, "error"); return; }
    box.textContent = message;
    box.hidden = false;
  }

  function openModal(dialog) {
    if (!dialog) return;
    if (typeof dialog.showModal === "function") {
      try { dialog.showModal(); return; } catch (error) { /* use the open attribute */ }
    }
    dialog.setAttribute("open", "");
  }

  function closeModal(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === "function") {
      try { dialog.close(); } catch (error) { /* ignore */ }
    }
    dialog.removeAttribute("open");
  }

  function formValue(form, name) {
    var el = form.querySelector("[name=" + name + "]");
    return el ? String(el.value || "").trim() : "";
  }

  function formatSize(bytes) {
    var n = Number(bytes || 0);
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  function attachmentError(file) {
    if (!file) return "Choose a file to upload.";
    if (Number(file.size || 0) > MAX_ATTACHMENT_BYTES) {
      return "File is too large. The limit is 5 MiB.";
    }
    var mime = String(file.type || "").toLowerCase();
    var allowed = ALLOWED_EXACT_MIME.indexOf(mime) !== -1 ||
      mime.indexOf("image/") === 0 || mime.indexOf("text/") === 0;
    if (!allowed) {
      return "File type not allowed: " + (mime || "unknown") + ". Allowed: PDF, JavaScript, JSON, XML, images and text.";
    }
    return null;
  }

  async function uploadAttachment(linkQuery, file) {
    var form = new FormData();
    form.append("file", file, file.name || "upload");
    return API.upload("/api/attachments?" + linkQuery, form);
  }

  function previewableAttachment(item) {
    var mime = String(item.mimeType || "").toLowerCase();
    return mime.indexOf("text/") === 0 ||
      mime === "application/json" ||
      mime === "application/xml" ||
      mime === "application/javascript" ||
      mime === "application/x-javascript";
  }

  function attachmentHtml(item) {
    var isImage = String(item.mimeType || "").indexOf("image/") === 0;
    var url = item.storageUrl || ("/api/attachments/" + item.id + "/download");
    var canPreview = !isImage && previewableAttachment(item);
    return '<li class="nd-file">' +
      (isImage ? '<a class="nd-file-thumb" href="' + esc(url) + '" target="_blank" rel="noopener"><img src="' + esc(url) + '" alt="Preview of ' + esc(item.filename || "attachment") + '" loading="lazy" /></a>' : "") +
      '<div class="nd-file-copy"><strong>' + esc(item.filename || "Attachment") + "</strong>" +
      '<span class="nd-hint">' + esc(item.mimeType || "unknown type") + " · " + esc(formatSize(item.size)) +
        (item.uploadedByName ? " · " + esc(item.uploadedByName) : "") + " · " + esc(dateTime(item.createdAt)) + "</span></div>" +
      '<div class="nd-file-actions">' +
        (canPreview ? '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="attachment-preview" data-url="' + esc(url) + '">Preview</button>' : "") +
        '<a class="nd-btn nd-btn-quiet nd-btn-sm" href="' + esc(url) + '" download>Download</a>' +
      "</div>" +
      (canPreview ? '<pre class="nd-file-preview" hidden></pre>' : "") +
    "</li>";
  }

  async function toggleAttachmentPreview(button) {
    var item = button.closest ? button.closest(".nd-file") : null;
    if (!item) return;
    var pre = item.querySelector(".nd-file-preview");
    if (!pre) return;
    if (!pre.hidden) {
      pre.hidden = true;
      button.textContent = "Preview";
      return;
    }
    if (pre.getAttribute("data-loaded") === "1") {
      pre.hidden = false;
      button.textContent = "Hide preview";
      return;
    }
    pre.hidden = false;
    pre.textContent = "Loading preview…";
    try {
      var raw = await API.text(button.getAttribute("data-url"));
      var text = String(raw || "");
      var limit = 20000;
      pre.textContent = text.length > limit
        ? text.slice(0, limit) + "\n\n[Preview truncated at " + limit + " characters. Download the file to see all of it.]"
        : (text || "(empty file)");
      pre.setAttribute("data-loaded", "1");
      button.textContent = "Hide preview";
    } catch (error) {
      if (error && error.status === 401) { goToLogin(); return; }
      pre.textContent = (error && error.message) || "Could not load the preview.";
    }
  }

  function nativePickerAvailable() {
    return !!(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === "function");
  }

  function nativeTunnelAvailable() {
    return !!(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === "function");
  }

  /* --------------------------------------------------------------- projects */
  function projectStatus(status) {
    if (status === "paused") return ["Paused", "awaiting_approval"];
    if (status === "completed") return ["Completed", "online"];
    return ["Active", "online"];
  }

  function progressHtml(project) {
    var progress = project.progress || {};
    var total = Number(progress.handoffsTotal || 0);
    var done = Number(progress.handoffsCompleted || 0);
    if (!total) {
      return '<p class="nd-hint nd-progress-empty">No handoffs yet — progress is not measured.</p>';
    }
    var percent = typeof progress.percent === "number" ? progress.percent : Math.round(done * 100 / total);
    return '<div class="nd-progress">' +
      '<div class="nd-progress-top"><span>' + esc(done) + " of " + esc(total) + ' handoffs completed</span><strong>' + esc(percent) + "%</strong></div>" +
      '<div class="nd-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + esc(percent) + '"><span style="width:' + esc(percent) + '%"></span></div>' +
    "</div>";
  }

  function projectCard(project) {
    var status = projectStatus(project.status);
    return '<article class="nd-project-card">' +
      '<div class="nd-project-top"><span class="nd-chip" data-state="' + status[1] + '">' + esc(status[0]) + "</span>" +
        peopleHtml(project.members, 3) + "</div>" +
      '<h3><a href="#/projects/' + esc(project.id) + '">' + esc(project.name) + "</a></h3>" +
      '<p class="nd-project-desc">' + esc(project.description || "No description yet.") + "</p>" +
      progressHtml(project) +
      '<div class="nd-project-foot">' +
        '<a class="nd-btn nd-btn-quiet nd-btn-sm" href="#/projects/' + esc(project.id) + '">Open project</a>' +
      "</div>" +
    "</article>";
  }

  function renderProjects() {
    var host = $("#pjRoot");
    if (!host) return;
    var max = 16;
    var list = state.projects.slice(0, max);
    var html = '<div class="nd-view-bar"><p class="nd-hint">Progress follows completed handoffs.</p>' +
      '<button class="nd-btn" type="button" data-action="open-project-dialog">New project</button></div>';
    if (!list.length) {
      html += '<section class="nd-card" style="margin-top:16px;"><div class="nd-empty"><span class="nd-empty-ico"><svg viewBox="0 0 24 24"><path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.4l2 2h7.6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/></svg></span><strong>No projects yet</strong><p>Start a project to keep work, conversations and decisions together.</p></div></section>';
    } else {
      html += '<div class="nd-project-grid" id="pjGallery">' + list.map(projectCard).join("") + "</div>";
      if (state.projects.length > max) {
        html += '<p class="nd-hint" id="pjNote" style="margin-top:12px;">Showing ' + esc(max) + " of " + esc(state.projects.length) + " projects. Use Search to find another project.</p>";
      }
    }
    host.innerHTML = html;
  }

  async function loadProjects() {
    var host = $("#pjRoot");
    if (!host) return;
    host.innerHTML = '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    try {
      var data = await API.get("/api/projects");
      state.projects = data.projects || [];
      if (state.view === "projects") renderProjects();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Projects could not load</strong><p>' + esc((error && error.message) || "The request failed.") + "</p></div></section>";
      handleError(error, "Could not load projects.");
    }
  }

  async function ensureMembers() {
    if (state.members.length) return state.members;
    try {
      var data = await API.get("/api/workspace/members");
      state.members = data.members || [];
    } catch (error) {
      state.members = [];
      toast((error && error.message) || "Could not load workspace members.", "error");
    }
    return state.members;
  }

  async function openProjectDialog() {
    var errorBox = $("#pjCreateError");
    errorBox.hidden = true;
    $("#pjCreateForm").reset();
    var members = await ensureMembers();
    var self = state.me ? state.me.id : null;
    $("#pjCollaborators").innerHTML = members.filter(function (m) { return m.id !== self; }).map(function (m) {
      return '<label class="nd-check"><input type="checkbox" name="pjCollaborator" value="' + esc(m.id) + '" /> <span>' + esc(m.displayName) + " <em>" + esc(roleLabel(m.role)) + "</em></span></label>";
    }).join("") || '<p class="nd-hint">No other active members.</p>';
    openModal($("#pjCreateDialog"));
  }

  async function createProject(event) {
    event.preventDefault();
    var errorBox = $("#pjCreateError");
    errorBox.hidden = true;
    var name = $("#pjName").value.trim();
    var vision = $("#pjVision").value.trim();
    var description = $("#pjDesc").value.trim();
    if (!name) { showFormError(errorBox, "Give the project a name."); $("#pjName").focus(); return; }
    if (!vision) { showFormError(errorBox, "Describe the project vision."); $("#pjVision").focus(); return; }
    var collaborators = $$("#pjCollaborators input[type=checkbox]:checked").map(function (box) { return box.value; });
    var button = $("#pjCreateSubmit");
    button.disabled = true;
    try {
      var project = await API.post("/api/projects", { name: name, vision: vision, description: description, collaborators: collaborators });
      closeModal($("#pjCreateDialog"));
      toast("Project created.");
      state.projects = [];
      window.location.hash = "#/projects/" + encodeURIComponent(project.id);
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      showFormError(errorBox, (error && error.message) || "Could not create the project.");
      handleError(error, "Could not create the project.");
    } finally {
      button.disabled = false;
    }
  }

  /* ---------------------------------------------------------- conversations */
  function syncConversationVisibility() {
    var vis = $("#cvVisibility") ? $("#cvVisibility").value : "shared";
    var field = $("#cvParticipantsField");
    if (field) field.hidden = vis === "private";
    var note = $("#cvPrivateNote");
    if (note) note.hidden = vis !== "private";
  }

  async function openConversationDialog(presetProjectId) {
    $("#cvCreateError").hidden = true;
    $("#cvCreateForm").reset();
    var members = await ensureMembers();
    var self = state.me ? state.me.id : null;
    $("#cvParticipants").innerHTML = members.filter(function (m) { return m.id !== self; }).map(function (m) {
      return '<label class="nd-check"><input type="checkbox" name="cvParticipant" value="' + esc(m.id) + '" /> <span>' + esc(m.displayName) + " <em>" + esc(roleLabel(m.role)) + "</em></span></label>";
    }).join("") || '<p class="nd-hint">No other active members.</p>';
    try {
      if (!state.projects.length) {
        var data = await API.get("/api/projects");
        state.projects = data.projects || [];
      }
    } catch (error) { /* the dialog still works without project options */ }
    var select = $("#cvProject");
    select.innerHTML = '<option value="">No project</option>' + state.projects.map(function (p) {
      return '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>";
    }).join("");
    if (presetProjectId) select.value = presetProjectId;
    syncConversationVisibility();
    openModal($("#cvCreateDialog"));
  }

  async function createConversation(event) {
    event.preventDefault();
    var errorBox = $("#cvCreateError");
    errorBox.hidden = true;
    var title = $("#cvTitle").value.trim();
    var visibility = $("#cvVisibility").value === "private" ? "private" : "shared";
    var projectId = $("#cvProject").value;
    if (!title) { showFormError(errorBox, "Give the conversation a title."); $("#cvTitle").focus(); return; }
    var members = [];
    if (visibility === "shared") {
      members = $$("#cvParticipants input[type=checkbox]:checked").map(function (box) { return box.value; });
    }
    var body = { title: title, visibility: visibility };
    if (projectId) body.projectId = projectId;
    if (visibility === "shared" && members.length) body.members = members;
    var button = $("#cvCreateSubmit");
    button.disabled = true;
    try {
      var conv = await API.post("/api/conversations", body);
      closeModal($("#cvCreateDialog"));
      toast("Conversation created.");
      state.conversations = [];
      window.location.hash = "#/conversations/" + encodeURIComponent(conv.id);
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      showFormError(errorBox, (error && error.message) || "Could not create the conversation.");
      handleError(error, "Could not create the conversation.");
    } finally {
      button.disabled = false;
    }
  }

  function copilotCardHtml(projectId, conversationId) {
    var projectOptions = '<option value="">No project</option>' + state.projects.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === projectId ? " selected" : "") + ">" + esc(p.name) + "</option>";
    }).join("");
    var convOptions = '<option value="">No conversation</option>' + state.conversations.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (c.id === conversationId ? " selected" : "") + ">" + esc(c.title) + "</option>";
    }).join("");
    return '<details class="nd-adv nd-card nd-adv-card" style="margin-top:16px;">' +
      '<summary>Advanced settings <span class="nd-adv-note">Nexus Copilot</span></summary>' +
      '<div class="nd-adv-body">' +
        '<header class="nd-card-head"><div><h2>Nexus Copilot</h2><p>Read-only assistant. No external AI provider is configured in this build.</p></div><span class="nd-chip nd-chip-planned">Unconfigured provider</span></header>' +
        '<p class="nd-notice">Nexus Copilot does not generate AI answers here. It returns a local read-only response that lists the authorised context it used. It never writes or changes data.</p>' +
        '<form class="nd-form" data-form="copilot-ask">' +
          '<div class="nd-field"><label for="cpQuestion">Question</label><textarea id="cpQuestion" name="question" rows="2" maxlength="2000" required placeholder="Ask about a project or conversation…"></textarea></div>' +
          '<div class="nd-form-row">' +
            '<div class="nd-field"><label for="cpProject">Project context (optional)</label><select id="cpProject" name="projectId">' + projectOptions + "</select></div>" +
            '<div class="nd-field"><label for="cpConversation">Conversation context (optional)</label><select id="cpConversation" name="conversationId">' + convOptions + "</select></div>" +
          "</div>" +
          '<button class="nd-btn" type="submit">Ask Nexus Copilot</button>' +
        "</form>" +
        '<div id="cpResponse" class="nd-copilot-response" hidden></div>' +
      "</div>" +
    "</details>";
  }

  function renderConversationsView() {
    var host = $("#cvRoot");
    if (!host) return;
    var projectNames = {};
    state.projects.forEach(function (p) { projectNames[p.id] = p.name; });
    var rows = state.conversations.map(function (conv) {
      var vis = conv.visibility === "private"
        ? '<span class="nd-chip" data-state="unavailable">Private</span>'
        : '<span class="nd-chip" data-state="online">Shared</span>';
      var people = (conv.members || []).map(function (m) { return m.displayName; }).filter(Boolean);
      var meta = [];
      if (conv.projectId) meta.push("Project: " + (projectNames[conv.projectId] || conv.projectId));
      meta.push(people.length ? people.slice(0, 3).join(", ") + (people.length > 3 ? " +" + (people.length - 3) : "") : (conv.visibility === "private" ? "Only you" : "No other members"));
      meta.push((conv.messageCount || 0) + (conv.messageCount === 1 ? " message" : " messages"));
      var avatarName = (conv.members && conv.members[0] && conv.members[0].displayName) || conv.title || "?";
      return "<li>" +
        '<span class="nd-avatar nd-avatar-sm" aria-hidden="true">' + esc(initials(avatarName)) + "</span>" +
        '<span class="nd-rows-copy"><strong><a href="#/conversations/' + esc(conv.id) + '">' + esc(conv.title) + "</a></strong>" +
        '<span class="nd-rows-meta">' + esc(meta.join(" · ")) + "</span></span>" +
        vis +
      "</li>";
    }).join("");
    host.innerHTML =
      '<div class="nd-view-bar"><p class="nd-hint">Private chats are only visible to you. Shared chats include the people you choose.</p>' +
        '<button class="nd-btn" type="button" data-action="open-conversation-dialog">New chat</button></div>' +
      '<section class="nd-card" style="margin-top:16px;">' +
        '<header class="nd-card-head"><div><h2>Your chats</h2><p>Messages between the two of you, or just with yourself.</p></div></header>' +
        (rows ? '<ul class="nd-rows nd-conv-list" id="cvList">' + rows + "</ul>" : '<div id="cvList"><div class="nd-empty"><strong>No chats yet</strong><p>Start a private or shared chat.</p></div></div>') +
      "</section>" +
      copilotCardHtml("", "");
  }

  async function loadConversationsView() {
    var host = $("#cvRoot");
    if (!host) return;
    host.innerHTML = '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    try {
      var results = await Promise.all([API.get("/api/conversations"), API.get("/api/projects")]);
      state.conversations = results[0].conversations || [];
      state.projects = results[1].projects || [];
      if (state.view === "conversations") renderConversationsView();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Chats could not load</strong><p>' + esc((error && error.message) || "The request failed.") + "</p></div></section>";
      handleError(error, "Could not load chats.");
    }
  }

  async function openConversation(conversationId) {
    state.conversationId = conversationId;
    state.conversation = null;
    state.conversationMessages = [];
    state.conversationAttachments = [];
    state.messageAttachments = {};
    state.replyTo = null;
    showView("conversation", { focus: false });
    $("#ndTitle").textContent = "Chat";
    $("#ndSubtitle").textContent = "Loading chat…";
    var host = $("#cdRoot");
    host.innerHTML = '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    try {
      var conv = await API.get("/api/conversations/" + encodeURIComponent(conversationId));
      var messages = await API.get("/api/conversations/" + encodeURIComponent(conversationId) + "/messages");
      var attachments = await API.get("/api/attachments?conversationId=" + encodeURIComponent(conversationId));
      state.conversation = conv;
      state.conversationMessages = messages.messages || [];
      state.conversationAttachments = attachments.attachments || [];
      state.messageAttachments = {};
      await Promise.all(state.conversationMessages.map(function (msg) {
        return API.get("/api/attachments?messageId=" + encodeURIComponent(msg.id)).then(function (data) {
          state.messageAttachments[msg.id] = data.attachments || [];
        }).catch(function () {
          state.messageAttachments[msg.id] = [];
        });
      }));
      renderConversation();
      $("#ndTitle").textContent = "Chat";
      $("#ndSubtitle").textContent = conv.visibility === "private" ? "Private chat" : "Shared chat";
      document.title = conv.title + " — Nexus Labs";
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (error.status === 403) {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>You do not have access to this conversation.</strong><p>The API refused this request. Private conversations are visible only to their participants.</p></div></section>';
      } else if (error.status === 404) {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Conversation not found.</strong><p>This conversation does not exist or was removed.</p></div></section>';
      } else {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Chat could not load</strong><p>' + esc((error && error.message) || "The request failed.") + "</p></div></section>";
        handleError(error, "Could not load this chat.");
      }
    }
  }

  function renderConversation() {
    var conv = state.conversation;
    if (!conv) return;
    var host = $("#cdRoot");
    var vis = conv.visibility === "private"
      ? '<span class="nd-chip" data-state="unavailable">Private</span>'
      : '<span class="nd-chip" data-state="online">Shared</span>';
    var memberNames = (conv.members || []).map(function (m) { return m.displayName; }).filter(Boolean).join(", ");
    var messagesById = {};
    state.conversationMessages.forEach(function (msg) { messagesById[msg.id] = msg; });
    var messagesHtml = state.conversationMessages.length ? state.conversationMessages.map(function (msg) {
      var atts = state.messageAttachments[msg.id] || [];
      var parent = msg.parentId ? messagesById[msg.parentId] : null;
      var replyHtml = msg.parentId
        ? '<blockquote class="nd-msg-reply"><strong>' + esc(parent ? (parent.senderName || "Unknown sender") : "Earlier message") + "</strong> " +
            esc(parent ? String(parent.body || "").slice(0, 200) : "Reply to an earlier message.") + "</blockquote>"
        : "";
      return '<article class="nd-msg" data-message-id="' + esc(msg.id) + '">' +
        '<span class="nd-avatar nd-avatar-sm nd-msg-avatar" aria-hidden="true">' + esc(initials(msg.senderName || "?")) + "</span>" +
        '<div class="nd-msg-main">' +
          '<header class="nd-msg-head"><strong>' + esc(msg.senderName || "Unknown sender") + "</strong>" +
          '<time datetime="' + esc(msg.createdAt) + '">' + esc(dateTime(msg.createdAt)) + "</time>" +
          '<button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="message-reply" data-message-id="' + esc(msg.id) + '">Reply</button></header>' +
          replyHtml +
          '<div class="nd-msg-body">' + esc(msg.body || "") + "</div>" +
          (atts.length ? '<ul class="nd-file-list">' + atts.map(attachmentHtml).join("") + "</ul>" : "") +
        "</div>" +
      "</article>";
    }).join("") : '<div class="nd-empty nd-empty-compact"><strong>No messages yet</strong><p>Send the first message below.</p></div>';
    var convFiles = state.conversationAttachments.length
      ? '<ul class="nd-file-list">' + state.conversationAttachments.map(attachmentHtml).join("") + "</ul>"
      : '<p class="nd-hint">No files shared in this conversation yet.</p>';
    var projectLink = conv.projectId ? '<a href="#/projects/' + esc(conv.projectId) + '">Open project</a>' : "";
    var peopleText = conv.visibility === "private"
      ? "Only you can see this conversation"
      : (memberNames ? "Shared with " + memberNames : "Shared conversation");

    host.innerHTML =
      '<a class="nd-back" href="#/conversations"><span aria-hidden="true">←</span> All chats</a>' +
      '<div class="nd-hub-head nd-chat-head" style="margin-top:10px;">' +
        '<div><p class="nd-label">Chat</p><h2>' + esc(conv.title) + "</h2>" +
        '<p class="nd-hint">' + esc(peopleText) + (projectLink ? " · " + projectLink : "") + "</p></div>" +
        vis +
      "</div>" +
      '<section class="nd-card nd-chat-card" style="margin-top:16px;">' +
        '<header class="nd-card-head"><div><h2>Messages</h2><p>Replies quote the message they answer.</p></div></header>' +
        '<div class="nd-msg-list" id="cvMessages">' + messagesHtml + "</div>" +
        '<div class="nd-composer">' +
          (state.replyTo
            ? '<div class="nd-reply-banner"><span>Replying to <strong>' + esc(state.replyTo.senderName) + "</strong>: " + esc(String(state.replyTo.body || "").slice(0, 120)) + '</span><button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="message-reply-cancel">Cancel reply</button></div>'
            : "") +
          '<form class="nd-form" data-form="message-send">' +
            '<div class="nd-field"><label for="cvMsgBody">Write a message</label><textarea id="cvMsgBody" name="body" rows="3" maxlength="4000" required placeholder="Write a message…"></textarea></div>' +
            '<div class="nd-composer-row">' +
              '<div class="nd-field nd-attach-field"><label for="cvMsgFile">Attach a file (optional)</label><input id="cvMsgFile" type="file" name="file" /></div>' +
              '<button class="nd-btn" type="submit">Send message</button>' +
            "</div>" +
            '<div class="nd-error nd-alert" id="cvComposerError" role="alert" hidden style="margin:0;"></div>' +
          "</form>" +
        "</div>" +
      "</section>" +
      '<section class="nd-card" style="margin-top:16px;">' +
        '<header class="nd-card-head"><div><h2>Files</h2><p>Files shared here. Downloads stay private to people in this conversation.</p></div></header>' +
        convFiles +
        '<form class="nd-form" data-form="file-upload-conversation" style="margin-top:16px;">' +
          '<div class="nd-field"><label for="cvFileInput">Upload a file</label><input id="cvFileInput" type="file" name="file" required /></div>' +
          '<p class="nd-hint">Allowed: PDF, JavaScript, JSON, XML, images and text. Maximum 5 MiB.</p>' +
          '<button class="nd-btn nd-btn-quiet" type="submit">Upload to conversation</button>' +
        "</form>" +
      "</section>" +
      '<details class="nd-adv nd-card nd-adv-card" style="margin-top:16px;">' +
        '<summary>Advanced settings <span class="nd-adv-note">Nexus Copilot</span></summary>' +
        '<div class="nd-adv-body">' +
          '<header class="nd-card-head"><div><h2>Ask Nexus Copilot</h2><p>Read-only and limited to this conversation. No external AI provider is configured.</p></div><span class="nd-chip nd-chip-planned">Unconfigured provider</span></header>' +
          '<form class="nd-form" data-form="copilot-ask" data-conversation-id="' + esc(conv.id) + '">' +
            '<div class="nd-field"><label for="cvCopilotQuestion">Question about this conversation</label><textarea id="cvCopilotQuestion" name="question" rows="2" maxlength="2000" required></textarea></div>' +
            '<button class="nd-btn" type="submit">Ask Nexus Copilot</button>' +
          "</form>" +
          '<div id="cvCopilotResponse" class="nd-copilot-response" hidden></div>' +
        "</div>" +
      "</details>";
  }

  function renderCopilotResult(box, result) {
    if (!box) return;
    var sources = (result.sources || []).map(function (s) {
      var label = s.name || s.id || "";
      return "<li>" + esc(s.type) + (label ? " — " + esc(label) : "") + "</li>";
    }).join("");
    var provider = result.provider || "unconfigured";
    var providerLine = "Provider: " + provider + (result.configured === true ? "" : " (no external AI provider connected)") + " · read-only: " + (result.readOnly === false ? "no" : "yes");
    box.hidden = false;
    box.innerHTML =
      '<div class="nd-copilot-answer">' +
        '<p class="nd-label">Read-only response · no external AI provider configured</p>' +
        "<p>" + esc(result.answer || "No answer returned.") + "</p>" +
        '<p class="nd-hint">' + esc(providerLine) + "</p>" +
        '<p class="nd-hint">Context items used: ' + esc(result.contextCount || 0) + "</p>" +
        (sources ? '<p class="nd-label" style="margin-top:8px;">Sources</p><ul class="nd-source-list">' + sources + "</ul>" : "") +
      "</div>";
  }

  async function askCopilotInline(question, conversationId) {
    var box = document.getElementById("cvCopilotResponse");
    if (box) { box.hidden = false; box.innerHTML = '<p class="nd-hint">Asking Nexus Copilot…</p>'; }
    try {
      var result = await API.post("/api/copilot/ask", { question: question, conversationId: conversationId });
      renderCopilotResult(document.getElementById("cvCopilotResponse"), result);
    } catch (error) {
      if (box) box.innerHTML = '<p class="nd-error">' + esc((error && error.message) || "Nexus Copilot is unavailable.") + "</p>";
    }
  }

  async function askCopilot(form) {
    var question = String(formValue(form, "question") || "").trim();
    var conversationId = form.getAttribute("data-conversation-id") || "";
    var projectId = form.getAttribute("data-project-id") || "";
    var convSelect = form.querySelector("[name=conversationId]");
    if (convSelect) conversationId = convSelect.value;
    var projectSelect = form.querySelector("[name=projectId]");
    if (projectSelect) projectId = projectSelect.value;
    var box = conversationId ? document.getElementById("cvCopilotResponse") : document.getElementById("cpResponse");
    if (!question) { toast("Enter a question for Nexus Copilot.", "error"); return; }
    if (box) { box.hidden = false; box.innerHTML = '<p class="nd-hint">Asking Nexus Copilot…</p>'; }
    var button = form.querySelector("button[type=submit]");
    if (button) button.disabled = true;
    try {
      var body = { question: question };
      if (projectId) body.projectId = projectId;
      if (conversationId) body.conversationId = conversationId;
      var result = await API.post("/api/copilot/ask", body);
      renderCopilotResult(box, result);
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (box) box.innerHTML = '<p class="nd-error">' + esc((error && error.message) || "Nexus Copilot is unavailable.") + "</p>";
      handleError(error, "Nexus Copilot is unavailable.");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function sendMessage(form) {
    var conversationId = state.conversationId;
    if (!conversationId) return;
    var bodyEl = form.querySelector("[name=body]");
    var fileEl = form.querySelector("input[type=file]");
    var body = String(bodyEl.value || "").trim();
    var errorBox = document.getElementById("cvComposerError");
    if (errorBox) errorBox.hidden = true;
    if (!body) {
      if (errorBox) showFormError(errorBox, "Write a message first.");
      else toast("Write a message first.", "error");
      bodyEl.focus();
      return;
    }
    var file = fileEl && fileEl.files && fileEl.files[0] ? fileEl.files[0] : null;
    var uploadProblem = file ? attachmentError(file) : null;
    if (uploadProblem) {
      if (errorBox) showFormError(errorBox, uploadProblem);
      else toast(uploadProblem, "error");
      return;
    }
    var button = form.querySelector("button[type=submit]");
    if (button) button.disabled = true;
    try {
      var payload = { body: body };
      if (state.replyTo && state.replyTo.id) payload.parentId = state.replyTo.id;
      var message = await API.post("/api/conversations/" + encodeURIComponent(conversationId) + "/messages", payload);
      state.replyTo = null;
      state.messageAttachments[message.id] = [];
      state.conversationMessages.push(message);
      if (state.conversation) state.conversation.messageCount = state.conversationMessages.length;
      var uploadError = null;
      if (file) {
        try {
          await uploadAttachment("messageId=" + encodeURIComponent(message.id), file);
          var atts = await API.get("/api/attachments?messageId=" + encodeURIComponent(message.id));
          state.messageAttachments[message.id] = atts.attachments || [];
        } catch (failure) {
          uploadError = failure;
        }
      }
      renderConversation();
      if (uploadError) {
        var freshError = document.getElementById("cvComposerError");
        var uploadMessage = "Message sent, but the file failed: " + ((uploadError && uploadError.message) || "upload failed.");
        if (freshError) showFormError(freshError, uploadMessage);
        handleError(uploadError, uploadMessage);
      } else {
        toast("Message sent.");
      }
      var nexus = /^@nexus\b/i.exec(body);
      if (nexus) {
        var question = body.slice(nexus[0].length).trim() || body;
        await askCopilotInline(question, conversationId);
      }
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (errorBox) showFormError(errorBox, (error && error.message) || "Could not send the message.");
      handleError(error, "Could not send the message.");
    } finally {
      if (button && document.body.contains(button)) button.disabled = false;
    }
  }

  async function uploadConversationFile(form) {
    var conversationId = state.conversationId;
    var input = form.querySelector("input[type=file]");
    var file = input && input.files && input.files[0] ? input.files[0] : null;
    var problem = attachmentError(file);
    if (problem) { toast(problem, "error"); return; }
    try {
      await uploadAttachment("conversationId=" + encodeURIComponent(conversationId), file);
      var data = await API.get("/api/attachments?conversationId=" + encodeURIComponent(conversationId));
      state.conversationAttachments = data.attachments || [];
      renderConversation();
      toast("File uploaded.");
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not upload the file.");
    }
  }

  async function uploadProjectFile(form) {
    var projectId = form.getAttribute("data-project-id");
    var input = form.querySelector("input[type=file]");
    var file = input && input.files && input.files[0] ? input.files[0] : null;
    var problem = attachmentError(file);
    if (problem) { toast(problem, "error"); return; }
    try {
      await uploadAttachment("projectId=" + encodeURIComponent(projectId), file);
      toast("File uploaded.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not upload the file.");
    }
  }

  /* ---------------------------------------------------------------- search */
  function searchItemHtml(kind, item) {
    if (kind === "projects") {
      return '<li><span class="nd-rows-copy"><strong><a href="#/projects/' + esc(item.id) + '">' + esc(item.name) + "</a></strong>" +
        (item.description ? '<span class="nd-rows-meta">' + esc(item.description) + "</span>" : "") + "</span></li>";
    }
    if (kind === "conversations") {
      return '<li><span class="nd-rows-copy"><strong><a href="#/conversations/' + esc(item.id) + '">' + esc(item.title) + "</a></strong></span></li>";
    }
    if (kind === "messages") {
      var convHref = item.conversationId ? "#/conversations/" + encodeURIComponent(item.conversationId) : null;
      var bodyText = esc(item.body || "");
      return '<li><span class="nd-rows-copy"><span>' +
        (convHref ? '<a href="' + convHref + '">' + bodyText + "</a>" : bodyText) +
        "</span>" +
        (item.conversationTitle ? '<span class="nd-rows-meta">Conversation: ' + esc(item.conversationTitle) + "</span>" : "") +
        "</span></li>";
    }
    if (kind === "files") {
      return '<li><span class="nd-rows-copy"><strong><a href="/api/attachments/' + esc(item.id) + '/download" download>' + esc(item.filename) + "</a></strong></span></li>";
    }
    var projectHref = item.projectId ? "#/projects/" + encodeURIComponent(item.projectId) : null;
    var projectMeta = item.projectName ? '<span class="nd-rows-meta">Project: ' + esc(item.projectName) + "</span>" : "";
    if (kind === "handoffs") {
      return '<li><span class="nd-rows-copy"><strong>' +
        (projectHref ? '<a href="' + projectHref + '">' + esc(item.title) + "</a>" : esc(item.title)) +
        "</strong>" + projectMeta + "</span></li>";
    }
    if (kind === "feedback") {
      var feedbackText = esc(item.message || "");
      return '<li><span class="nd-rows-copy"><span>' +
        (projectHref ? '<a href="' + projectHref + '">' + feedbackText + "</a>" : feedbackText) +
        "</span>" + projectMeta + "</span></li>";
    }
    if (kind === "decisions") {
      return '<li><span class="nd-rows-copy"><strong>' +
        (projectHref ? '<a href="' + projectHref + '">' + esc(item.title) + "</a>" : esc(item.title)) +
        "</strong>" + projectMeta + "</span></li>";
    }
    return "";
  }

  function renderSearchResults() {
    var host = document.getElementById("srResults");
    if (!host) return;
    if (state.searchError) {
      host.innerHTML = '<p class="nd-error" role="alert">' + esc(state.searchError) + "</p>";
      return;
    }
    if (!state.searchResults) {
      host.innerHTML = '<p class="nd-hint nd-search-hint">Search projects, conversations, messages, files, handoffs, feedback and decisions. You only see what you have access to.</p>';
      return;
    }
    var groups = [
      ["projects", "Projects"],
      ["conversations", "Conversations"],
      ["messages", "Messages"],
      ["files", "Files"],
      ["handoffs", "Handoffs"],
      ["feedback", "Feedback"],
      ["decisions", "Decisions"]
    ];
    var total = 0;
    var html = "";
    groups.forEach(function (group) {
      var items = state.searchResults[group[0]] || [];
      total += items.length;
      if (!items.length) return;
      html += '<section class="nd-search-group" data-group="' + group[0] + '"><h3>' + group[1] + ' <span class="nd-hint">(' + items.length + ')</span></h3><ul class="nd-rows">' +
        items.map(function (item) { return searchItemHtml(group[0], item); }).join("") + "</ul></section>";
    });
    host.innerHTML = total
      ? html
      : '<div class="nd-empty"><strong>No results</strong><p>Nothing you can access matches “' + esc(state.searchQuery) + '”. Try a shorter word or check the spelling.</p></div>';
  }

  function renderSearchView() {
    var host = $("#srRoot");
    if (!host) return;
    host.innerHTML =
      '<section class="nd-card nd-search-card">' +
        '<form class="nd-form" data-form="search">' +
          '<div class="nd-search-row">' +
            '<div class="nd-field"><label for="srQuery">What are you looking for?</label><input id="srQuery" name="q" type="search" maxlength="200" value="' + esc(state.searchQuery || "") + '" placeholder="Project, conversation, message or file name" /></div>' +
            '<button class="nd-btn" type="submit">Search</button>' +
          "</div>" +
        "</form>" +
        '<div id="srResults" class="nd-search-results" style="margin-top:16px;"></div>' +
      "</section>";
    renderSearchResults();
  }

  async function runSearch(form) {
    var query = formValue(form, "q");
    state.searchError = null;
    var host = document.getElementById("srResults");
    if (!query) {
      state.searchQuery = "";
      state.searchResults = null;
      state.searchError = "Enter a search term.";
      renderSearchResults();
      return;
    }
    state.searchQuery = query;
    if (host) host.innerHTML = '<div class="nd-skeleton"><span></span><span></span><span></span></div>';
    try {
      var data = await API.get("/api/search?q=" + encodeURIComponent(query));
      state.searchResults = data;
      renderSearchResults();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      state.searchResults = null;
      state.searchError = (error && error.message) || "Search failed.";
      renderSearchResults();
      handleError(error, "Search failed.");
    }
  }

  /* ---------------------------------------------------------- project workspace */
  async function openProject(projectId, tab) {
    state.projectId = projectId;
    state.project = null;
    var allowedTabs = PROJECT_TABS.map(function (entry) { return entry[0]; });
    state.projectTab = allowedTabs.indexOf(tab) !== -1 ? tab : "overview";
    state.projectTabData = {};
    showView("project", { focus: false });
    $("#ndTitle").textContent = "Project";
    $("#ndSubtitle").textContent = "Loading project…";
    var host = $("#pdRoot");
    host.innerHTML = '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    try {
      var project = await API.get("/api/projects/" + encodeURIComponent(projectId));
      state.project = project;
      renderProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (error.status === 403) {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>You do not have access to this project.</strong><p>The API refused this request. Ask a project member to add you.</p></div></section>';
      } else if (error.status === 404) {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Project not found.</strong><p>This project does not exist or was removed.</p></div></section>';
      } else {
        host.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>Project could not load</strong><p>' + esc((error && error.message) || "The request failed.") + "</p></div></section>";
        handleError(error, "Could not load this project.");
      }
    }
  }

  function renderProject() {
    var project = state.project;
    if (!project) return;
    var host = $("#pdRoot");
    var status = projectStatus(project.status);
    $("#ndTitle").textContent = project.name;
    $("#ndSubtitle").textContent = "Project" + (project.status === "active" ? " · Active" : project.status === "paused" ? " · Paused" : " · Completed");
    document.title = project.name + " — Nexus Labs";
    var tabs = PROJECT_TABS.map(function (tab) {
      var selected = tab[0] === state.projectTab;
      return '<button class="nd-tab" type="button" role="tab" data-action="project-tab" data-tab="' + tab[0] + '" aria-selected="' + (selected ? "true" : "false") + '">' + esc(tab[1]) + "</button>";
    }).join("");
    host.innerHTML =
      '<a class="nd-back" href="#/projects"><span aria-hidden="true">←</span> All projects</a>' +
      '<div class="nd-project-bar" style="margin-top:10px;">' +
        '<div><p class="nd-label">Project</p><h2 class="nd-project-title">' + esc(project.name) + "</h2>" +
          '<p class="nd-project-summary">' + esc(project.description || project.vision || "Project workspace") + "</p></div>" +
        '<span class="nd-chip" data-state="' + status[1] + '" id="pdStatus">' + esc(status[0]) + "</span>" +
      "</div>" +
      '<div class="nd-tabs" role="tablist" aria-label="Project sections">' + tabs + "</div>" +
      '<div id="pdTab" class="nd-tab-panel" role="tabpanel">' + projectTabHtml() + "</div>";
    loadProjectTab();
  }

  function renderProjectTab() {
    var panel = $("#pdTab");
    if (!panel || !state.project) return;
    panel.innerHTML = projectTabHtml();
  }

  async function loadProjectTab() {
    var project = state.project;
    if (!project || !project.id) return;
    var tab = state.projectTab;
    if (tab === "intelligence") { renderProjectTab(); return; }
    if (tab === "overview") {
      await ensureMembers();
      if (state.projectTab === "overview" && state.project) renderProjectTab();
      return;
    }
    var panel = $("#pdTab");
    if (panel) panel.innerHTML = '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    try {
      if (tab === "conversations") {
        var convs = await API.get("/api/conversations");
        state.projectTabData.conversations = (convs.conversations || []).filter(function (c) { return c.projectId === project.id; });
      } else if (tab === "files") {
        var files = await API.get("/api/attachments?projectId=" + encodeURIComponent(project.id));
        state.projectTabData.files = files.attachments || [];
      } else if (tab === "previews") {
        var res = await Promise.all([API.get("/api/previews/servers"), API.get("/api/previews")]);
        var name = String(project.name || "").trim().toLowerCase();
        var matchesProject = function (item) {
          if (item.projectId) return item.projectId === project.id;
          return String(item.projectName || "").trim().toLowerCase() === name;
        };
        state.projectTabData.previews = {
          servers: (res[0].servers || []).filter(matchesProject),
          previews: (res[1].previews || []).filter(matchesProject)
        };
      } else if (tab === "handoffs") {
        var h = await API.get("/api/projects/" + encodeURIComponent(project.id) + "/handoffs");
        state.projectTabData.handoffs = h.handoffs || [];
      } else if (tab === "feedback") {
        var f = await API.get("/api/projects/" + encodeURIComponent(project.id) + "/feedback");
        state.projectTabData.feedback = f.feedback || [];
      } else if (tab === "decisions") {
        var d = await API.get("/api/projects/" + encodeURIComponent(project.id) + "/decisions");
        state.projectTabData.decisions = d.decisions || [];
      } else if (tab === "activity") {
        var results = await Promise.all([
          API.get("/api/projects/" + encodeURIComponent(project.id) + "/handoffs"),
          API.get("/api/projects/" + encodeURIComponent(project.id) + "/feedback"),
          API.get("/api/projects/" + encodeURIComponent(project.id) + "/decisions"),
          API.get("/api/conversations")
        ]);
        state.projectTabData.activity = buildActivity(
          results[0].handoffs || [],
          results[1].feedback || [],
          results[2].decisions || [],
          (results[3].conversations || []).filter(function (c) { return c.projectId === project.id; })
        );
      }
      if (state.projectTab === tab && state.project) renderProjectTab();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      if (error.status === 403 || error.status === 404) {
        if (panel) panel.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>This section is not available.</strong><p>' + esc((error && error.message) || "Access denied.") + "</p></div></section>";
        return;
      }
      if (panel) panel.innerHTML = '<section class="nd-card"><div class="nd-empty"><strong>This section could not load</strong><p>' + esc((error && error.message) || "The request failed.") + "</p></div></section>";
      handleError(error, "Could not load this project section.");
    }
  }

  async function reloadProject() {
    if (!state.projectId) return;
    try {
      state.project = await API.get("/api/projects/" + encodeURIComponent(state.projectId));
      state.projectTabData = {};
      if (state.view === "project") renderProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not refresh the project.");
    }
  }

  function projectTabHtml() {
    var project = state.project;
    if (!project) return "";
    var tab = state.projectTab;
    if (tab === "overview") return projectOverviewHtml(project);
    if (tab === "intelligence") return projectIntelligenceHtml();
    if (tab === "conversations") return projectConversationsHtml(project);
    if (tab === "files") return projectFilesHtml(project);
    if (tab === "previews") return projectPreviewsHtml();
    if (tab === "handoffs") return projectHandoffsHtml(project);
    if (tab === "feedback") return projectFeedbackHtml(project);
    if (tab === "decisions") return projectDecisionsHtml(project);
    if (tab === "activity") return projectActivityHtml();
    return "";
  }

  function projectOverviewHtml(project) {
    var isWorkspaceOwner = state.me && state.me.role === "owner";
    var members = project.members || [];
    var memberIds = members.map(function (m) { return m.id; });
    var candidates = state.members.filter(function (m) { return memberIds.indexOf(m.id) === -1; });
    var folders = project.folders || [];
    var status = projectStatus(project.status);

    var membersHtml = members.map(function (m) {
      var canRemove = isWorkspaceOwner && m.role !== "owner";
      return "<li>" +
        '<span class="nd-avatar" aria-hidden="true">' + esc(initials(m.displayName)) + "</span>" +
        '<span class="nd-member-copy"><strong>' + esc(m.displayName) + "</strong><span>" + esc(m.email || "") + " · " + esc(roleLabel(m.role)) + "</span></span>" +
        (canRemove ? '<span class="nd-rows-actions"><button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="pj-remove-member" data-project-id="' + esc(project.id) + '" data-user-id="' + esc(m.id) + '" data-name="' + esc(m.displayName) + '">Remove</button></span>' : "") +
      "</li>";
    }).join("");

    var addMemberHtml = "";
    if (isWorkspaceOwner && candidates.length) {
      addMemberHtml = '<form class="nd-inline-form" data-form="pj-add-member" data-project-id="' + esc(project.id) + '">' +
        '<select name="userId" aria-label="Choose a member to add">' + candidates.map(function (m) {
          return '<option value="' + esc(m.id) + '">' + esc(m.displayName) + "</option>";
        }).join("") + "</select>" +
        '<button class="nd-btn nd-btn-sm" type="submit">Add member</button>' +
      "</form>";
    }

    var foldersHtml = folders.length ? '<ul class="nd-rows">' + folders.map(function (folder) {
      var device = state.devices.filter(function (d) { return d.id === folder.deviceId; })[0];
      var deviceName = folder.deviceName || (device ? device.displayName : null) || "Unknown computer";
      var pathHtml = folder.localPath
        ? '<span class="nd-mono">' + esc(folder.localPath) + "</span>"
        : '<span class="nd-hint">Path hidden — visible only on the owning device account.</span>';
      return "<li>" +
        '<span class="nd-rows-copy"><strong>' + esc(deviceName) + "</strong>" + pathHtml + "</span>" +
        '<span class="nd-rows-actions"><button class="nd-btn nd-btn-quiet nd-btn-sm" type="button" data-action="pj-remove-folder" data-project-id="' + esc(project.id) + '" data-folder-id="' + esc(folder.id) + '">Remove</button></span>' +
      "</li>";
    }).join("") + "</ul>" : '<div class="nd-empty nd-empty-compact"><strong>No folders mapped</strong><p>Folders are specific to the computer that owns them. Use Nexus Link on that computer to select one.</p></div>';

    var statusOptions = [["active", "Active"], ["paused", "Paused"], ["completed", "Completed"]].map(function (opt) {
      return '<option value="' + opt[0] + '"' + (project.status === opt[0] ? " selected" : "") + ">" + opt[1] + "</option>";
    }).join("");
    var folderButton = nativePickerAvailable()
      ? '<button class="nd-btn nd-btn-sm" type="button" data-action="pj-pick-folder" data-project-id="' + esc(project.id) + '">Select folder with Nexus Link</button>'
      : '<button class="nd-btn nd-btn-sm" type="button" disabled data-action="pj-pick-folder" data-project-id="' + esc(project.id) + '" title="Open this dashboard from Nexus Link on the computer to use the native folder picker.">Select folder with Nexus Link</button>';

    return '<div class="nd-grid nd-grid-2">' +
      '<section class="nd-card">' +
        '<header class="nd-card-head"><div><h2>About this project</h2><p>' + esc(project.description || "No description yet.") + "</p></div>" +
          '<span class="nd-chip" data-state="' + status[1] + '">' + esc(status[0]) + "</span></header>" +
        (project.vision ? '<p class="nd-notice">' + esc(project.vision) + "</p>" : "") +
        progressHtml(project) +
        '<dl class="nd-dl" style="margin-top:14px;">' +
          dlRow("Created", esc(dateTime(project.createdAt))) +
          dlRow("Updated", esc(dateTime(project.updatedAt))) +
        "</dl>" +
      "</section>" +
      '<section class="nd-card">' +
        '<header class="nd-card-head"><div><h2>People</h2><p>Everyone here can work in the project. Only the workspace owner can add or remove people.</p></div></header>' +
        '<ul class="nd-members">' + (membersHtml || "<li>No members.</li>") + "</ul>" +
        addMemberHtml +
      "</section>" +
    "</div>" +
    '<details class="nd-adv nd-card nd-adv-card" style="margin-top:16px;">' +
      '<summary>Advanced settings <span class="nd-adv-note">Optional</span></summary>' +
      '<div class="nd-adv-body">' +
        '<h3 class="nd-subhead">Project status</h3>' +
        '<form class="nd-inline-form" data-form="pj-status" data-project-id="' + esc(project.id) + '">' +
          '<label class="nd-label" for="pjStatusSelect">Current status</label>' +
          '<select id="pjStatusSelect" name="status">' + statusOptions + "</select>" +
          '<button class="nd-btn nd-btn-sm" type="submit">Update status</button>' +
        "</form>" +
        '<div class="nd-adv-section">' +
          '<div class="nd-card-head"><div><h3 class="nd-subhead">Shared folders</h3><p class="nd-hint">Folders are stored per computer, so a path on one computer is never assumed to exist on another.</p></div>' + folderButton + "</div>" +
          (nativePickerAvailable() ? "" : '<p class="nd-hint" style="margin-bottom:12px;">Native folder selection is available only when this dashboard is opened from Nexus Link. There is no manual path field.</p>') +
          foldersHtml +
        "</div>" +
        (isWorkspaceOwner
          ? '<div class="nd-adv-section nd-danger-zone"><div><h3 class="nd-subhead">Delete project</h3><p class="nd-hint">Permanently removes this project and its workspace records.</p></div>' +
              '<button class="nd-btn nd-btn-danger nd-btn-sm" type="button" data-action="pj-delete" data-project-id="' + esc(project.id) + '" data-name="' + esc(project.name) + '">Delete project</button></div>'
          : "") +
      "</div>" +
    "</details>";
  }

  function projectConversationsHtml(project) {
    var list = state.projectTabData.conversations;
    if (!list) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    var rows = list.map(function (conv) {
      return "<li>" +
        '<span class="nd-rows-copy"><strong><a href="#/conversations/' + esc(conv.id) + '">' + esc(conv.title) + "</a></strong>" +
        '<span class="nd-rows-meta">' + esc(conv.messageCount || 0) + (conv.messageCount === 1 ? " message" : " messages") + "</span></span>" +
        (conv.visibility === "private" ? '<span class="nd-chip" data-state="unavailable">Private</span>' : '<span class="nd-chip" data-state="online">Shared</span>') +
      "</li>";
    }).join("");
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Chat</h2><p>Project chats you can open.</p></div>' +
        '<button class="nd-btn" type="button" data-action="open-conversation-dialog" data-project-id="' + esc(project.id) + '">New chat</button></header>' +
      (rows ? '<ul class="nd-rows nd-conv-list">' + rows + "</ul>" : '<div class="nd-empty"><strong>No chats yet</strong><p>Start a chat and link it to this project.</p></div>') +
    "</section>";
  }

  function projectFilesHtml(project) {
    var files = state.projectTabData.files;
    if (!files) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    var rows = files.map(function (item) { return attachmentHtml(item); }).join("");
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Files</h2><p>Uploads shared with people in this project.</p></div></header>' +
      (rows ? '<ul class="nd-file-list">' + rows + "</ul>" : '<div class="nd-empty"><strong>No files yet</strong><p>Upload a file to share it with project members.</p></div>') +
      '<form class="nd-form nd-form-card" data-form="file-upload-project" data-project-id="' + esc(project.id) + '" style="margin-top:16px;">' +
        '<div class="nd-field"><label for="pdFileInput">Upload a file</label><input id="pdFileInput" type="file" name="file" required /></div>' +
        '<p class="nd-hint">Allowed: PDF, JavaScript, JSON, XML, images and text. Maximum 5 MiB.</p>' +
        '<button class="nd-btn nd-btn-quiet" type="submit">Upload to project</button>' +
      "</form>" +
    "</section>";
  }

  function projectPreviewsHtml() {
    var data = state.projectTabData.previews;
    if (!data) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    var servers = data.servers || [];
    var previews = data.previews || [];
    var serverHtml = servers.length ? '<ul class="nd-preview-list">' + servers.map(function (s) {
      return '<li class="nd-preview-item"><div class="nd-pv-copy"><strong>' + esc(s.projectName) + "</strong>" +
        '<span class="nd-pv-meta">' + esc(s.deviceName || "Unknown computer") + "</span></div></li>";
    }).join("") + "</ul>" : '<p class="nd-hint">No local preview is set up for this project yet.</p>';
    var previewHtml = previews.length ? '<ul class="nd-preview-list">' + previews.map(function (p) {
      var link = state.previewLinks[p.id];
      var canOpen = p.status === "active" && p.publisherConnected && link;
      return '<li class="nd-preview-item">' +
        '<div class="nd-pv-copy"><div class="nd-pv-top"><strong>' + esc(p.projectName) + "</strong>" + previewStatusChip(p.status) + "</div>" +
        '<span class="nd-pv-meta">' + esc(p.deviceName || "Unknown computer") + " · " +
          (p.publisherConnected ? "Preview connection ready" : "Nexus Link not connected") +
          " · expires " + esc(dateTime(p.expiresAt)) + "</span></div>" +
        (canOpen ? '<div class="nd-pv-actions"><a class="nd-btn nd-btn-sm" href="' + esc(link.url) + '" target="_blank" rel="noopener">Open preview</a></div>' : "") +
      "</li>";
    }).join("") + "</ul>" : '<p class="nd-hint">No preview session has been shared for this project yet.</p>';
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Preview</h2><p>Previews linked to this project. Share or manage them from Shared Work.</p></div>' +
        '<a class="nd-btn nd-btn-quiet nd-btn-sm" href="#/shared">Open Shared Work</a></header>' +
      '<h3 class="nd-subhead">Your previews</h3>' + serverHtml +
      '<h3 class="nd-subhead" style="margin-top:18px;">Shared previews</h3>' + previewHtml +
    "</section>";
  }

  function projectHandoffsHtml(project) {
    var list = state.projectTabData.handoffs;
    if (!list) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    var cards = list.map(function (h) {
      var chip;
      if (h.status === "completed") {
        chip = '<span class="nd-chip" data-state="online">Completed · finished</span>';
      } else if (h.status === "received") {
        chip = '<span class="nd-chip" data-state="awaiting_approval">Received · acknowledged</span>';
      } else {
        chip = '<span class="nd-chip" data-state="unavailable">Open · waiting to be received</span>';
      }
      var action = "";
      if (h.status === "open") {
        action = '<button class="nd-btn nd-btn-sm" type="button" data-action="handoff-advance" data-project-id="' + esc(project.id) + '" data-handoff-id="' + esc(h.id) + '" data-step="receive">Receive handoff</button>';
      }
      if (h.status === "received") {
        action = '<button class="nd-btn nd-btn-sm" type="button" data-action="handoff-advance" data-project-id="' + esc(project.id) + '" data-handoff-id="' + esc(h.id) + '" data-step="complete">Complete handoff</button>';
      }
      return '<article class="nd-handoff" data-handoff-id="' + esc(h.id) + '">' +
        '<header class="nd-handoff-head"><div><h3>' + esc(h.title) + "</h3>" +
          '<p class="nd-hint">By ' + esc(h.authorName || "Unknown author") + " · opened " + esc(dateTime(h.createdAt)) +
          (h.receivedAt ? " · acknowledged " + esc(dateTime(h.receivedAt)) : "") +
          (h.completedAt ? " · completed " + esc(dateTime(h.completedAt)) : "") + "</p></div>" + chip + "</header>" +
        '<dl class="nd-dl">' +
          dlRow("Completed work", esc(h.completedWork || "—")) +
          dlRow("Still to do", esc(h.outstandingWork || "—")) +
          dlRow("Blockers", esc(h.blockers || "—")) +
          dlRow("Next steps", esc(h.nextSteps || "—")) +
        "</dl>" +
        (action ? '<div class="nd-handoff-actions">' + action + "</div>" : "") +
      "</article>";
    }).join("");
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Passing work</h2><p>Pass work to each other. Open receives it, then complete it when it\'s done.</p></div></header>' +
      (cards || '<div class="nd-empty"><strong>No handoffs yet</strong><p>Write a handoff to pass work to the other founder.</p></div>') +
      '<div class="nd-form-card" style="margin-top:16px;">' +
        '<h3 class="nd-subhead">Create a handoff</h3>' +
        '<form class="nd-form" data-form="handoff-create" data-project-id="' + esc(project.id) + '" style="margin-top:10px;">' +
          '<div class="nd-field"><label for="hfTitle">Title</label><input id="hfTitle" name="title" type="text" maxlength="120" required /></div>' +
          '<div class="nd-form-row">' +
            '<div class="nd-field"><label for="hfDone">What is done?</label><textarea id="hfDone" name="completedWork" rows="2"></textarea></div>' +
            '<div class="nd-field"><label for="hfOutstanding">What is still open?</label><textarea id="hfOutstanding" name="outstandingWork" rows="2"></textarea></div>' +
          "</div>" +
          '<div class="nd-form-row">' +
            '<div class="nd-field"><label for="hfBlockers">Blockers</label><textarea id="hfBlockers" name="blockers" rows="2"></textarea></div>' +
            '<div class="nd-field"><label for="hfNext">Next steps</label><textarea id="hfNext" name="nextSteps" rows="2"></textarea></div>' +
          "</div>" +
          '<button class="nd-btn" type="submit">Create handoff</button>' +
        "</form>" +
      "</div>" +
    "</section>";
  }

  function projectFeedbackHtml(project) {
    var list = state.projectTabData.feedback;
    if (!list) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    var rows = list.map(function (item) {
      return '<article class="nd-note-item">' +
        '<header><strong>' + esc(item.authorName || "Unknown author") + "</strong>" +
        '<time datetime="' + esc(item.createdAt) + '">' + esc(dateTime(item.createdAt)) + "</time></header>" +
        '<p>' + esc(item.message || "") + "</p>" +
      "</article>";
    }).join("");
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Feedback</h2><p>Comments and ideas from the project team.</p></div></header>' +
      (rows ? '<div class="nd-note-list">' + rows + "</div>" : '<div class="nd-empty"><strong>No feedback yet</strong><p>Share the first note with the project team.</p></div>') +
      '<form class="nd-form nd-form-card" data-form="feedback-create" data-project-id="' + esc(project.id) + '" style="margin-top:16px;">' +
        '<div class="nd-field"><label for="fbMessage">Add feedback</label><textarea id="fbMessage" name="message" rows="3" maxlength="2000" required placeholder="What\'s on your mind?"></textarea></div>' +
        '<button class="nd-btn" type="submit">Post feedback</button>' +
      "</form>" +
    "</section>";
  }

  function projectDecisionsHtml(project) {
    var list = state.projectTabData.decisions;
    if (!list) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    var rows = list.map(function (item) {
      return '<article class="nd-note-item">' +
        '<header><strong>' + esc(item.title) + "</strong>" +
        '<time datetime="' + esc(item.createdAt) + '">' + esc(dateTime(item.createdAt)) + "</time></header>" +
        (item.content ? "<p>" + esc(item.content) + "</p>" : "") +
        '<p class="nd-hint">Recorded by ' + esc(item.authorName || "Unknown author") + "</p>" +
      "</article>";
    }).join("");
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Decisions</h2><p>What the team has agreed, in one place.</p></div></header>' +
      (rows ? '<div class="nd-note-list">' + rows + "</div>" : '<div class="nd-empty"><strong>No decisions yet</strong><p>Record the first decision so it\'s easy to find later.</p></div>') +
      '<form class="nd-form nd-form-card" data-form="decision-create" data-project-id="' + esc(project.id) + '" style="margin-top:16px;">' +
        '<div class="nd-field"><label for="dcTitle">What was decided?</label><input id="dcTitle" name="title" type="text" maxlength="120" required placeholder="e.g. Ship the preview update this week"></div>' +
        '<div class="nd-field"><label for="dcContent">Details (optional)</label><textarea id="dcContent" name="content" rows="3" maxlength="5000" placeholder="Why, or anything worth remembering"></textarea></div>' +
        '<button class="nd-btn" type="submit">Record decision</button>' +
      "</form>" +
    "</section>";
  }

  function buildActivity(handoffs, feedback, decisions, conversations) {
    var items = [];
    handoffs.forEach(function (h) {
      items.push({ at: h.createdAt, kind: "handoff", text: (h.authorName || "A member") + " opened handoff “" + h.title + "”" });
      if (h.receivedAt) items.push({ at: h.receivedAt, kind: "handoff", text: "Handoff “" + h.title + "” was received" });
      if (h.completedAt) items.push({ at: h.completedAt, kind: "handoff", text: "Handoff “" + h.title + "” was completed" });
    });
    feedback.forEach(function (f) {
      items.push({ at: f.createdAt, kind: "feedback", text: (f.authorName || "A member") + " posted feedback" });
    });
    decisions.forEach(function (d) {
      items.push({ at: d.createdAt, kind: "decision", text: (d.authorName || "A member") + " recorded decision “" + d.title + "”" });
    });
    conversations.forEach(function (c) {
      items.push({ at: c.createdAt, kind: "conversation", text: "Conversation “" + c.title + "” started" });
    });
    items.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    return items;
  }

  function projectActivityHtml() {
    var items = state.projectTabData.activity;
    if (!items) return '<section class="nd-card"><div class="nd-skeleton"><span></span><span></span><span></span></div></section>';
    if (!items.length) return '<section class="nd-card"><header class="nd-card-head"><div><h2>Activity</h2><p>Recent updates in this project.</p></div></header><div class="nd-empty"><strong>No activity yet</strong><p>Updates appear when handoffs, feedback, decisions or conversations are added.</p></div></section>';
    return '<section class="nd-card">' +
      '<header class="nd-card-head"><div><h2>Activity</h2><p>Recent updates in this project.</p></div></header>' +
      '<ul class="nd-activity">' + items.map(function (item) {
        return '<li><span class="nd-activity-kind">' + esc(item.kind) + "</span><span>" + esc(item.text) + '</span><time datetime="' + esc(item.at) + '">' + esc(dateTime(item.at)) + "</time></li>";
      }).join("") + "</ul>" +
    "</section>";
  }

  function projectIntelligenceHtml() {
    return '<section class="nd-card nd-card-lock">' +
      '<header class="nd-card-head"><div><h2>Nexus Intelligence</h2><p>Project memory and intelligent project assistance.</p></div><span class="nd-chip nd-chip-planned">Under development</span></header>' +
      '<div class="nd-empty"><strong>Under development</strong><p>Nexus Intelligence is not available yet. No project memory is stored or generated. Nexus Copilot remains a read-only local responder with no external AI provider.</p></div>' +
    "</section>";
  }

  /* ---------------------------------------------------- project mutations */
  async function deleteProject(projectId, name) {
    var confirmed = await askConfirm({
      title: "Delete this project?",
      body: "“" + name + "” and its workspace records are removed. This cannot be undone.",
      confirmLabel: "Delete project"
    });
    if (!confirmed) return;
    try {
      await API.del("/api/projects/" + encodeURIComponent(projectId));
      toast("Project deleted.");
      state.projects = [];
      window.location.hash = "#/projects";
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not delete the project.");
    }
  }

  async function addProjectMember(form) {
    var projectId = form.getAttribute("data-project-id");
    var userId = formValue(form, "userId");
    if (!userId) return;
    try {
      await API.post("/api/projects/" + encodeURIComponent(projectId) + "/members", { userIds: [userId] });
      toast("Member added.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not add the member.");
    }
  }

  async function removeProjectMember(projectId, userId, name) {
    var confirmed = await askConfirm({
      title: "Remove this member?",
      body: name + " loses access to this project.",
      confirmLabel: "Remove member"
    });
    if (!confirmed) return;
    try {
      await API.del("/api/projects/" + encodeURIComponent(projectId) + "/members/" + encodeURIComponent(userId));
      toast("Member removed.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not remove the member.");
    }
  }

  async function removeProjectFolder(projectId, folderId) {
    try {
      await API.del("/api/projects/" + encodeURIComponent(projectId) + "/folders/" + encodeURIComponent(folderId));
      toast("Folder removed from this project.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not remove the folder mapping.");
    }
  }

  async function pickProjectFolder(projectId) {
    if (!nativePickerAvailable()) {
      toast("Native folder selection is available only when this dashboard is opened from Nexus Link.", "error");
      return;
    }
    try {
      var picked = await window.__TAURI__.core.invoke("pick_project_folder");
      if (!picked) return;
      if (!picked.deviceId) {
        toast("Connect this computer with Nexus Link first.", "error");
        return;
      }
      await API.post("/api/projects/" + encodeURIComponent(projectId) + "/folders", {
        deviceId: picked.deviceId,
        localPath: picked.path
      });
      toast("Folder added to this project.");
      await reloadProject();
    } catch (error) {
      if (error && error.status === 401) { goToLogin(); return; }
      var message = typeof error === "string" ? error : (error && error.message) || "Could not map the selected folder.";
      handleError({ status: 0, message: message, offline: false }, "Could not map the selected folder.");
    }
  }

  async function advanceHandoff(projectId, handoffId, step) {
    if (step !== "receive" && step !== "complete") return;
    try {
      await API.post(
        "/api/projects/" + encodeURIComponent(projectId) +
        "/handoffs/" + encodeURIComponent(handoffId) + "/advance",
        { action: step }
      );
      toast(step === "receive" ? "Handoff received." : "Handoff completed.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not advance the handoff.");
    }
  }

  async function createHandoff(form) {
    var projectId = form.getAttribute("data-project-id");
    var title = formValue(form, "title");
    if (!title) { toast("Give the handoff a title.", "error"); return; }
    try {
      await API.post("/api/projects/" + encodeURIComponent(projectId) + "/handoffs", {
        title: title,
        completedWork: formValue(form, "completedWork"),
        outstandingWork: formValue(form, "outstandingWork"),
        blockers: formValue(form, "blockers"),
        nextSteps: formValue(form, "nextSteps")
      });
      toast("Handoff created.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not create the handoff.");
    }
  }

  async function createFeedback(form) {
    var projectId = form.getAttribute("data-project-id");
    var message = formValue(form, "message");
    if (!message) { toast("Write feedback first.", "error"); return; }
    try {
      await API.post("/api/projects/" + encodeURIComponent(projectId) + "/feedback", { message: message });
      toast("Feedback posted.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not post the feedback.");
    }
  }

  async function updateProjectStatus(form) {
    var projectId = form.getAttribute("data-project-id");
    var status = formValue(form, "status");
    if (["active", "paused", "completed"].indexOf(status) === -1) {
      toast("Choose a valid project status.", "error");
      return;
    }
    try {
      await API.post("/api/projects/" + encodeURIComponent(projectId) + "/status", { status: status });
      toast("Project status updated.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not update the project status.");
    }
  }

  async function createDecision(form) {
    var projectId = form.getAttribute("data-project-id");
    var title = formValue(form, "title");
    if (!title) { toast("Give the decision a title.", "error"); return; }
    try {
      await API.post("/api/projects/" + encodeURIComponent(projectId) + "/decisions", {
        title: title,
        content: formValue(form, "content")
      });
      toast("Decision recorded.");
      await reloadProject();
    } catch (error) {
      if (error.status === 401) { goToLogin(); return; }
      handleError(error, "Could not record the decision.");
    }
  }


  /* -------------------------------------------------------------------- boot */
  async function boot() {
    try {
      var me = await API.get("/api/auth/me");
      API.setCsrf(me.csrfToken);
      state.me = me.user;
      state.sessionExpiresAt = me.sessionExpiresAt;

      $("#ndUserName").textContent = me.user.displayName;
      $("#ndUserRole").textContent = roleLabel(me.user.role);
      $("#ndAvatar").textContent = initials(me.user.displayName);
      $("#ndSignOut").title = "Sign out " + me.user.displayName;

      var results = await Promise.all([
        API.get("/api/workspace/overview"),
        API.get("/api/devices")
      ]);
      state.overview = results[0];
      state.devices = results[1].devices;
      state.onlineWindow = results[1].onlineWindowSeconds;
      var sideFor = document.getElementById("ndSideFor");
      if (sideFor) sideFor.textContent = sidebarForLabel();
      state.booted = true;

      setApiStatus("online", "API connected");
      hideAlert();
      renderOverview();
      renderDevices();
      renderCredentials();
      populateEnrollDevices();
      route();
    } catch (error) {
      if (error.status === 401) {
        goToLogin();
        return;
      }
      state.booted = true;
      setApiStatus("offline", error.offline ? "API offline" : "API error");
      showAlert(
        "<strong>Signed in, but the workspace could not load.</strong> " +
        "The coordination API did not answer. Start it, then retry. No cached device data is shown."
      );
      showView("overview");
      var ovRoot = document.getElementById("ovRoot");
      if (ovRoot) {
        ovRoot.innerHTML = emptyState("Workspace unavailable", "The workspace could not load while the service is offline. Start the Nexus service, then retry.");
      }
      var deviceRows = document.getElementById("ndDeviceRows");
      if (deviceRows) deviceRows.innerHTML = '<tr><td colspan="5">Computer state is unavailable while the workspace is offline.</td></tr>';
      var reqList = document.getElementById("dvRequests");
      if (reqList) reqList.innerHTML = "<li>Computer state is unavailable.</li>";
    }
  }

  /* ------------------------------------------------------------------- events */
  function init() {
    $("#ndMenuBtn").addEventListener("click", function () {
      var shell = $("#ndShell");
      var open = !shell.classList.contains("nav-open");
      shell.classList.toggle("nav-open", open);
      this.setAttribute("aria-expanded", open ? "true" : "false");
    });

    $$(".nd-nav a").forEach(function (link) {
      link.addEventListener("click", closeMenu);
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeMenu();
    });

    window.addEventListener("resize", function () {
      if (window.innerWidth > 980) closeMenu();
    });

    $("#ndSignOut").addEventListener("click", async function () {
      try {
        await API.post("/api/auth/logout");
      } catch (error) {
        /* Even when the API refuses, leave the page: the cookie is not reused. */
      }
      window.location.replace("/developers/login/");
    });

    $("#ndAlertRetry").addEventListener("click", function () {
      window.location.reload();
    });

    $("#ndEnrollOpen").addEventListener("click", openEnrollDialog);

    $("#ndEnrollDevice").addEventListener("change", function () {
      $("#ndEnrollNameField").hidden = this.value !== "";
    });

    $("#ndEnrollSubmit").addEventListener("click", createEnrollmentToken);

    $$("[data-close]").forEach(function (button) {
      button.addEventListener("click", function () {
        var dialog = document.getElementById(button.getAttribute("data-close"));
        if (dialog) closeModal(dialog);
      });
    });

    $("#cvVisibility").addEventListener("change", syncConversationVisibility);

    document.addEventListener("click", function (event) {
      var actionEl = event.target.closest ? event.target.closest("[data-action]") : null;
      if (!actionEl) return;
      var action = actionEl.getAttribute("data-action");
      if (action === "open-project-dialog") { openProjectDialog(); return; }
      if (action === "open-conversation-dialog") {
        openConversationDialog(actionEl.getAttribute("data-project-id") || "");
        return;
      }
      if (action === "project-tab") {
        var nextTab = actionEl.getAttribute("data-tab") || "overview";
        var allowed = PROJECT_TABS.some(function (entry) { return entry[0] === nextTab; });
        if (!allowed) nextTab = "overview";
        state.projectTab = nextTab;
        state.projectTabData = {};
        if (state.projectId && window.history && typeof window.history.replaceState === "function") {
          try {
            window.history.replaceState(null, "", "#/projects/" + encodeURIComponent(state.projectId) + "/" + nextTab);
          } catch (error) { /* the tab still switches without a URL update */ }
        }
        renderProject();
        return;
      }
      if (action === "activity-refresh") {
        state.activity = null;
        loadActivity();
        return;
      }
      if (action === "pj-delete") {
        deleteProject(actionEl.getAttribute("data-project-id"), actionEl.getAttribute("data-name") || "This project");
        return;
      }
      if (action === "pj-remove-member") {
        removeProjectMember(
          actionEl.getAttribute("data-project-id"),
          actionEl.getAttribute("data-user-id"),
          actionEl.getAttribute("data-name") || "this member"
        );
        return;
      }
      if (action === "pj-remove-folder") {
        removeProjectFolder(actionEl.getAttribute("data-project-id"), actionEl.getAttribute("data-folder-id"));
        return;
      }
      if (action === "pj-pick-folder") {
        pickProjectFolder(actionEl.getAttribute("data-project-id"));
        return;
      }
      if (action === "handoff-advance") {
        advanceHandoff(
          actionEl.getAttribute("data-project-id"),
          actionEl.getAttribute("data-handoff-id"),
          actionEl.getAttribute("data-step")
        );
        return;
      }
      if (action === "preview-start") {
        startPreviewFlow();
        return;
      }
      if (action === "preview-share") {
        sharePreview(actionEl.getAttribute("data-server-id"), actionEl.getAttribute("data-device-id"));
        return;
      }
      if (action === "copy-preview-link") {
        var previewId = actionEl.getAttribute("data-preview-id");
        var link = previewId ? previewLinkUrl(previewId) : null;
        if (link) copyText(absoluteUrl(link));
        else toast("This preview link is no longer available. Start the preview again.", "error");
        return;
      }
      if (action === "preview-end") {
        endPreview(actionEl.getAttribute("data-id"));
        return;
      }
      if (action === "open-enroll-dialog") {
        openEnrollDialog();
        return;
      }
      if (action === "attachment-preview") {
        toggleAttachmentPreview(actionEl);
        return;
      }
      if (action === "message-reply") {
        var replyId = actionEl.getAttribute("data-message-id");
        var target = state.conversationMessages.filter(function (m) { return m.id === replyId; })[0];
        if (target) {
          state.replyTo = { id: target.id, senderName: target.senderName || "Unknown sender", body: target.body || "" };
          renderConversation();
          var composer = document.getElementById("cvMsgBody");
          if (composer) composer.focus();
        }
        return;
      }
      if (action === "message-reply-cancel") {
        state.replyTo = null;
        renderConversation();
        return;
      }
    });

    document.addEventListener("submit", function (event) {
      var form = event.target.closest ? event.target.closest("form[data-form]") : null;
      if (!form) return;
      event.preventDefault();
      var name = form.getAttribute("data-form");
      if (name === "project-create") { createProject(event); return; }
      if (name === "conversation-create") { createConversation(event); return; }
      if (name === "pj-add-member") { addProjectMember(form); return; }
      if (name === "pj-status") { updateProjectStatus(form); return; }
      if (name === "handoff-create") { createHandoff(form); return; }
      if (name === "feedback-create") { createFeedback(form); return; }
      if (name === "decision-create") { createDecision(form); return; }
      if (name === "file-upload-project") { uploadProjectFile(form); return; }
      if (name === "file-upload-conversation") { uploadConversationFile(form); return; }
      if (name === "message-send") { sendMessage(form); return; }
      if (name === "search") { runSearch(form); return; }
      if (name === "copilot-ask") { askCopilot(form); return; }
      if (name === "preview-register") { registerServer(form); return; }
    });

    $("#ndConfirmOk").addEventListener("click", function () { settleConfirm(true); });
    $("#ndConfirmCancel").addEventListener("click", function () { settleConfirm(false); });
    $("#ndConfirmDialog").addEventListener("cancel", function (event) {
      event.preventDefault();
      settleConfirm(false);
    });

    $("#dvApprove").addEventListener("click", function () {
      deviceAction("approve", { success: "Computer approved. It can now connect with Nexus Link." });
    });
    $("#dvRevoke").addEventListener("click", function () {
      deviceAction("revoke", {
        success: "Access removed. This computer can no longer connect.",
        confirm: {
          title: "Remove this computer's access?",
          body: "Nexus Link on this computer stops working immediately. You'll need to connect it again to share previews.",
          confirmLabel: "Remove access"
        }
      });
    });
    $("#dvReset").addEventListener("click", function () {
      deviceAction("reset", {
        success: "Setup cleared. Create a new one-time code to reconnect it.",
        confirm: {
          title: "Start over with this computer?",
          body: "Its setup will be cleared and it will need a new one-time code. Past access requests stay visible.",
          confirmLabel: "Start over"
        }
      });
    });
    $("#dvRequest").addEventListener("click", async function () {
      if (!state.deviceId) return;
      try {
        await API.post("/api/devices/" + encodeURIComponent(state.deviceId) + "/view-requests", {
          note: "View-only access requested from Our Space.",
          minutes: 10
        });
        toast("Request recorded. Approve it in Nexus Link on that computer. Screen sharing isn't available yet, so nothing is streamed.", "info");
        await openDevice(state.deviceId);
      } catch (error) {
        handleError(error, "Could not create the request.");
      }
    });

    $("#stPasswordForm").addEventListener("submit", async function (event) {
      event.preventDefault();
      var current = $("#stCurrentPassword").value;
      var next = $("#stNewPassword").value;
      var confirm = $("#stConfirmPassword").value;
      if (next.length < 12) {
        toast("Use at least 12 characters for the new password.", "error");
        return;
      }
      if (next !== confirm) {
        toast("The two new passwords do not match.", "error");
        return;
      }
      var button = $("#stPasswordSubmit");
      button.disabled = true;
      try {
        await API.post("/api/auth/change-password", { currentPassword: current, newPassword: next });
        this.reset();
        toast("Password updated. Every other session was signed out.");
      } catch (error) {
        handleError(error, "Could not change the password.");
      } finally {
        button.disabled = false;
      }
    });

    $("#stInviteForm").addEventListener("submit", async function (event) {
      event.preventDefault();
      var email = $("#stInviteEmail").value.trim();
      if (!email) return;
      try {
        var result = await API.post("/api/workspace/invites", { email: email, role: $("#stInviteRole").value });
        var host = $("#stInviteResult");
        host.innerHTML =
          '<div class="nd-token">' +
            '<span class="nd-label">Invitation code · shown once</span>' +
            "<code>" + esc(result.token) + "</code>" +
            '<div class="nd-token-actions">' +
              '<button class="nd-btn nd-btn-sm" type="button" id="stCopyInvite">Copy code</button>' +
              '<span class="nd-hint">Send it to ' + esc(result.email) + " privately. Expires " + esc(dateTime(result.expiresAt)) + ".</span>" +
            "</div>" +
          "</div>";
        host.hidden = false;
        $("#stCopyInvite").addEventListener("click", function () { copyText(result.token); });
        $("#stInviteEmail").value = "";
        await loadSettings();
      } catch (error) {
        handleError(error, "Could not create the invitation.");
      }
    });

    $("#dvRequests").addEventListener("click", async function (event) {
      var button = event.target.closest("[data-end-request]");
      if (!button || !state.deviceId) return;
      try {
        await API.post(
          "/api/devices/" + encodeURIComponent(state.deviceId) +
          "/view-requests/" + encodeURIComponent(button.getAttribute("data-end-request")) + "/cancel"
        );
        toast("Access request closed.");
        await openDevice(state.deviceId);
      } catch (error) {
        handleError(error, "Could not close the request.");
      }
    });

    $("#stRefreshSessions").addEventListener("click", loadSessions);

    $("#stInvites").addEventListener("click", async function (event) {
      var button = event.target.closest("[data-revoke-invite]");
      if (!button) return;
      try {
        await API.del("/api/workspace/invites/" + encodeURIComponent(button.getAttribute("data-revoke-invite")));
        toast("Invitation deleted.");
        await loadSettings();
      } catch (error) {
        handleError(error, "Could not delete the invitation.");
      }
    });

    $("#stSessions").addEventListener("click", async function (event) {
      var button = event.target.closest("[data-revoke-session]");
      if (!button) return;
      try {
        await API.post("/api/workspace/sessions/" + encodeURIComponent(button.getAttribute("data-revoke-session")) + "/revoke");
        toast("That browser has been signed out.");
        await loadSessions();
      } catch (error) {
        handleError(error, "Could not sign out that browser.");
      }
    });

    $("#stCredentials").addEventListener("click", async function (event) {
      var button = event.target.closest("[data-revoke-device]");
      if (!button) return;
      var confirmed = await askConfirm({
        title: "Remove this computer's access?",
        body: button.getAttribute("data-device-name") + " will stop connecting to Nexus Link right away.",
        confirmLabel: "Remove access"
      });
      if (!confirmed) return;
      try {
        await API.post("/api/devices/" + encodeURIComponent(button.getAttribute("data-revoke-device")) + "/revoke");
        toast("Access removed.");
        await refreshDevices();
        await loadSettings();
      } catch (error) {
        handleError(error, "Could not remove access.");
      }
    });

    window.addEventListener("hashchange", route);
    boot();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
