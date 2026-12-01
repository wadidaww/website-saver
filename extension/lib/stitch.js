"use strict";
var KeeperStitch = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/shared/stitch.js
  var require_stitch = __commonJS({
    "src/shared/stitch.js"(exports, module) {
      var MAX_CANVAS_SIDE = 32767;
      var MAX_CANVAS_AREA = 268435456;
      var MAX_FRAMES = 60;
      function maxImageHeight(width) {
        if (!(width > 0)) return 0;
        return Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_AREA / width));
      }
      function nextScrollTop(view, scale, frames, maxHeight) {
        if (frames >= MAX_FRAMES) return null;
        const bottom = view.y + view.viewportHeight;
        if (bottom >= view.scrollHeight - 1) return null;
        if (bottom * scale >= maxHeight) return null;
        return Math.min(bottom, view.scrollHeight - view.viewportHeight);
      }
      function stitchPlan(frames, viewport) {
        if (!frames.length) throw new Error("No screenshots to join.");
        const scale = frames[0].width / viewport.innerWidth;
        const contentWidth = Math.round((viewport.clientWidth || viewport.innerWidth) * scale);
        const width = Math.max(1, Math.min(frames[0].width, contentWidth));
        const limit = maxImageHeight(width);
        const draws = [];
        let covered = 0;
        frames.forEach((frame, index) => {
          const top = Math.round(frame.y * scale);
          const bottom = Math.min(top + frame.height, limit);
          const from = Math.max(top, covered);
          if (bottom <= from) return;
          draws.push({ index, sx: 0, sy: from - top, sw: Math.min(width, frame.width), sh: bottom - from, dx: 0, dy: from });
          covered = bottom;
        });
        return { width, height: covered, scale, draws };
      }
      module.exports = { MAX_CANVAS_SIDE, MAX_CANVAS_AREA, MAX_FRAMES, maxImageHeight, nextScrollTop, stitchPlan };
    }
  });
  return require_stitch();
})();
