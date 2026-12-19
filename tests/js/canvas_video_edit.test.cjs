'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../../static/js/canvas-video-edit-node.js');

const samplePool = [
    { id: 'm1', url: '/assets/output/a.mp4', name: '镜头A.mp4', duration: 4.0, width: 1920, height: 1080, audio: true },
    { id: 'm2', url: '/assets/output/b.mp4', name: '镜头B.mp4', duration: 6.0, width: 1920, height: 1080, audio: false },
    { id: 'm3', url: '/assets/output/c.mp4', name: '镜头C.mp4', duration: 3.0, width: 1080, height: 1920, audio: true },
];

test('buildDefaultTimeline auto-tiles media pool in input order', () => {
    const clips = Core.buildDefaultTimeline(samplePool);
    assert.equal(clips.length, 3);
    assert.deepEqual(clips.map(c => c.sourceUrl), [
        '/assets/output/a.mp4',
        '/assets/output/b.mp4',
        '/assets/output/c.mp4',
    ]);
    const layout = Core.computeTimelineLayout(clips);
    assert.equal(layout.totalDuration, 13.0);
    assert.equal(layout.clips[0].startTime, 0);
    assert.equal(layout.clips[1].startTime, 4.0);
    assert.equal(layout.clips[2].startTime, 10.0);
});

test('findClipAtTime accounts for speed and trim points', () => {
    const clips = [
        Core.createClipFromMedia(samplePool[0], { inPoint: 1.0, outPoint: 3.0, speed: 2.0 }), // output 1.0s
        Core.createClipFromMedia(samplePool[1], { inPoint: 0.5, outPoint: 4.5, speed: 1.0 }), // output 4.0s
    ];
    const layout = Core.computeTimelineLayout(clips);
    assert.equal(layout.totalDuration, 5.0);

    const hit1 = Core.findClipAtTime(layout, 0.5);
    assert.equal(hit1.index, 0);
    assert.ok(Math.abs(hit1.sourceTime - 2.0) < 1e-6);

    const hit2 = Core.findClipAtTime(layout, 2.5);
    assert.equal(hit2.index, 1);
    assert.ok(Math.abs(hit2.sourceTime - 2.0) < 1e-6);
});

test('splitClipAtTime splits clip cleanly and rejects near-edge splits', () => {
    const clips = Core.buildDefaultTimeline(samplePool.slice(0, 2));
    assert.equal(Core.splitClipAtTime(clips, 0.02), null);

    const split = Core.splitClipAtTime(clips, 2.5);
    assert.ok(split);
    assert.equal(split.clips.length, 3);
    assert.equal(split.clips[0].inPoint, 0);
    assert.equal(split.clips[0].outPoint, 2.5);
    assert.equal(split.clips[1].inPoint, 2.5);
    assert.equal(split.clips[1].outPoint, 4.0);
    assert.equal(split.clips[2].sourceUrl, '/assets/output/b.mp4');
});

test('reorderClip, insertMediaAtIndex, deleteClipAtIndex, and trimClip work accurately', () => {
    let clips = Core.buildDefaultTimeline(samplePool);

    // Move clip 0 to after clip 1 (index 2)
    clips = Core.reorderClip(clips, 0, 2);
    assert.deepEqual(clips.map(c => c.name), ['镜头B.mp4', '镜头A.mp4', '镜头C.mp4']);

    // Insert media pool item at index 1
    const inserted = Core.insertMediaAtIndex(clips, samplePool[2], 1);
    clips = inserted.clips;
    assert.equal(clips.length, 4);
    assert.equal(clips[1].name, '镜头C.mp4');

    // Trim left & right
    clips = Core.trimClip(clips, 0, 'left', 1.25);
    clips = Core.trimClip(clips, 0, 'right', -0.75);
    assert.equal(clips[0].inPoint, 1.25);
    assert.equal(clips[0].outPoint, 5.25);

    // Delete clip at index 1
    clips = Core.deleteClipAtIndex(clips, 1);
    assert.equal(clips.length, 3);
    assert.deepEqual(clips.map(c => c.name), ['镜头B.mp4', '镜头A.mp4', '镜头C.mp4']);
});

test('hydrateClipsWithProbes updates untrimmed clips while preserving user trims', () => {
    const untrimmed = Core.createClipFromMedia({ url: '/a.mp4', name: 'a', duration: 5.0 });
    const trimmed = Core.createClipFromMedia({ url: '/a.mp4', name: 'a', duration: 5.0 }, { inPoint: 1.0, outPoint: 2.5 });
    const probes = new Map([['/a.mp4', { ok: true, duration: 8.2, width: 1280, height: 720, audio: true }]]);
    const hydrated = Core.hydrateClipsWithProbes([untrimmed, trimmed], probes);
    assert.equal(hydrated[0].sourceDuration, 8.2);
    assert.equal(hydrated[0].outPoint, 8.2);
    assert.equal(hydrated[1].sourceDuration, 8.2);
    assert.equal(hydrated[1].inPoint, 1.0);
    assert.equal(hydrated[1].outPoint, 2.5);
});
