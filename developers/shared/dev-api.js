/* ==========================================================================
   Nexus Dev Hub — shared API client
   - Same-origin by default. The recommended local run serves the site and API
     from one process, so the session cookie stays first-party.
   - Set window.NEXUS_API_BASE before this file only if the API is on another
     origin. It is a URL, never a secret.
   - No token is kept in browser storage anywhere; the session stays in an
     HttpOnly cookie that page scripts cannot read.
   ========================================================================== */

(function () {
  "use strict";

  var base = (window.NEXUS_API_BASE || "").replace(/\/+$/, "");
  var csrfToken = null;

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function errorMessage(data, status) {
    var detail = data && data.detail;
    if (Array.isArray(detail) && detail.length) {
      var first = detail[0] || {};
      var message = String(first.msg || "Please check the form.");
      return message.replace(/^Value error,\s*/i, "");
    }
    if (typeof detail === "string" && detail.trim()) return detail;
    return "The request failed (" + status + ").";
  }

  async function readResponse(response) {
    if (response.status === 204) return null;

    var data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }

    if (!response.ok) {
      var failure = new Error(errorMessage(data, response.status));
      failure.status = response.status;
      failure.data = data;
      throw failure;
    }
    return data;
  }

  function offlineError() {
    var offline = new Error(
      "Cannot reach the Developer API. Start the coordination service and try again."
    );
    offline.status = 0;
    offline.offline = true;
    return offline;
  }

  async function request(path, options) {
    options = options || {};
    var method = options.method || "GET";
    var headers = Object.assign({ Accept: "application/json" }, options.headers || {});
    var body;

    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    if (csrfToken && method !== "GET") {
      headers["X-CSRF-Token"] = csrfToken;
    }

    var response;
    try {
      response = await fetch(base + path, {
        method: method,
        headers: headers,
        body: body,
        credentials: "include",
        cache: "no-store",
        redirect: "error"
      });
    } catch (error) {
      throw offlineError();
    }
    return readResponse(response);
  }

  async function text(path) {
    // Plain-text fetch for authenticated attachment previews.
    var response;
    try {
      response = await fetch(base + path, {
        method: "GET",
        headers: { Accept: "text/plain, */*" },
        credentials: "include",
        cache: "no-store",
        redirect: "error"
      });
    } catch (error) {
      throw offlineError();
    }
    if (!response.ok) {
      var data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }
      var failure = new Error(errorMessage(data, response.status));
      failure.status = response.status;
      failure.data = data;
      throw failure;
    }
    return response.text();
  }

  async function upload(path, formData) {
    // Multipart upload: the browser sets the boundary, so no Content-Type.
    var headers = { Accept: "application/json" };
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
    var response;
    try {
      response = await fetch(base + path, {
        method: "POST",
        headers: headers,
        body: formData,
        credentials: "include",
        cache: "no-store",
        redirect: "error"
      });
    } catch (error) {
      throw offlineError();
    }
    return readResponse(response);
  }

  window.NexusAPI = {
    base: base,
    esc: esc,
    setCsrf: function (token) {
      csrfToken = token || null;
    },
    getCsrf: function () {
      return csrfToken;
    },
    get: function (path) {
      return request(path, { method: "GET" });
    },
    post: function (path, body) {
      return request(path, { method: "POST", body: body === undefined ? {} : body });
    },
    del: function (path) {
      return request(path, { method: "DELETE" });
    },
    upload: function (path, formData) {
      return upload(path, formData);
    },
    text: function (path) {
      return text(path);
    }
  };
})();
