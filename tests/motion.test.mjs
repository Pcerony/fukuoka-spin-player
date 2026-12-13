import assert from 'node:assert/strict';
import test from 'node:test';
import {makeStabilizer, makeCompensator, makeSpinDetector, parseSpinOptions, rotationMagnitude} from '../dist/motion.mjs';

function detector(options = {}) {
  let time = 0;
  const sample = makeSpinDetector({...options, now: () => time});
  return (at, alpha, beta = 0, gamma = 0) => {
    time = at;
    return sample(alpha === null ? null : {alpha, beta, gamma});
  };
}

test('one sustained spin fires once even when it outlasts cooldown', () => {
  const sample = detector();
  for (let t = 0; t <= 2400; t += 50) {
    assert.equal(sample(t, -200), t === 250);
  }
});

test('a short spike and an isolated sample after a gap do not fire', () => {
  const sample = detector();
  assert.equal(sample(0, 900), false);
  assert.equal(sample(50, 0), false);
  assert.equal(sample(100, 900), false);
  assert.equal(sample(450, 900), false);
  assert.equal(sample(500, null), false);
  assert.equal(sample(550, 900), false);
});

test('releasing early does not bypass cooldown or start its sustain timer', () => {
  const sample = detector({threshold: 100, sustainMs: 100, cooldownMs: 300});
  assert.equal(sample(0, 101), false);
  assert.equal(sample(100, 101), true);
  assert.equal(sample(150, 0), false);
  for (let t = 200; t <= 500; t += 50) {
    assert.equal(sample(t, 101), t === 500);
  }
});

test('cooldown alone does not re-arm; a real release allows a new twist', () => {
  const sample = detector({threshold: 100, sustainMs: 100, cooldownMs: 200});
  assert.equal(sample(0, 101), false);
  assert.equal(sample(100, 101), true);
  assert.equal(sample(300, 80), false);
  assert.equal(sample(350, null), false);
  assert.equal(sample(400, 101), false);
  assert.equal(sample(500, 101), false);
  assert.equal(sample(550, 40), false);
  assert.equal(sample(600, 0, -80, 80), false);
  assert.equal(sample(700, 0, -80, 80), true);
});

test('rotation magnitude accepts partial readings but not missing readings', () => {
  assert.equal(rotationMagnitude({alpha: -120, beta: null, gamma: 50}), 130);
  assert.equal(rotationMagnitude({alpha: null, beta: NaN, gamma: Infinity}), null);
  assert.equal(rotationMagnitude(null), null);
});

test('spin tuning accepts finite positive values and zero cooldown', () => {
  assert.deepEqual(parseSpinOptions(new URLSearchParams('spin=198.5&sustain=300&cooldown=0')), {
    threshold: 198.5, sustainMs: 300, cooldownMs: 0,
  });
});

test('missing or invalid overrides leave the defaults intact', () => {
  const defaults = {threshold: 180, sustainMs: 250, cooldownMs: 1500};
  assert.deepEqual(parseSpinOptions(new URLSearchParams()), defaults);
  assert.deepEqual(parseSpinOptions(new URLSearchParams('spin=-5&sustain=0&cooldown=')), defaults);
  assert.deepEqual(parseSpinOptions(new URLSearchParams('spin=Infinity&sustain=NaN&cooldown=-1')), defaults);
});

test('signed compensation follows slow and reverse rotation without bridging gaps', () => {
  const angle = makeCompensator();
  assert.equal(angle(90, 0), 0);
  assert.equal(angle(90, 100), 9);
  assert.equal(angle(-90, 200), 9);
  assert.equal(angle(-90, 300), 0);
  assert.equal(angle(200, 900), 0);
  angle(null);
  assert.equal(angle(200, 950), 0);
});

test('heading follows repeated turns, reverse crossings and foreground rebase', () => {
  const s = makeStabilizer();
  for (let i = 0; i <= 1800; i++) {
    assert.equal(s.orient((350 + i * 3) % 360, i * 16), i * 3);
    assert.equal(s.motion({gamma: -200}, i * 16), i * 3);
  }
  assert.equal(s.orient(340, 29000), 5390);
  s.reset();
  assert.equal(s.orient(120, 30000), 5390);
});

test('frozen orientation falls back to dominant rate and resyncs without double rotation', () => {
  const s = makeStabilizer();
  s.orient(10, 0);
  s.motion({alpha: 0, gamma: 200}, 0);
  s.orient(10, 100);
  assert.equal(s.motion({alpha: 0, gamma: 200}, 100), 20);
  assert.equal(s.orient(32, 110), 22);
});
