/* ==========================================================================
   Nexus Dev Hub — sign in page behaviour
   The API enforces access. This file only drives the form.
   ========================================================================== */

(function () {
  "use strict";

  var API = window.NexusAPI;
  var DASHBOARD = "/developers/dashboard/";

  var form = document.getElementById("loginForm");
  var email = document.getElementById("email");
  var password = document.getElementById("password");
  var submit = document.getElementById("loginSubmit");
  var errorBox = document.getElementById("loginError");
  var hint = document.getElementById("loginHint");
  var toggle = document.getElementById("togglePass");
  var inviteToggle = document.getElementById("inviteToggle");
  var invitePanel = document.getElementById("invitePanel");
  var inviteForm = document.getElementById("invitePanel");
  var inviteError = document.getElementById("inviteError");
  var inviteSubmit = document.getElementById("inviteSubmit");

  function nextTarget() {
    var params = new URLSearchParams(window.location.search);
    var next = params.get("next") || "";
    // Only same-site dashboard paths are accepted.
    if (next.indexOf("/developers/dashboard") === 0 && next.indexOf("//") === -1) {
      return next;
    }
    return DASHBOARD;
  }

  function showError(box, message) {
    if (!box) return;
    box.style.borderColor = "";
    box.style.background = "";
    box.style.color = "";
    box.textContent = message;
    box.hidden = false;
  }

  function clearError(box) {
    if (!box) return;
    box.textContent = "";
    box.hidden = true;
  }

  function markInvalid(input, invalid) {
    if (!input) return;
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }

  // If a session already exists, go straight to the workspace.
  API.get("/api/auth/me")
    .then(function () {
      window.location.replace(nextTarget());
    })
    .catch(function () {
      /* Not signed in, or the API is not running. The form explains either case. */
    });

  API.get("/api/auth/session-policy")
    .then(function (policy) {
      if (policy && policy.sessionHours && hint) {
        hint.textContent =
          "Sessions expire after " + policy.sessionHours +
          " hours and can be revoked from workspace settings. After " +
          policy.attemptLimit + " failed attempts, sign-in pauses for " +
          policy.windowMinutes + " minutes.";
      }
    })
    .catch(function () {});

  toggle.addEventListener("click", function () {
    var showing = password.type === "text";
    password.type = showing ? "password" : "text";
    toggle.setAttribute("aria-pressed", showing ? "false" : "true");
    toggle.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    password.focus();
  });

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    clearError(errorBox);
    markInvalid(email, false);
    markInvalid(password, false);

    if (!email.value.trim()) {
      showError(errorBox, "Enter the email address for your founder account.");
      markInvalid(email, true);
      email.focus();
      return;
    }
    if (!password.value) {
      showError(errorBox, "Enter your password.");
      markInvalid(password, true);
      password.focus();
      return;
    }

    submit.setAttribute("aria-busy", "true");
    submit.disabled = true;
    submit.querySelector(".lg-submit-label").textContent = "Signing in";

    try {
      var result = await API.post("/api/auth/login", {
        email: email.value.trim(),
        password: password.value
      });
      API.setCsrf(result.csrfToken);
      submit.querySelector(".lg-submit-label").textContent = "Signed in";
      window.location.assign(nextTarget());
    } catch (error) {
      if (error.status === 429) {
        showError(errorBox, error.message);
      } else if (error.status === 401) {
        showError(errorBox, "Email or password is incorrect.");
        markInvalid(password, true);
        password.select();
      } else if (error.offline) {
        showError(
          errorBox,
          "Cannot reach the Developer API. Start the coordination service, then try again."
        );
      } else {
        showError(errorBox, error.message || "Sign-in failed. Try again.");
      }
    } finally {
      submit.removeAttribute("aria-busy");
      submit.disabled = false;
      submit.querySelector(".lg-submit-label").textContent = "Sign in";
    }
  });

  // Invitation activation stays behind a toggle: public signup is closed.
  inviteToggle.addEventListener("click", function () {
    var open = inviteToggle.getAttribute("aria-expanded") === "true";
    inviteToggle.setAttribute("aria-expanded", open ? "false" : "true");
    inviteToggle.textContent = open
      ? "Have an invitation? Set up your account"
      : "Hide invitation form";
    invitePanel.hidden = open;
    if (!open) document.getElementById("inviteToken").focus();
    else inviteToggle.focus();
  });

  inviteForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    clearError(inviteError);

    var token = document.getElementById("inviteToken").value.trim();
    var name = document.getElementById("inviteName").value.trim();
    var newPassword = document.getElementById("invitePassword").value;

    if (!token || !name) {
      showError(inviteError, "Enter the invitation token and your display name.");
      return;
    }
    if (newPassword.length < 12) {
      showError(inviteError, "Use at least 12 characters for your password.");
      return;
    }

    inviteSubmit.disabled = true;
    inviteSubmit.textContent = "Activating…";

    try {
      var result = await API.post("/api/auth/accept-invite", {
        token: token,
        displayName: name,
        password: newPassword
      });
      inviteForm.reset();
      inviteForm.hidden = true;
      inviteToggle.setAttribute("aria-expanded", "false");
      inviteToggle.textContent = "Have an invitation? Set up your account";
      email.value = result.email || "";
      password.focus();
      errorBox.hidden = false;
      errorBox.textContent = "Account activated. Sign in with your new password.";
      errorBox.style.borderColor = "rgba(130, 219, 177, 0.35)";
      errorBox.style.background = "rgba(130, 219, 177, 0.08)";
      errorBox.style.color = "#d9f7e9";
    } catch (error) {
      if (error.offline) {
        showError(inviteError, "Cannot reach the Developer API. Start the coordination service.");
      } else {
        showError(inviteError, error.message || "Could not activate this invitation.");
      }
    } finally {
      inviteSubmit.disabled = false;
      inviteSubmit.textContent = "Activate account";
    }
  });
})();
