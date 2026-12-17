(function () {
  "use strict";

  function $(selector, scope) {
    return (scope || document).querySelector(selector);
  }

  function $all(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  function initTabs() {
    var root = $("[data-tabs]");
    if (!root) return;
    var tabs = $all('[role="tab"]', root);
    var panels = $all('[role="tabpanel"]', root);
    if (!tabs.length) return;

    var names = tabs.map(function (tab) { return tab.getAttribute("data-tab"); });

    function activate(name, options) {
      options = options || {};
      if (names.indexOf(name) === -1) return;
      tabs.forEach(function (tab) {
        var active = tab.getAttribute("data-tab") === name;
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.tabIndex = active ? 0 : -1;
        if (active && options.focus) tab.focus();
      });
      panels.forEach(function (panel) {
        panel.hidden = panel.getAttribute("data-panel") !== name;
      });
      if (options.updateHash !== false) {
        var hash = "#" + name;
        if (window.location.hash !== hash && window.history && window.history.replaceState) {
          window.history.replaceState(null, "", hash);
        }
      }
    }

    tabs.forEach(function (tab, index) {
      tab.addEventListener("click", function () {
        activate(tab.getAttribute("data-tab"), { updateHash: true });
      });
      tab.addEventListener("keydown", function (event) {
        var next = null;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        activate(tabs[next].getAttribute("data-tab"), { focus: true, updateHash: true });
      });
    });

    function fromHash() {
      var name = String(window.location.hash || "").replace(/^#/, "").toLowerCase();
      return names.indexOf(name) !== -1 ? name : null;
    }

    var initial = fromHash();
    if (initial) activate(initial, { updateHash: false });

    window.addEventListener("hashchange", function () {
      var name = fromHash();
      if (name) activate(name, { updateHash: false });
    });

    $all("[data-brand-link]").forEach(function (link) {
      link.addEventListener("click", function (event) {
        event.preventDefault();
        activate("converter", { updateHash: true });
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
  }

  var STRIP_EXTS = [
    ".gdr.json", ".tzm", ".gdr2", ".gdr", ".tcm", ".cml", ".slc3", ".slc",
    ".ech2", ".echo", ".aml", ".xyz", ".xd", ".omega", ".txt", ".csv", ".json"
  ];

  function baseName(name) {
    var lower = String(name || "").toLowerCase();
    for (var i = 0; i < STRIP_EXTS.length; i++) {
      var ext = STRIP_EXTS[i];
      if (lower.length > ext.length && lower.slice(-ext.length) === ext) {
        return name.slice(0, name.length - ext.length);
      }
    }
    var dot = lower.lastIndexOf(".");
    if (dot > 0) return name.slice(0, dot);
    return name || "macro";
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return "0 KB";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes < 10240 ? (bytes / 1024).toFixed(1) : Math.round(bytes / 1024)) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function formatCount(value) {
    var n = Number(value) || 0;
    try {
      return Math.round(n).toLocaleString("en-US");
    } catch (err) {
      return String(Math.round(n));
    }
  }

  function formatTps(value) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return "240";
    if (Math.round(n) === n) return String(n);
    return String(Math.round(n * 1000) / 1000);
  }

  function initConverter() {
    var root = $("[data-converter]");
    if (!root) return;

    var dropzone = $("[data-dropzone]", root);
    var input = $("[data-file-input]", root);
    var errorEl = $("[data-conv-error]", root);
    var result = $("[data-conv-result]", root);
    var select = $("[data-target]", root);
    var lossesEl = $("[data-losses]", root);
    var statusEl = $("[data-conv-status]", root);
    var convertBtn = $("[data-convert]", root);
    var clearBtn = $("[data-clear]", root);

    var F = window.TopazFormats;

    function showError(message) {
      if (!errorEl) return;
      errorEl.textContent = message;
      errorEl.hidden = false;
    }

    function clearError() {
      if (!errorEl) return;
      errorEl.hidden = true;
      errorEl.textContent = "";
    }

    function setStatus(message, isError) {
      if (!statusEl) return;
      statusEl.textContent = message || "";
      statusEl.classList.toggle("is-error", Boolean(isError));
    }

    if (!F || !dropzone || !input || !result || !select || !lossesEl) {
      if (dropzone) dropzone.disabled = true;
      showError("The converter could not load. Reload the page to try again.");
      return;
    }

    // Fill target format select
    F.FORMAT_LIST.forEach(function (info) {
      var option = document.createElement("option");
      option.value = info.id;
      // Keep select labels short: "CML (xdNako)" becomes "CML (.cml)"
      option.textContent = info.name.split(" (")[0] + " (." + info.ext + ")";
      select.appendChild(option);
    });

    var state = null;

    function targetInfo() {
      return F.FORMAT_BY_ID[select.value] || null;
    }

    function renderLosses() {
      lossesEl.innerHTML = "";
      if (!state) return;
      var target = select.value;
      var losses = F.conversionLosses(target, state.macro);
      var info = targetInfo();
      var targetName = info ? info.name : target;

      if (!losses.length) {
        var ok = document.createElement("p");
        ok.className = "loss-ok";
        ok.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg><span></span>';
        ok.querySelector("span").textContent = "No losses";
        lossesEl.appendChild(ok);
        return;
      }

      var head = document.createElement("p");
      head.className = "loss-head";
      head.appendChild(document.createTextNode("Not kept by "));
      var strong = document.createElement("strong");
      strong.textContent = targetName;
      head.appendChild(strong);
      head.appendChild(document.createTextNode(":"));
      lossesEl.appendChild(head);

      var list = document.createElement("ul");
      list.className = "loss-list";
      losses.forEach(function (loss) {
        var li = document.createElement("li");
        li.textContent = loss;
        list.appendChild(li);
      });
      lossesEl.appendChild(list);
    }

    function renderResult() {
      if (!state) return;
      var summary = state.summary;
      var info = F.FORMAT_BY_ID[state.format];
      var badge = $("[data-src-format]", root);
      var nameEl = $("[data-src-name]", root);
      var sizeEl = $("[data-src-size]", root);
      var modeEl = $("[data-src-mode]", root);

      // Short label for the badge, e.g. "CML (xdNako)" -> "CML"
      var shortName = (info ? info.name : F.formatName(state.format)).split(" (")[0];
      if (badge) badge.textContent = shortName;
      if (nameEl) nameEl.textContent = state.file.name;
      if (sizeEl) sizeEl.textContent = formatBytes(state.file.size);
      if (modeEl) modeEl.textContent = summary.twoPlayer ? "2 players" : "1 player";

      var stats = {
        inputs: formatCount(summary.inputs),
        fixes: formatCount(summary.fixes),
        tpsChanges: formatCount(summary.tpsChanges),
        lastFrame: formatCount(summary.lastFrame),
        tps: formatTps(summary.tps)
      };
      Object.keys(stats).forEach(function (key) {
        var el = root.querySelector('[data-stat="' + key + '"]');
        if (el) el.textContent = stats[key];
      });

      renderLosses();
    }

    function loadFile(file) {
      if (!file) return;
      clearError();
      setStatus("");

      file.arrayBuffer().then(function (buffer) {
        var bytes = new Uint8Array(buffer);
        var format = F.detectFormat(file.name, bytes);
        if (format === F.FORMATS.Unknown) {
          showError("This file is not a recognized macro format.");
          return;
        }
        var macro;
        try {
          macro = F.readMacro(format, bytes);
        } catch (err) {
          showError("Could not read this file: " + (err && err.message ? err.message : "unknown error") + ".");
          return;
        }
        state = {
          file: file,
          format: format,
          macro: macro,
          summary: F.summarizeMacro(macro)
        };

        // Default target: Topaz for other formats, GDR JSON for Topaz files
        select.value = format === F.FORMATS.Topaz && F.FORMAT_BY_ID.gdrjson ? "gdrjson" : "topaz";

        result.hidden = false;
        dropzone.hidden = true;
        renderResult();
        setStatus("Loaded " + file.name + ".");
      }).catch(function () {
        showError("Could not open this file.");
      });
    }

    function resetConverter() {
      state = null;
      clearError();
      setStatus("");
      result.hidden = true;
      dropzone.hidden = false;
      lossesEl.innerHTML = "";
      input.value = "";
      dropzone.focus();
    }

    function convertAndDownload() {
      if (!state) return;
      clearError();
      setStatus("");
      var target = select.value;
      var info = targetInfo();
      if (!info) {
        setStatus("Choose a target format.", true);
        return;
      }
      var data;
      try {
        data = F.writeMacro(target, state.macro);
      } catch (err) {
        setStatus("Could not convert: " + (err && err.message ? err.message : "unknown error") + ".", true);
        return;
      }

      var fileName = baseName(state.file.name) + "." + info.ext;
      var blob = new Blob([data], { type: "application/octet-stream" });
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      setStatus("Downloaded " + fileName + ".");
    }

    dropzone.addEventListener("click", function () {
      input.click();
    });

    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      input.value = "";
      if (file) loadFile(file);
    });

    convertBtn.addEventListener("click", convertAndDownload);
    if (clearBtn) clearBtn.addEventListener("click", resetConverter);
    select.addEventListener("change", function () {
      renderLosses();
      setStatus("");
    });

    // Drag and drop anywhere in the converter card
    function hasFiles(event) {
      var dt = event.dataTransfer;
      if (!dt) return false;
      var types = dt.types || [];
      for (var i = 0; i < types.length; i++) {
        if (types[i] === "Files") return true;
      }
      return false;
    }

    var dragDepth = 0;
    root.addEventListener("dragenter", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth++;
      dropzone.classList.add("is-dragging");
    });
    root.addEventListener("dragover", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    });
    root.addEventListener("dragleave", function (event) {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropzone.classList.remove("is-dragging");
    });
    root.addEventListener("drop", function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      dropzone.classList.remove("is-dragging");
      var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) loadFile(file);
    });

    // Dropping a file outside the card should never navigate away from the page
    ["dragover", "drop"].forEach(function (type) {
      window.addEventListener(type, function (event) {
        if (hasFiles(event)) event.preventDefault();
      });
    });
  }

  function init() {
    initTabs();
    initConverter();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
