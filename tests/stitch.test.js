'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const stitch = require('../src/shared/stitch');

const view = (y, scrollHeight, viewportHeight = 700) => ({ y, viewportHeight, scrollHeight });

test('scrolling goes one screen at a time and stops at the bottom of the page', () => {
  assert.equal(stitch.nextScrollTop(view(0, 2000), 1, 1, 30000), 700);
  assert.equal(stitch.nextScrollTop(view(700, 2000), 1, 2, 30000), 1300, 'the last screen ends at the bottom');
  assert.equal(stitch.nextScrollTop(view(1300, 2000), 1, 3, 30000), null);
  assert.equal(stitch.nextScrollTop(view(0, 700), 1, 1, 30000), null, 'a page that fits on screen is one photo');
});

test('scrolling stops at the image size limit and after the most screens allowed', () => {
  assert.equal(stitch.nextScrollTop(view(14000, 100000), 2, 10, 29000), null, '14,700 CSS pixels at 2x is past 29,000');
  assert.equal(stitch.nextScrollTop(view(14000, 100000), 2, 10, 30000), 14700);
  assert.equal(stitch.nextScrollTop(view(0, 100000), 1, stitch.MAX_FRAMES, 30000), null);
  assert.equal(stitch.maxImageHeight(1000), stitch.MAX_CANVAS_SIDE);
  assert.equal(stitch.maxImageHeight(10000), Math.floor(stitch.MAX_CANVAS_AREA / 10000));
});

test('joined photos cover the page once, keep the earlier photo where they overlap and leave out the scroll bar', () => {
  const frames = [
    { y: 0, width: 2560, height: 1400 },
    { y: 700, width: 2560, height: 1400 },
    { y: 1300, width: 2560, height: 1400 }
  ];
  const plan = stitch.stitchPlan(frames, { innerWidth: 1280, clientWidth: 1265 });
  assert.equal(plan.scale, 2);
  assert.equal(plan.width, 2530);
  assert.equal(plan.height, 4000);
  assert.deepEqual(
    plan.draws.map(({ index, sy, sh, dy }) => ({ index, sy, sh, dy })),
    [
      { index: 0, sy: 0, sh: 1400, dy: 0 },
      { index: 1, sy: 0, sh: 1400, dy: 1400 },
      { index: 2, sy: 200, sh: 1200, dy: 2800 }
    ]
  );
});

test('a joined image never grows past what a canvas can hold', () => {
  const frames = Array.from({ length: 40 }, (_, index) => ({ y: index * 1000, width: 1000, height: 1000 }));
  const plan = stitch.stitchPlan(frames, { innerWidth: 1000, clientWidth: 1000 });
  assert.equal(plan.height, stitch.MAX_CANVAS_SIDE);
  assert.equal(plan.draws.length, 33);
  assert.equal(plan.draws.at(-1).sh, stitch.MAX_CANVAS_SIDE - 32000);
  assert.ok(plan.draws.every((draw) => draw.dy + draw.sh <= stitch.MAX_CANVAS_SIDE));
  assert.throws(() => stitch.stitchPlan([], { innerWidth: 1000 }), /No screenshots/);
});
