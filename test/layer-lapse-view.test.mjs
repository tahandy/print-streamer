import assert from 'node:assert/strict';
import test from 'node:test';
import {maxTimerSeconds, readManifest, replayTimeline, replayTiming, selectReplayFrames} from '../src/layerLapse.mjs';

const origin = 'http://localhost:43198';

test('camera timing accepts independent whole seconds and safe defaults for older scenes', () => {
  assert.deepEqual(replayTiming({}), {liveSeconds: 60, replaySeconds: 5});
  assert.deepEqual(replayTiming({liveSeconds: 4.6, replaySeconds: 45}), {liveSeconds: 5, replaySeconds: 45});
  assert.deepEqual(replayTiming({liveSeconds: 0, replaySeconds: 1e15}), {liveSeconds: 1, replaySeconds: maxTimerSeconds});
  assert.deepEqual(replayTiming({liveSeconds: NaN, replaySeconds: Infinity}), {liveSeconds: 60, replaySeconds: 5});
});

function capture(id, kind = 'layer') {
  return {id, layer: kind === 'final' ? null : id, kind, url: `/api/layer-lapse/session/${id}.jpg`};
}

test('replay holds its end frames through both fades within the selected duration', () => {
  for (const duration of [1000, 5000, 32000]) {
    for (const count of [2, 20]) {
      const {fadeMs, fadeOutAtMs, frameEnds} = replayTimeline(duration, count);
      assert.equal(fadeMs, duration === 1000 ? 250 : 350);
      assert.equal(fadeOutAtMs, duration - fadeMs);
      assert.equal(frameEnds.length, count);
      assert.ok(frameEnds[0] > fadeMs);
      assert.ok(frameEnds.at(-2) < fadeOutAtMs);
      assert.ok(frameEnds.every((end, i) => !i || end > frameEnds[i-1]));
      assert.equal(frameEnds.at(-1), duration);
    }
  }
});

test('whole-print sampling preserves both ends, including a final frame with no layer', () => {
  const frames = Array.from({length: 150}, (_, i) => capture(i + 1));
  frames.push(capture(151, 'final'));
  const sampled = selectReplayFrames(frames, 'whole');
  assert.equal(sampled.length, 20);
  assert.equal(sampled[0], frames[0]);
  assert.equal(sampled.at(-1), frames.at(-1));
  const gaps = sampled.slice(1).map((frame, index) => frame.id - sampled[index].id);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1);
});

test('recent replays select consecutive captures and small sessions preserve every frame', () => {
  const frames = Array.from({length: 37}, (_, i) => capture(i + 1));
  assert.deepEqual(selectReplayFrames(frames, 'recent'), frames.slice(17));
  for (const span of ['recent', 'whole']) {
    assert.deepEqual(selectReplayFrames([], span), []);
    assert.deepEqual(selectReplayFrames(frames.slice(0, 2), span), frames.slice(0, 2));
    assert.deepEqual(selectReplayFrames(frames.slice(0, 20), span), frames.slice(0, 20));
  }
});

test('recent span represents the final layer once when selecting from a longer print', () => {
  const layers = Array.from({length: 26}, (_, i) => capture(i + 1));
  const final = {...capture(27, 'final'), layer: 26};
  const all = [...layers, final];
  const selected = selectReplayFrames(all, 'recent');
  assert.deepEqual(selected.map(frame => frame.layer), layers.slice(6).map(frame => frame.layer));
  assert.equal(selected.at(-1), final);
  assert.equal(all.length, 27);
  assert.deepEqual(selectReplayFrames([layers[25], final], 'recent'), [layers[25], final]);
});

test('manifest keeps ordered local captures and separately numbered final images', () => {
  const first = capture(1), second = capture(2), last = capture(3, 'final');
  const frames = [
    second, {...second, layer: 77}, {...capture(4), layer: null},
    {...capture(5), url: '//outside.example/5.jpg'}, {...capture(6), url: '//['}, last, first,
  ];
  assert.deepEqual(readManifest({sessionId:'fixture', state:'complete', frames}, origin).frames, [first, second, last]);
  assert.throws(() => readManifest(null, origin));
});
