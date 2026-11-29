#!/usr/bin/env node
// CLIPPER test suite — zero dependencies (Node >= 18).
// Validates manifest, DNR rules, repo hygiene, and content.js behavior
// in a stubbed DOM. Run with: npm test
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

const SKIP_SELECTOR = ".ytp-ad-skip-button, .ytp-ad-skip-button-modern";
const AD_UI_SELECTOR = ".ytp-ad-module, .ytp-ad-text";

// Chrome declarativeNetRequest valid resourceTypes (RuleCondition.resourceTypes)
const VALID_RESOURCE_TYPES = new Set([
  "main_frame", "sub_frame", "stylesheet", "script", "image", "font",
  "object", "xmlhttprequest", "ping", "csp_report", "media", "websocket",
  "webtransport", "webbundle", "other",
]);

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL ${name}\n       ${String(err.message).split("\n").join("\n       ")}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

// ---------------------------------------------------------------------------
// A. manifest.json
// ---------------------------------------------------------------------------
section("manifest.json");

let manifest;
test("manifest.json parses as JSON", () => {
  manifest = JSON.parse(read("manifest.json"));
});

test("manifest is MV3 with sane identity and version", () => {
  assert.strictEqual(manifest.manifest_version, 3);
  assert.ok(manifest.name && manifest.name.trim().length > 0, "missing name");
  assert.match(manifest.version, /^\d+(\.\d+){0,3}$/, `bad version: ${manifest.version}`);
  assert.ok(manifest.description && manifest.description.length <= 132, "bad description");
  assert.ok(manifest.minimum_chrome_version, "missing minimum_chrome_version (requestDomains needs Chrome 101+)");
});

test("permissions are minimal and include declarativeNetRequest", () => {
  assert.ok(Array.isArray(manifest.permissions), "permissions must be an array");
  assert.ok(manifest.permissions.includes("declarativeNetRequest"), "missing declarativeNetRequest");
  for (const p of manifest.permissions) {
    assert.ok(
      ["declarativeNetRequest", "declarativeNetRequestFeedback", "declarativeNetRequestWithHostAccess"].includes(p),
      `unexpected permission: ${p}`
    );
  }
});

test("DNR ruleset is declared and rules.json exists", () => {
  const rulesets = manifest.declarative_net_request?.rule_resources;
  assert.ok(Array.isArray(rulesets) && rulesets.length > 0, "missing rule_resources");
  for (const rs of rulesets) {
    assert.ok(rs.id && rs.path, "ruleset needs id and path");
    assert.strictEqual(rs.enabled, true, `ruleset ${rs.id} should be enabled`);
    assert.ok(exists(rs.path), `ruleset file missing: ${rs.path}`);
  }
});

test("content_scripts reference existing files and run at document_start", () => {
  const cs = manifest.content_scripts;
  assert.ok(Array.isArray(cs) && cs.length > 0, "missing content_scripts");
  for (const entry of cs) {
    for (const f of entry.js || []) assert.ok(exists(f), `missing content script: ${f}`);
    for (const f of entry.css || []) assert.ok(exists(f), `missing content css: ${f}`);
    assert.strictEqual(entry.run_at, "document_start");
    assert.ok(entry.matches?.length > 0, "content script needs match patterns");
  }
});

test("declared icons exist and are real PNGs", () => {
  assert.ok(manifest.icons, "manifest.icons missing");
  for (const [size, rel] of Object.entries(manifest.icons)) {
    assert.match(size, /^\d+$/, `bad icon size key: ${size}`);
    assert.ok(exists(rel), `icon file missing: ${rel}`);
    const buf = fs.readFileSync(path.join(ROOT, rel));
    assert.ok(buf.length > 100, `icon too small: ${rel}`);
    assert.deepStrictEqual(
      [...buf.subarray(0, 4)],
      [0x89, 0x50, 0x4e, 0x47],
      `${rel} is not a PNG`
    );
  }
});

// ---------------------------------------------------------------------------
// B. rules.json (DNR invariants — one schema error voids the whole ruleset)
// ---------------------------------------------------------------------------
section("rules.json");

let rules;
test("rules.json parses as a JSON array", () => {
  rules = JSON.parse(read("rules.json"));
  assert.ok(Array.isArray(rules) && rules.length > 0, "rules must be a non-empty array");
});

test("rule ids are unique positive integers", () => {
  const ids = rules.map((r) => r.id);
  for (const id of ids) {
    assert.ok(Number.isInteger(id) && id > 0, `bad rule id: ${id}`);
  }
  assert.strictEqual(new Set(ids).size, ids.length, "duplicate rule ids");
});

test("each rule has priority, a block action, and a condition", () => {
  for (const r of rules) {
    assert.ok(Number.isInteger(r.priority) && r.priority >= 1, `rule ${r.id}: bad priority`);
    assert.strictEqual(r.action?.type, "block", `rule ${r.id}: expected block action`);
    assert.ok(r.condition && typeof r.condition === "object", `rule ${r.id}: missing condition`);
  }
});

test("every resourceTypes entry is a valid DNR resource type", () => {
  for (const r of rules) {
    const types = r.condition.resourceTypes;
    assert.ok(Array.isArray(types) && types.length > 0, `rule ${r.id}: resourceTypes missing`);
    for (const t of types) {
      assert.ok(VALID_RESOURCE_TYPES.has(t), `rule ${r.id}: invalid resourceType "${t}"`);
    }
  }
});

test("domain rules use requestDomains (no loose urlFilter substring matching)", () => {
  for (const r of rules) {
    const c = r.condition;
    const hasMatcher = c.requestDomains || c.urlFilter || c.regexFilter;
    assert.ok(hasMatcher, `rule ${r.id}: condition has no URL matcher`);
    if (c.urlFilter) {
      // If urlFilter is used it must be paired with requestDomains so it can
      // only match inside the intended domains (issue #1, finding 5).
      assert.ok(
        Array.isArray(c.requestDomains) && c.requestDomains.length > 0,
        `rule ${r.id}: bare urlFilter "${c.urlFilter}" without requestDomains`
      );
    }
  }
  const domainRule = rules.find((r) => r.action?.type === "block" && r.id === 1);
  assert.ok(domainRule?.condition.requestDomains?.length > 0, "rule 1 should use requestDomains");
});

test("rule 3 scopes the YouTube ads beacon to youtube.com", () => {
  const beacon = rules.find((r) => r.condition.urlFilter?.includes("/api/stats/ads"));
  assert.ok(beacon, "missing /api/stats/ads rule");
  assert.deepStrictEqual(beacon.condition.requestDomains, ["youtube.com"]);
});

// ---------------------------------------------------------------------------
// C. Repo hygiene (issue #1, findings 3, 4, 8, 9)
// ---------------------------------------------------------------------------
section("repo hygiene");

test("README.md has no NUL bytes and contains onboarding content", () => {
  const buf = fs.readFileSync(path.join(ROOT, "README.md"));
  assert.ok(!buf.includes(0x00), "README.md contains NUL bytes");
  const md = buf.toString("utf8");
  assert.ok(md.length > 1000, `README too short (${md.length} bytes)`);
  for (const needle of ["Load unpacked", "npm test", "Privacy", "License"]) {
    assert.ok(md.includes(needle), `README missing section: "${needle}"`);
  }
});

test("LICENSE is present and is MIT", () => {
  assert.ok(exists("LICENSE"), "LICENSE file missing");
  assert.ok(read("LICENSE").startsWith("MIT License"), "LICENSE is not MIT");
});

test("package.json exposes a test script", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.strictEqual(pkg.scripts?.test, "node tests/run.js");
});

test(".gitignore covers node_modules", () => {
  assert.ok(exists(".gitignore"), ".gitignore missing");
  assert.ok(read(".gitignore").includes("node_modules"), ".gitignore missing node_modules");
});

test("GitHub Actions workflow runs the test suite", () => {
  const wf = ".github/workflows/ci.yml";
  assert.ok(exists(wf), `missing ${wf}`);
  assert.ok(read(wf).includes("npm test"), "workflow does not run npm test");
});

// ---------------------------------------------------------------------------
// D. content.js behavior in a stubbed DOM (issue #1, findings 1, 6)
// ---------------------------------------------------------------------------
section("content.js behavior");

const CONTENT_SRC = read("content.js");

function makeSandbox() {
  const state = {
    appended: [],
    styles: new Map(),
    timers: new Map(),
    nextTimerId: 0,
    timeouts: [],
    observers: [],
    clicks: 0,
    skipBtn: null,
    adClass: false,
    adUi: false,
    hasHead: true,
    hasDocEl: true,
    video: { paused: false, readyState: 4, duration: 30, currentTime: 5 },
  };

  const append = (el) => {
    state.appended.push(el);
    if (el.id) state.styles.set(el.id, el);
  };

  state.player = {
    classList: { contains: (c) => c === "ad-showing" && state.adClass },
    querySelector: (sel) => (state.adUi && sel === AD_UI_SELECTOR ? { nodeType: 1 } : null),
    querySelectorAll: (sel) => (sel === "video" ? [state.video] : []),
  };

  const documentStub = {
    get head() { return state.hasHead ? { appendChild: append } : null; },
    get documentElement() { return state.hasDocEl ? { appendChild: append } : null; },
    body: null,
    getElementById(id) {
      if (id === "yt-adblock-style") return state.styles.get(id) || null;
      if (id === "movie_player") return state.player;
      return null;
    },
    createElement: (tag) => ({ tagName: tag, id: "", textContent: "" }),
    querySelector: (sel) => (sel === SKIP_SELECTOR ? state.skipBtn : null),
    querySelectorAll: () => [],
  };

  class ObserverStub {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      state.observers.push(this);
    }
    observe(target, opts) {
      this.target = target;
      this.opts = opts;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const sandbox = {
    console: { debug() {}, log() {}, warn() {}, error() {} },
    setInterval(fn, ms) {
      const id = ++state.nextTimerId;
      state.timers.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      state.timers.delete(id);
    },
    setTimeout(fn, ms) {
      state.timeouts.push({ fn, ms });
      return state.timeouts.length;
    },
    clearTimeout() {},
    MutationObserver: ObserverStub,
    document: documentStub,
  };

  vm.createContext(sandbox);

  state.run = () => vm.runInContext(CONTENT_SRC, sandbox);
  state.tick = () => {
    for (const t of [...state.timers.values()]) t.fn();
  };
  state.flushTimeouts = () => {
    for (const t of state.timeouts.splice(0)) t.fn();
  };
  return state;
}

test("injects scoped ad-hiding CSS immediately (no player-root hiding)", () => {
  const s = makeSandbox();
  s.run();
  assert.strictEqual(s.appended.length, 1, "style should be appended exactly once");
  const style = s.appended[0];
  assert.strictEqual(style.id, "yt-adblock-style");
  const css = style.textContent;
  assert.ok(css.includes("#player-ads"), "CSS should hide #player-ads");
  assert.ok(css.includes(".video-ads"), "CSS should hide .video-ads");
  assert.ok(css.includes("ytd-ad-slot-renderer"), "CSS should hide ad renderers");
  // The original bug: `.ad-showing` sits on the player root (#movie_player)
  assert.ok(!/\.ad-showing\s*[,{]/.test(css), "CSS must not hide .ad-showing (player root)");
});

test("does nothing when no ad is present", () => {
  const s = makeSandbox();
  s.run();
  s.tick();
  assert.strictEqual(s.clicks, 0, "should not click anything");
  assert.strictEqual(s.video.currentTime, 5, "must not touch the video without an ad");
});

test("clicks the skip button when present", () => {
  const s = makeSandbox();
  s.skipBtn = { click: () => { s.clicks++; } };
  s.run();
  s.tick();
  assert.strictEqual(s.clicks, 1, "skip button should be clicked");
  assert.strictEqual(s.video.currentTime, 5, "seek is skipped when the button exists");
});

test("fast-forwards only when ad mode is confirmed (ad-showing + ad UI)", () => {
  const s = makeSandbox();
  s.adClass = true;
  s.adUi = true;
  s.run();
  s.tick();
  assert.strictEqual(s.video.currentTime, 30, "ad should be fast-forwarded to its end");
});

test("guard: ad-showing without ad UI does not touch the video", () => {
  const s = makeSandbox();
  s.adClass = true;
  s.adUi = false;
  s.run();
  s.tick();
  assert.strictEqual(s.video.currentTime, 5, "stale class alone must not trigger a seek");
});

test("guard: ad UI without ad-showing does not touch the video", () => {
  const s = makeSandbox();
  s.adClass = false;
  s.adUi = true;
  s.run();
  s.tick();
  assert.strictEqual(s.video.currentTime, 5, "ad UI alone must not trigger a seek");
});

test("MutationObserver is registered, debounced, and watching class changes", () => {
  const s = makeSandbox();
  s.skipBtn = { click: () => { s.clicks++; } };
  s.run();
  assert.strictEqual(s.observers.length, 1, "observer should be created");
  const obs = s.observers[0];
  assert.strictEqual(obs.opts.subtree, true);
  // Copy into a local-realm array: values created inside the vm context belong
  // to a different realm, which deepStrictEqual rejects by prototype.
  assert.deepStrictEqual([...obs.opts.attributeFilter], ["class"]);

  // Two rapid mutations → one debounced skipAds run
  obs.cb();
  obs.cb();
  assert.strictEqual(s.timeouts.length, 1, "mutations should be debounced");
  s.flushTimeouts();
  assert.strictEqual(s.clicks, 1, "debounced run should click skip exactly once");
});

test("re-injection does not stack timers, styles, or observers", () => {
  const s = makeSandbox();
  s.run();
  s.run(); // simulate extension reload re-running the content script
  assert.strictEqual(s.timers.size, 1, `expected 1 interval, got ${s.timers.size}`);
  assert.strictEqual(s.appended.length, 1, "style must not be duplicated");
  assert.strictEqual(s.observers.length, 2, "second observer should exist");
  assert.strictEqual(s.observers[0].disconnected, true, "old observer must be disconnected");
});

test("style injection falls back to polling when head/html are missing", () => {
  const s = makeSandbox();
  s.hasHead = false;
  s.hasDocEl = false;
  s.run();
  assert.strictEqual(s.appended.length, 0, "nothing to append to yet");
  assert.strictEqual(s.timers.size, 2, "poll timer + skip timer expected");
  s.hasHead = true;
  s.tick(); // poll fires, appends style, clears itself; skip timer runs harmlessly
  assert.strictEqual(s.appended.length, 1, "style should be appended once head exists");
  assert.strictEqual(s.timers.size, 1, "poll timer should clear itself");
});

// ---------------------------------------------------------------------------
console.log("");
if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("All tests passed");
