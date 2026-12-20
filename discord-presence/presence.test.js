'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePresence, buildActivity, activitySignature } = require('./presence');

const NOW = 1_700_000_000_000;

test('canonical backend shape → Listening activity with timestamps + art', () => {
  const presence = normalizePresence({
    enabled: true,
    linked: true,
    playing: true,
    track: {
      title: 'Kesariya',
      artist: 'Pritam, Arijit Singh',
      album: 'Brahmastra',
      thumbnailUrl: 'https://lh3.googleusercontent.com/art=w544',
      durationSeconds: 268,
      positionSeconds: 30,
      videoId: 'BddP6PYo2gs',
    },
  }, NOW);

  assert.equal(presence.active, true);
  assert.equal(presence.startTimestamp, NOW - 30_000);
  assert.equal(presence.endTimestamp, NOW - 30_000 + 268_000);

  const activity = buildActivity(presence);
  assert.equal(activity.type, 2); // Listening
  assert.equal(activity.details, 'Kesariya');
  assert.equal(activity.state, 'by Pritam, Arijit Singh • Brahmastra');
  assert.equal(activity.largeImageKey, 'https://lh3.googleusercontent.com/art=w544');
  assert.equal(activity.largeImageText, 'Brahmastra');
  assert.deepEqual(activity.buttons, [{
    label: 'Listen on YouTube Music',
    url: 'https://music.youtube.com/watch?v=BddP6PYo2gs',
  }]);
});

test('flat / alternate shapes are accepted', () => {
  const presence = normalizePresence({
    isPlaying: true,
    nowPlaying: {
      name: 'Song',
      artists: [{ name: 'A' }, { name: 'B' }],
      album: { title: 'Album' },
      thumbnails: [{ url: 'https://x/small.jpg' }, { url: 'https://x/big.jpg' }],
      duration: '3:30',
      progressMs: 10_000,
    },
  }, NOW);
  assert.equal(presence.active, true);
  assert.equal(presence.artist, 'A, B');
  assert.equal(presence.album, 'Album');
  assert.equal(presence.artworkUrl, 'https://x/big.jpg');
  assert.equal(presence.endTimestamp - presence.startTimestamp, 210_000);
});

test('paused / disabled / unlinked / empty all clear the presence', () => {
  for (const payload of [
    { playing: false, track: { title: 'Song' } },
    { enabled: false, playing: true, track: { title: 'Song' } },
    { linked: false, playing: true, track: { title: 'Song' } },
    { playing: true, track: null },
    {},
    null,
  ]) {
    assert.equal(normalizePresence(payload, NOW).active, false);
    assert.equal(buildActivity(normalizePresence(payload, NOW)), null);
  }
});

test('a long-finished track is treated as stale and cleared', () => {
  const presence = normalizePresence({
    playing: true,
    track: { title: 'Old Song', durationSeconds: 180, positionSeconds: 600 },
  }, NOW);
  assert.equal(presence.active, false);
  assert.equal(presence.stale, true);
});

test('no artwork URL → configured asset key; startedAt is honoured', () => {
  const presence = normalizePresence({
    playing: true,
    track: {
      title: 'Song',
      artist: 'Artist',
      durationSeconds: 200,
      startedAt: new Date(NOW - 50_000).toISOString(),
    },
  }, NOW);
  assert.equal(presence.startTimestamp, NOW - 50_000);
  const activity = buildActivity(presence, { largeImageKey: 'tunely-logo' });
  assert.equal(activity.largeImageKey, 'tunely-logo');
  assert.equal(activity.buttons, undefined);
});

test('signature is stable during playback but changes on seek/track change', () => {
  // Fixed wall clock (30s into the track): position 30 = normal playback,
  // position 5 at the same instant = the user seeked backwards.
  const make = (positionSeconds, title = 'Song', atMs = NOW + 30_000) =>
    buildActivity(normalizePresence({
      playing: true,
      track: { title, artist: 'Artist', durationSeconds: 200, positionSeconds },
    }, atMs));

  // Same track, 5s later: start = now − position is unchanged.
  assert.equal(
    activitySignature(make(30)),
    activitySignature(make(35, 'Song', NOW + 35_000)),
  );
  // Seek backwards / new track: different signature.
  assert.notEqual(activitySignature(make(30)), activitySignature(make(5)));
  assert.notEqual(activitySignature(make(30)), activitySignature(make(30, 'Other')));
  assert.equal(activitySignature(null), 'cleared');
});

test('long text is truncated to Discord limits', () => {
  const activity = buildActivity(normalizePresence({
    playing: true,
    track: { title: 'x'.repeat(300), artist: 'y'.repeat(300) },
  }, NOW));
  assert.ok(activity.details.length <= 128);
  assert.ok(activity.state.length <= 128);
});

test('Tunely backend GET /api/discord/presence shape (activity + nowPlaying)', () => {
  const activity = {
    name: 'Tunely', type: 2, details: 'Kesariya', state: 'Pritam',
    timestamps: { start: NOW - 30_000, end: NOW + 238_000 },
    assets: { large_image: 'https://x/art.jpg', large_text: 'Brahmastra' },
  };
  // nowPlaying present: preferred, full metadata.
  let presence = normalizePresence({
    presence: activity,
    nowPlaying: {
      trackId: 'BddP6PYo2gs', title: 'Kesariya', artist: 'Pritam',
      album: 'Brahmastra', thumbnailUrl: 'https://x/art.jpg',
      isPlaying: true, positionMs: 30_000, durationMs: 268_000,
    },
  }, NOW);
  assert.equal(presence.active, true);
  assert.equal(presence.title, 'Kesariya');
  assert.equal(presence.startTimestamp, NOW - 30_000);

  // Activity payload only.
  presence = normalizePresence({ presence: activity, nowPlaying: null }, NOW);
  assert.equal(presence.active, true);
  assert.equal(presence.title, 'Kesariya');
  assert.equal(presence.artist, 'Pritam');
  assert.equal(presence.album, 'Brahmastra');
  assert.equal(presence.artworkUrl, 'https://x/art.jpg');
  assert.equal(presence.endTimestamp, NOW + 238_000);

  // Cleared on the backend.
  assert.equal(
    normalizePresence({ presence: null, nowPlaying: null }, NOW).active, false,
  );
});
