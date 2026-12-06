/* Contact Forms plugin - shortcode frontend */
(function() {
  "use strict";

  var wrapper = document.getElementById("cf-contact-form");
  if (!wrapper) return;

  var loadingEl = wrapper.querySelector(".cf-contact-form-loading");
  var contentEl = wrapper.querySelector(".cf-contact-form-content");
  var successEl = wrapper.querySelector(".cf-contact-form-success");
  var errorEl = wrapper.querySelector(".cf-contact-form-error");

  // Derive form slug from data attribute on the wrapper or script tag.
  var formSlug = wrapper.dataset.formSlug || "contact";
  var script = document.currentScript;
  if (script && script.dataset.formSlug) {
    formSlug = script.dataset.formSlug;
  }

  var API_BASE = "/api/plugins/contact-forms";

  function escapeHtml(text) {
    if (text == null) return "";
    return String(text).replace(/[&<>"']/g, function(m) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
    });
  }

  function showLoading() {
    if (loadingEl) loadingEl.style.display = "block";
    if (contentEl) contentEl.style.display = "none";
    if (successEl) successEl.style.display = "none";
    if (errorEl) errorEl.style.display = "none";
  }

  function showSuccess() {
    if (loadingEl) loadingEl.style.display = "none";
    if (contentEl) contentEl.style.display = "none";
    if (successEl) successEl.style.display = "block";
    if (errorEl) errorEl.style.display = "none";
  }

  function showError() {
    if (loadingEl) loadingEl.style.display = "none";
    if (contentEl) contentEl.style.display = "none";
    if (successEl) successEl.style.display = "none";
    if (errorEl) errorEl.style.display = "block";
  }

  function renderForm(form) {
    var settings = {};
    try {
      settings = typeof form.settings === "string" ? JSON.parse(form.settings || "{}") : (form.settings || {});
    } catch (e) {}
    var fields = settings.fields || [];

    var html = "";
    if (fields.length === 0) {
      html = [
        '<div class="cf-field-row">',
        '  <div class="cf-field"><label>Name</label><input type="text" name="name" required placeholder="Your name"></div>',
        '  <div class="cf-field"><label>Email</label><input type="email" name="email" required placeholder="you@example.com"></div>',
        '</div>',
        '<div class="cf-field"><label>Message</label><textarea name="message" rows="5" required placeholder="Your message"></textarea></div>',
        '<input type="hidden" name="form_id" value="' + escapeHtml(form.slug) + '">',
        '<button type="submit">Send Message</button>'
      ].join("");
    } else {
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i];
        var required = f.required ? " required" : "";
        var inputHtml = "";
        if (f.type === "textarea") {
          inputHtml = '<textarea name="' + escapeHtml(f.name) + '"' + required + ' rows="' + (f.rows || 4) + '" placeholder="' + escapeHtml(f.placeholder || "") + '"></textarea>';
        } else if (f.type === "select") {
          inputHtml = '<select name="' + escapeHtml(f.name) + '"' + required + '>';
          inputHtml += '<option value="">Select…</option>';
          var opts = f.options || [];
          for (var j = 0; j < opts.length; j++) {
            inputHtml += '<option value="' + escapeHtml(opts[j]) + '">' + escapeHtml(opts[j]) + '</option>';
          }
          inputHtml += '</select>';
        } else if (f.type === "email") {
          inputHtml = '<input type="email" name="' + escapeHtml(f.name) + '"' + required + ' placeholder="' + escapeHtml(f.placeholder || "") + '">';
        } else {
          inputHtml = '<input type="text" name="' + escapeHtml(f.name) + '"' + required + ' placeholder="' + escapeHtml(f.placeholder || "") + '">';
        }
        html += '<div class="cf-field"><label>' + escapeHtml(f.label || f.name) + '</label>' + inputHtml + '</div>';
      }
      html += '<input type="hidden" name="form_id" value="' + escapeHtml(form.slug) + '">';
      html += '<button type="submit">Send Message</button>';
    }

    contentEl.innerHTML = '<form class="cf-contact-form" id="cf-contact-form-inner">' + html + '</form>';

    var formEl = document.getElementById("cf-contact-form-inner");
    formEl.addEventListener("submit", function(ev) {
      ev.preventDefault();
      var formData = new FormData(formEl);
      var values = {};
      formData.forEach(function(val, key) {
        values[key] = val;
      });

      var submitterName = values.name || "";
      var submitterEmail = values.email || "";
      delete values.form_id;
      delete values.name;
      delete values.email;

      showLoading();

      fetch(API_BASE + "/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          form_id: form.slug,
          submitter_name: submitterName,
          submitter_email: submitterEmail,
          values: JSON.stringify(values),
          ip: "",
          user_agent: navigator.userAgent || ""
        })
      }).then(function(res) {
        if (!res.ok) throw new Error("Submission failed");
        showSuccess();
      }).catch(function(err) {
        console.error(err);
        showError();
      });
    });

    if (loadingEl) loadingEl.style.display = "none";
    if (contentEl) contentEl.style.display = "block";
  }

  function loadForm() {
    showLoading();
    fetch(API_BASE + "/forms", {
      headers: { "Content-Type": "application/json" }
    }).then(function(res) {
      if (!res.ok) throw new Error("Failed to load forms");
      return res.json();
    }).then(function(data) {
      var forms = data.rows || data || [];
      var form = forms.find(function(f) { return f.slug === formSlug; }) || forms[0];
      if (form) {
        renderForm(form);
      } else {
        contentEl.innerHTML = '<div style="color:#dc2626;padding:1rem">Form not found: ' + escapeHtml(formSlug) + '</div>';
        if (loadingEl) loadingEl.style.display = "none";
        if (contentEl) contentEl.style.display = "block";
      }
    }).catch(function(err) {
      console.error(err);
      contentEl.innerHTML = '<div style="color:#dc2626;padding:1rem">Failed to load form.</div>';
      if (loadingEl) loadingEl.style.display = "none";
      if (contentEl) contentEl.style.display = "block";
    });
  }

  loadForm();
})();
