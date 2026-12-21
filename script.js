/* ==========================================================================
   Nexus Labs — shared site script
   --------------------------------------------------------------------------
   EVERYTHING YOU NEED TO CHANGE IS IN THE `CONFIG` OBJECT BELOW.

   `whatsapp` must be the full international number, digits only, no "+",
   no spaces. Example: a UK number +44 7700 900123 becomes "447700900123".
   Every WhatsApp button on every page (including the demos) reads from here.

   Leave `whatsapp` as "" to disable the WhatsApp links — the buttons then
   fall back to scrolling to the contact section / opening email instead.
   ========================================================================== */

(function () {
  "use strict";

  var CONFIG = {
    // Nexus Labs — Blantyre, Malawi. Digits only, country code first.
    // +265 899 896 373 (the local trunk "0" is dropped in international format).
    whatsapp: "265899896373",
    // No business email yet. Leave "" and every email link hides itself.
    // When the address exists, put it here (e.g. "nexuslabs.mw@gmail.com").
    email: "",

    messages: {
      default:
        "Hi Nexus Labs — I found your website and I'd like to talk about a project.",
      project:
        "Hi Nexus Labs — I'd like to talk about a project. Here's what I need: ",
      popular:
        "Hi Nexus Labs — I'm interested in a website with WhatsApp booking. Can you send me some details?",
      float: "Hi Nexus Labs — I have a quick question.",
      demo:
        "Hi Nexus Labs — I just looked at the {demo} demo and I'd like something similar for my business."
    }
  };

  // Allow a page to override any of the above by defining window.NEXUS_LABS_CONFIG
  // before this script loads (handy for per-page messages).
  if (window.NEXUS_LABS_CONFIG) {
    var override = window.NEXUS_LABS_CONFIG;
    for (var key in override) {
      if (Object.prototype.hasOwnProperty.call(override, key)) CONFIG[key] = override[key];
    }
  }
  window.NEXUS_LABS_CONFIG = CONFIG;

  function digitsOnly(value) {
    return String(value || "").replace(/[^\d]/g, "");
  }

  function formatPhone(value) {
    var d = digitsOnly(value);
    if (!d) return "";
    // Malawi: +265 899 896 373
    if (d.length === 12 && d.indexOf("265") === 0) {
      return "+" + d.replace(/(\d{3})(\d{3})(\d{3})(\d{3})/, "$1 $2 $3 $4");
    }
    // +CC XX XXX XXXX (typical 11-digit mobile number)
    if (d.length === 11) return "+" + d.replace(/(\d{2})(\d{2})(\d{3})(\d{4})/, "$1 $2 $3 $4");
    if (d.length === 12) return "+" + d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})/, "$1 $2 $3 $4");
    return "+" + d;
  }

  function waLink(preset, demoName) {
    var number = digitsOnly(CONFIG.whatsapp);
    if (!number) return "";
    var text = CONFIG.messages[preset] || CONFIG.messages.default;
    if (demoName) text = text.replace("{demo}", demoName);
    return "https://wa.me/" + number + "?text=" + encodeURIComponent(text);
  }

  function mailLink() {
    return "mailto:" + CONFIG.email + "?subject=" + encodeURIComponent("Project enquiry via your website");
  }

  /* ---- WhatsApp + email wiring -------------------------------------- */
  function wireContactLinks() {
    var hasWa = !!digitsOnly(CONFIG.whatsapp);
    var contactSection = document.getElementById("contact");

    Array.prototype.forEach.call(document.querySelectorAll("[data-wa]"), function (el) {
      var href = el.getAttribute("href") || "";
      var preset = el.getAttribute("data-wa-preset") || "default";
      var demoName = el.getAttribute("data-wa-demo") || "";
      var link = waLink(preset, demoName);

      if (link) {
        el.setAttribute("href", link);
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
        if (!el.hasAttribute("data-wa-no-title")) {
          el.setAttribute("title", "Opens WhatsApp with a message ready to send");
        }
      } else if (href === "#" || href === "") {
        // No number configured — keep the visitor on the page.
        el.setAttribute("href", contactSection ? "#contact" : mailLink());
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll("[data-wa-text]"), function (el) {
      el.textContent = hasWa ? formatPhone(CONFIG.whatsapp) : CONFIG.email;
    });

    // No email configured: hide email links (and their list item) entirely.
    if (!CONFIG.email) {
      Array.prototype.forEach.call(document.querySelectorAll("[data-email]"), function (el) {
        var li = el.closest("li");
        (li || el).style.display = "none";
      });
      return;
    }

    Array.prototype.forEach.call(document.querySelectorAll("[data-email]"), function (el) {
      el.setAttribute("href", mailLink());
    });

    Array.prototype.forEach.call(document.querySelectorAll("[data-email-text]"), function (el) {
      el.textContent = CONFIG.email;
    });
  }

  /* ---- Mobile navigation -------------------------------------------- */
  function initNav() {
    var toggle = document.getElementById("navToggle");
    var nav = document.getElementById("primaryNav");
    if (!toggle || !nav) return;

    function setOpen(open) {
      nav.classList.toggle("nav-open", open);
      document.body.classList.toggle("nav-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    }

    toggle.addEventListener("click", function () {
      setOpen(toggle.getAttribute("aria-expanded") !== "true");
    });

    // Close after tapping a link, moving to desktop width, or pressing Escape.
    nav.addEventListener("click", function (event) {
      if (event.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") setOpen(false);
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 860) setOpen(false);
    });

    // Scrollspy: highlight the section you're reading.
    var links = Array.prototype.slice.call(nav.querySelectorAll('a[href^="#"]'));
    var targets = links
      .map(function (a) { return document.querySelector(a.getAttribute("href")); })
      .filter(Boolean);

    if (!targets.length || !("IntersectionObserver" in window)) return;

    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        links.forEach(function (a) {
          var active = a.getAttribute("href") === "#" + entry.target.id;
          a.style.color = active ? "var(--text)" : "";
        });
      });
    }, { rootMargin: "-45% 0px -50% 0px", threshold: 0 });

    targets.forEach(function (t) { spy.observe(t); });
  }

  /* ---- Header shadow on scroll -------------------------------------- */
  function initHeader() {
    var header = document.querySelector(".site-header");
    if (!header) return;
    var update = function () {
      header.classList.toggle("scrolled", window.scrollY > 8);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
  }

  /* ---- Reveal on scroll --------------------------------------------- */
  function initReveal() {
    var items = Array.prototype.slice.call(document.querySelectorAll(".reveal"));
    if (!items.length) return;

    var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !("IntersectionObserver" in window)) {
      items.forEach(function (el) { el.classList.add("is-visible"); });
      return;
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });

    items.forEach(function (el, index) {
      el.style.transitionDelay = Math.min(index % 3, 2) * 70 + "ms";
      observer.observe(el);
    });
  }

  /* ---- FAQ: keep one answer open at a time -------------------------- */
  function initFaq() {
    var items = Array.prototype.slice.call(document.querySelectorAll(".faq details"));
    items.forEach(function (item) {
      item.addEventListener("toggle", function () {
        if (!item.open) return;
        items.forEach(function (other) {
          if (other !== item) other.open = false;
        });
      });
    });
  }

  function initYear() {
    var year = document.getElementById("year");
    if (year) year.textContent = String(new Date().getFullYear());
  }

  function init() {
    wireContactLinks();
    initNav();
    initHeader();
    initReveal();
    initFaq();
    initYear();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
