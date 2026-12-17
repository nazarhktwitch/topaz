(function () {
  "use strict";

  var DISCORD_URL = "https://discord.gg/gKzWTXSxNy";

  var releaseCfg = {
    repo: "nazarhktwitch/Topaz-Bot",
    apiBase: "https://api.github.com",
    ciFallback: true,
    workflow: "build.yml",
    cacheMinutes: 10
  };
  var cacheKey = "topaz-release-v3";
  var changelogCacheKey = "topaz-changelog-v2";
  var cacheMs = releaseCfg.cacheMinutes * 60 * 1000;

  function $(selector, scope) {
    return (scope || document).querySelector(selector);
  }

  function $all(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  function fetchJson(url) {
    return fetch(url, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store"
    }).then(function (res) {
      if (res.status === 404) {
        var missing = new Error("Not found");
        missing.status = 404;
        throw missing;
      }
      if (!res.ok) {
        var err = new Error("GitHub responded with " + res.status);
        err.status = res.status;
        throw err;
      }
      return res.json();
    });
  }

  function readCache(key) {
    try {
      var raw = sessionStorage.getItem(key);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.time || !parsed.data) return null;
      if (Date.now() - parsed.time > cacheMs) return null;
      return parsed.data;
    } catch (err) {
      return null;
    }
  }

  function writeCache(key, data) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ time: Date.now(), data: data }));
    } catch (err) { /* storage may be disabled */ }
  }

  function isSourceAsset(asset) {
    return /^(Source code|topaz-bot-source)/i.test(asset.name || "");
  }

  function buildReleaseState(release) {
    var assets = (release.assets || []).filter(function (asset) { return !isSourceAsset(asset); });
    var geode = assets.filter(function (asset) { return /\.geode$/i.test(asset.name); });
    var ordered = geode.concat(assets.filter(function (asset) { return geode.indexOf(asset) === -1; }));
    return {
      state: "available",
      tag: release.tag_name || release.name || "Release",
      name: release.name || release.tag_name || "Release",
      publishedAt: release.published_at || "",
      htmlUrl: release.html_url || ("https://github.com/" + releaseCfg.repo + "/releases"),
      body: release.body || "",
      assets: ordered.map(function (asset) {
        return {
          name: asset.name,
          size: asset.size || 0,
          downloadUrl: asset.browser_download_url || asset.downloadUrl || release.html_url
        };
      })
    };
  }

  async function fetchCiState() {
    var workflow = releaseCfg.workflow || "build.yml";
    var runsUrl = releaseCfg.apiBase + "/repos/" + releaseCfg.repo + "/actions/workflows/" + encodeURIComponent(workflow) + "/runs?status=success&per_page=1";
    var runs = await fetchJson(runsUrl);
    var run = runs && runs.workflow_runs && runs.workflow_runs[0];
    if (!run) return { state: "unreleased" };

    var artifactsUrl = releaseCfg.apiBase + "/repos/" + releaseCfg.repo + "/actions/runs/" + run.id + "/artifacts?per_page=20";
    var artifacts = await fetchJson(artifactsUrl);
    var usable = (artifacts.artifacts || []).filter(function (artifact) { return !artifact.expired; });
    if (!usable.length) return { state: "unreleased" };

    // Prefer the merged .geode artifact if the workflow produced more than one
    usable.sort(function (a, b) {
      var rankA = /\.geode$/i.test(a.name) ? 0 : 1;
      var rankB = /\.geode$/i.test(b.name) ? 0 : 1;
      return rankA - rankB;
    });

    return {
      state: "ci",
      runId: run.id,
      runUrl: run.html_url || ("https://github.com/" + releaseCfg.repo + "/actions/runs/" + run.id),
      sha: (run.head_sha || "").slice(0, 7),
      branch: run.head_branch || "main",
      updatedAt: run.updated_at || run.created_at || "",
      artifacts: usable.map(function (artifact) {
        return {
          id: artifact.id,
          name: artifact.name,
          size: artifact.size_in_bytes || 0,
          downloadUrl: "https://github.com/" + releaseCfg.repo + "/actions/runs/" + run.id + "/artifacts/" + artifact.id
        };
      })
    };
  }

  async function loadReleaseState() {
    var cached = readCache(cacheKey);
    if (cached) return cached;

    var result;
    try {
      var release = await fetchJson(releaseCfg.apiBase + "/repos/" + releaseCfg.repo + "/releases/latest");
      if (release && (release.tag_name || release.name)) {
        result = buildReleaseState(release);
      } else {
        result = { state: "unreleased" };
      }
    } catch (err) {
      if (err && err.status === 404) {
        if (releaseCfg.ciFallback) {
          try {
            result = await fetchCiState();
          } catch (ciErr) {
            result = { state: "unreleased" };
          }
        } else {
          result = { state: "unreleased" };
        }
      } else {
        // Rate limit or offline
        result = { state: "error" };
      }
    }

    // Do not pin transient errors in the session cache; let a retry hit GitHub again
    if (result.state !== "error") writeCache(cacheKey, result);
    return result;
  }

  function formatDate(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    try {
      return new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(date);
    } catch (err) {
      return date.toISOString().slice(0, 10);
    }
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return "";
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function actionButton(kind, icon, label) {
    var a = document.createElement("a");
    a.className = "btn " + (kind === "primary" ? "btn-primary" : "btn-ghost");
    if (icon) {
      var img = document.createElement("img");
      img.src = icon;
      img.width = 18;
      img.height = 18;
      img.ariaHidden = true;
      a.appendChild(img);
      var text = document.createElement("span");
      text.textContent = label;
      a.appendChild(text);
    } else {
      a.textContent = label;
    }
    return a;
  }

  function applyReleaseState(data) {
    var state = data.state || "unreleased";
    var repoStatus = "Closed for now";
    var repoTitle = "The bot repository is closed for now";

    if (state === "available" || state === "ci") {
      repoStatus = "Public";
      repoTitle = "Open nazarhktwitch/Topaz-Bot on GitHub";
    }

    document.documentElement.setAttribute("data-release-state", state);
    var status = $("[data-repo-status]");
    if (status) status.textContent = repoStatus;

    $all("[data-repo-link]").forEach(function (link) {
      link.setAttribute("title", repoTitle);
      link.setAttribute("href", "https://github.com/nazarhktwitch/topaz");
    });

    applyDownloadDetails(data);
  }

  function applyDownloadDetails(data) {
    var board = $("[data-release-board]");
    if (!board) return;
    var state = data.state || "unreleased";

    board.classList.remove("is-loading", "is-unreleased", "is-available", "is-ci", "is-error");
    board.classList.add("is-" + state);

    var title = $("[data-board-title]", board);
    var text = $("[data-board-text]", board);
    var actions = $("[data-board-actions]", board);
    var assets = $("[data-board-assets]", board);

    if (assets) {
      assets.hidden = true;
      assets.innerHTML = "";
    }
    if (actions) actions.innerHTML = "";

    function discordButton(label) {
      var a = actionButton("primary", "assets/img/discord.svg", label || "Join the Discord");
      a.href = DISCORD_URL;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    }

    function externalButton(kind, label, href) {
      var a = actionButton(kind, null, label);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    }

    if (state === "available") {
      if (title) title.textContent = data.name || data.tag;
      if (text) {
        text.textContent = data.assets.length
          ? "The latest public build is ready. Download the .geode package below and install it."
          : "The latest release is live on GitHub. Open it below for download links and release notes.";
      }
      if (actions) {
        data.assets.forEach(function (asset) {
          var a = actionButton("primary", "assets/img/download.svg", "Download " + asset.name);
          a.href = asset.downloadUrl;
          actions.appendChild(a);
        });
        actions.appendChild(externalButton("ghost", "Release notes", data.htmlUrl));
      }
      if (assets) {
        assets.hidden = false;
        var heading = document.createElement("h3");
        heading.className = "sub-title";
        heading.textContent = "Assets";
        assets.appendChild(heading);
        if (data.assets.length) {
          var list = document.createElement("ul");
          list.className = "asset-list";
          data.assets.forEach(function (asset) {
            var li = document.createElement("li");
            var link = document.createElement("a");
            link.href = asset.downloadUrl;
            link.className = "asset-row";
            var name = document.createElement("span");
            name.className = "asset-name";
            name.textContent = asset.name;
            var arrow = document.createElement("span");
            arrow.className = "asset-arrow";
            arrow.textContent = "Download";
            link.appendChild(name);
            link.appendChild(arrow);
            li.appendChild(link);
            list.appendChild(li);
          });
          assets.appendChild(list);
        } else {
          var empty = document.createElement("p");
          empty.className = "asset-empty";
          empty.textContent = "No downloadable assets are attached to this release yet.";
          assets.appendChild(empty);
        }
        if (data.body) {
          var notesHeading = document.createElement("h3");
          notesHeading.className = "sub-title";
          notesHeading.textContent = "Release notes";
          var pre = document.createElement("div");
          pre.className = "release-notes";
          pre.textContent = data.body;
          assets.appendChild(notesHeading);
          assets.appendChild(pre);
        }
      }
    } else if (state === "ci") {
      if (title) title.textContent = "Unreleased CI build";
      if (text) {
        text.textContent = "A tagged release has not shipped yet, but the latest successful build from " + (data.branch || "main") + " is available as a GitHub Actions artifact. It is automated and may be unstable. GitHub sign-in is required to download it.";
      }
      if (actions) {
        data.artifacts.forEach(function (artifact) {
          var a = actionButton("primary", "assets/img/download.svg", "Download " + artifact.name + " (CI)");
          a.href = artifact.downloadUrl;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          actions.appendChild(a);
        });
        actions.appendChild(externalButton("ghost", "Open workflow run", data.runUrl));
      }
    } else if (state === "error") {
      if (title) title.textContent = "Release feed unavailable";
      if (text) text.textContent = "The site could not reach GitHub just now. Alpha builds are still shared on Discord. Try again in a moment.";
      if (actions) {
        actions.appendChild(discordButton());
        var retry = document.createElement("button");
        retry.type = "button";
        retry.className = "btn btn-ghost";
        retry.textContent = "Try again";
        retry.addEventListener("click", function () {
          retry.disabled = true;
          retry.textContent = "Checking...";
          loadReleaseState().then(applyReleaseState).catch(function () {
            applyReleaseState({ state: "error" });
          });
        });
        actions.appendChild(retry);
      }
    } else {
      if (actions) actions.appendChild(discordButton());
    }
  }

  function initRelease() {
    if (!$("[data-release-board]")) return;
    applyReleaseState({ state: "unreleased" });
    //*! Uncomment on release:
    // loadReleaseState().then(applyReleaseState).catch(function () {
    //   applyReleaseState({ state: "error" });
    // });
  }

  function buildChangelogEntry(release) {
    var li = document.createElement("li");
    li.className = "changelog-entry";

    var head = document.createElement("div");
    head.className = "changelog-entry-head";

    var tag = document.createElement("span");
    tag.className = "changelog-tag";
    tag.textContent = release.tag_name || release.name || "Release";
    head.appendChild(tag);

    var dateText = formatDate(release.published_at);
    if (dateText) {
      var date = document.createElement("span");
      date.className = "changelog-date";
      date.textContent = dateText;
      head.appendChild(date);
    }

    var kind = document.createElement("span");
    kind.className = "changelog-kind";
    kind.textContent = release.prerelease ? "Pre-release" : "Release";
    head.appendChild(kind);

    if (release.html_url) {
      var link = document.createElement("a");
      link.className = "changelog-entry-link";
      link.href = release.html_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Release page";
      head.appendChild(link);
    }

    li.appendChild(head);

    var body = (release.body || "").trim();
    var notes = document.createElement("div");
    notes.className = "release-notes";
    notes.textContent = body || "No release notes were attached to this release.";
    li.appendChild(notes);

    return li;
  }

  function renderChangelog(releases, failed) {
    var list = $("[data-changelog-list]");
    var empty = $("[data-changelog-empty]");
    if (!list) return;

    var items = (releases || []).filter(function (release) {
      return release && !release.draft && (release.tag_name || release.name);
    });
    list.innerHTML = "";

    if (!items.length) {
      list.hidden = true;
      if (empty) {
        empty.hidden = false;
        var heading = $("h3", empty);
        var copy = $("p", empty);
        if (heading) heading.textContent = failed ? "Could not load releases" : "No releases yet";
        if (copy) {
          copy.textContent = failed
            ? "GitHub is unreachable right now. Release notes will appear here when the repository opens."
            : "Release notes will be posted on GitHub Releases once public builds ship.";
        }
      }
      return;
    }

    items.forEach(function (release) {
      list.appendChild(buildChangelogEntry(release));
    });
    list.hidden = false;
    if (empty) empty.hidden = true;
  }

  async function loadChangelog() {
    var cached = readCache(changelogCacheKey);
    if (cached) return cached;
    var url = releaseCfg.apiBase + "/repos/" + releaseCfg.repo + "/releases?per_page=6";
    var releases = await fetchJson(url);
    var list = Array.isArray(releases) ? releases : [];
    writeCache(changelogCacheKey, list);
    return list;
  }

  function initChangelog() {
    if (!$("[data-changelog]")) return;
    renderChangelog([], false);
    //*! Uncomment on release:
    // loadChangelog().then(function (list) {
    //   renderChangelog(list, false);
    // }).catch(function (err) {
    //   // A 404 on a private repository just means there are no public releases yet
    //   renderChangelog([], !(err && err.status === 404));
    // });
  }

  function init() {
    initRelease();
    initChangelog();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Exposed for tests and future page scripts
  window.TopazSite = {
    formatDate: formatDate,
    formatBytes: formatBytes,
    loadReleaseState: loadReleaseState,
    applyReleaseState: applyReleaseState,
    loadChangelog: loadChangelog,
    renderChangelog: renderChangelog
  };
})();
