"use strict";
var KeeperLayout = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/shared/layout.js
  var require_layout = __commonJS({
    "src/shared/layout.js"(exports, module) {
      var FORMAT = "website-keeper/1";
      var MAX_SLUG_LENGTH = 100;
      var FNV_OFFSET = 2166136261;
      var FNV_PRIME = 16777619;
      var WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
      var SECRET_PARAMETER = /token|secret|passw|api[-_]?key|access[-_]?key|signature|session|auth|credential|^(?:code|sig|key|jwt|otp|ticket)$/i;
      var REDACTED = "REDACTED";
      var SNAPSHOT_POLICY = `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'">`;
      function shortHash(text) {
        let hash = FNV_OFFSET;
        for (let i = 0; i < text.length; i += 1) {
          hash ^= text.charCodeAt(i);
          hash = Math.imul(hash, FNV_PRIME);
        }
        return (hash >>> 0).toString(16).padStart(8, "0");
      }
      function sanitizeSegment(text) {
        return String(text).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
      }
      function safeDecode(segment) {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      }
      function parseHttpUrl(url) {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error(`Only http and https URLs can be kept, got: ${parsed.protocol}`);
        }
        return parsed;
      }
      function hostDir(url) {
        const parsed = parseHttpUrl(url);
        const isIpv6 = parsed.hostname.startsWith("[");
        const name = isIpv6 ? `ipv6-${parsed.hostname.slice(1, -1).replace(/:/g, "-")}` : parsed.hostname;
        return sanitizeSegment(parsed.port ? `${name}_${parsed.port}` : name) || "unknown-host";
      }
      function redactUrl(url) {
        const parsed = parseHttpUrl(url);
        for (const key of new Set(parsed.searchParams.keys())) {
          if (SECRET_PARAMETER.test(key)) parsed.searchParams.set(key, REDACTED);
        }
        if (/=/.test(parsed.hash) && SECRET_PARAMETER.test(parsed.hash)) parsed.hash = "";
        return parsed.href;
      }
      function pageSlug(url) {
        const parsed = parseHttpUrl(url);
        const rawSegments = parsed.pathname.split("/").filter(Boolean);
        const segments = rawSegments.map((segment) => sanitizeSegment(safeDecode(segment)));
        const joined = segments.filter(Boolean).join("__") || "index";
        const isExact = joined.length <= MAX_SLUG_LENGTH && rawSegments.every((segment, index) => segment === segments[index] && !segment.includes("__")) && !(rawSegments.length === 1 && rawSegments[0] === "index") && !rawSegments.some((segment) => WINDOWS_RESERVED_NAME.test(segment.split(".")[0]));
        const base = isExact ? joined : `${joined.slice(0, MAX_SLUG_LENGTH)}-${shortHash(rawSegments.join("/"))}`;
        return parsed.search ? `${base}--q${shortHash(parsed.search)}` : base;
      }
      function pageDir(url) {
        return `${hostDir(url)}/${pageSlug(url)}`;
      }
      function frontMatter(meta) {
        const fields = [
          ["title", meta.title],
          ["url", meta.url],
          ["captured_at", meta.capturedAt],
          ["description", meta.description],
          ["author", meta.author],
          ["published", meta.publishedTime],
          ["content_mode", meta.contentMode]
        ];
        const lines = fields.filter(([, value]) => value !== void 0 && value !== null && value !== "").map(([key, value]) => `${key}: ${JSON.stringify(String(value))}`);
        return `---
${lines.join("\n")}
---

`;
      }
      var META_TEXT_FIELDS = ["title", "description", "siteName", "author", "publishedTime", "image", "language", "capturedAt", "contentMode", "canonicalUrl"];
      function withSnapshotPolicy(html) {
        const doctype = html.match(/^\s*<!doctype[^>]*>\s*/i);
        const start = doctype ? doctype[0].length : 0;
        return `${html.slice(0, start)}${SNAPSHOT_POLICY}
${html.slice(start)}`;
      }
      function validateBundle(bundle) {
        if (!bundle || typeof bundle !== "object") throw new Error("Bundle is not an object.");
        if (bundle.format !== FORMAT) {
          throw new Error(`Unsupported bundle format: ${JSON.stringify(bundle.format)} (expected ${FORMAT}).`);
        }
        if (!bundle.meta || typeof bundle.meta.url !== "string") throw new Error("Bundle is missing meta.url.");
        parseHttpUrl(bundle.meta.url);
        for (const field of META_TEXT_FIELDS) {
          const value = bundle.meta[field];
          if (value != null && typeof value !== "string") throw new Error(`Bundle meta.${field} must be text.`);
        }
        if (typeof bundle.markdown !== "string") throw new Error("Bundle is missing markdown.");
        if (bundle.html != null && typeof bundle.html !== "string") throw new Error("Bundle html must be a string.");
        if (bundle.screenshot != null && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(bundle.screenshot)) {
          throw new Error("Bundle screenshot must be a PNG data URL.");
        }
        if (bundle.pdf != null && !/^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/.test(bundle.pdf)) {
          throw new Error("Bundle pdf must be a PDF data URL.");
        }
        return bundle;
      }
      function bundleFiles(bundle) {
        validateBundle(bundle);
        const json = (value) => `${JSON.stringify(value, null, 2)}
`;
        const files = [
          { name: "page.md", mime: "text/markdown", text: frontMatter(bundle.meta) + bundle.markdown + "\n" },
          { name: "meta.json", mime: "application/json", text: json(bundle.meta) }
        ];
        if (bundle.html) files.push({ name: "page.html", mime: "text/html", text: withSnapshotPolicy(bundle.html) });
        if (bundle.elements) files.push({ name: "elements.json", mime: "application/json", text: json(bundle.elements) });
        if (bundle.screenshot) files.push({ name: "screenshot.png", mime: "image/png", dataUrl: bundle.screenshot });
        if (bundle.pdf) files.push({ name: "page.pdf", mime: "application/pdf", dataUrl: bundle.pdf });
        return files;
      }
      module.exports = {
        FORMAT,
        shortHash,
        sanitizeSegment,
        hostDir,
        pageSlug,
        pageDir,
        redactUrl,
        REDACTED,
        SNAPSHOT_POLICY,
        frontMatter,
        validateBundle,
        bundleFiles
      };
    }
  });
  return require_layout();
})();
