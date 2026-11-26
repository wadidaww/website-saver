'use strict';

/**
 * Plans a whole-page screenshot made from visible-area photos taken while scrolling down.
 * Pure functions only: no DOM and no Node APIs, so the extension service worker and the tests share it.
 */

// Chrome refuses canvases taller than 32,767 pixels or larger than 268,435,456 pixels in all.
const MAX_CANVAS_SIDE = 32767;
const MAX_CANVAS_AREA = 268435456;
// Enough for very long pages while keeping the service worker's memory use reasonable.
const MAX_FRAMES = 60;

/** The tallest image, in device pixels, that a canvas `width` device pixels wide can hold. */
function maxImageHeight(width) {
  if (!(width > 0)) return 0;
  return Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_AREA / width));
}

/**
 * Where to scroll next, or null when the page is done. `view` is what the page reported after the
 * last scroll: `y` (where it really is), `viewportHeight` and `scrollHeight`, all in CSS pixels.
 * `scale` is device pixels per CSS pixel, `frames` the photos taken so far and `maxHeight` the
 * tallest image allowed, in device pixels.
 */
function nextScrollTop(view, scale, frames, maxHeight) {
  if (frames >= MAX_FRAMES) return null;
  const bottom = view.y + view.viewportHeight;
  if (bottom >= view.scrollHeight - 1) return null;
  if (bottom * scale >= maxHeight) return null;
  return Math.min(bottom, view.scrollHeight - view.viewportHeight);
}

/**
 * How to draw the photos onto one image. Each frame is `{ y, width, height }`: the scroll position
 * in CSS pixels when it was taken and the photo's size in device pixels. `viewport` is the page's
 * `innerWidth` and `clientWidth` (the width without the scroll bar) in CSS pixels.
 *
 * Only the rows no earlier photo covered are drawn, so where the last photo overlaps the one before
 * it (the bottom of the page rarely lands on a whole screen), the earlier photo is kept. That keeps
 * a fixed header from the first photo even when the second one starts inside it.
 */
function stitchPlan(frames, viewport) {
  if (!frames.length) throw new Error('No screenshots to join.');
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
