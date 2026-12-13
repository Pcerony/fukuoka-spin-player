const defaults = {threshold: 180, sustainMs: 250, cooldownMs: 1500};
const MAX_SAMPLE_GAP_MS = 150;

export function parseSpinOptions(params) {
  function read(key, fallback, allowZero = false) {
    const raw = params.get(key)?.trim();
    const value = Number(raw);
    return raw && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0)
      ? value : fallback;
  }
  return {
    threshold: read('spin', defaults.threshold),
    sustainMs: read('sustain', defaults.sustainMs),
    cooldownMs: read('cooldown', defaults.cooldownMs, true),
  };
}

export function rotationMagnitude(rate) {
  const axes = [rate?.alpha, rate?.beta, rate?.gamma].filter(Number.isFinite);
  return axes.length ? Math.hypot(...axes) : null;
}

export function makeSpinDetector({
  threshold = defaults.threshold,
  sustainMs = defaults.sustainMs,
  cooldownMs = defaults.cooldownMs,
  now = () => performance.now(),
} = {}) {
  const releaseThreshold = threshold * 0.6;
  let startedAt, lastSampleAt;
  let released = true;
  let cooldownUntil = -Infinity;

  return rate => {
    const magnitude = rotationMagnitude(rate);
    const time = now();
    if (time - lastSampleAt > MAX_SAMPLE_GAP_MS) startedAt = undefined;
    lastSampleAt = time;

    if (magnitude !== null && magnitude < releaseThreshold) released = true;
    if (magnitude === null || magnitude < threshold || !released || time < cooldownUntil) {
      startedAt = undefined;
      return false;
    }
    startedAt ??= time;
    if (time - startedAt < sustainMs) return false;

    startedAt = undefined;
    released = false;
    cooldownUntil = time + cooldownMs;
    return true;
  };
}

// Positive device Z rotation is counterclockwise; positive CSS rotation is clockwise.
export function makeCompensator() {
  let angle = 0, last, previous = 0;
  return (alpha, time) => {
    const dt = time - last;
    const rate = Number.isFinite(alpha) && Math.abs(alpha) > 0.6 ? alpha : 0;
    if (Number.isFinite(alpha) && dt > 0 && dt <= MAX_SAMPLE_GAP_MS) {
      angle += (previous + rate) * dt / 2000;
    }
    previous = rate;
    last = Number.isFinite(alpha) ? time : undefined;
    return angle;
  };
}

// Heading is relative to the initial pose, not magnetic north. Keep integrating
// rate samples so a delayed or frozen heading can hand off without a jump.
export function makeStabilizer() {
  const integrate = makeCompensator();
  let angle = 0, reference, heading, changed = -Infinity, gyro = 0;
  return {
    reset() {
      reference = heading = undefined;
      changed = -Infinity;
      integrate(null);
    },
    orient(alpha, now) {
      if (!Number.isFinite(alpha) || alpha === heading) return angle;
      reference ??= alpha - angle;
      heading = alpha;
      changed = now;
      const delta = alpha - reference - angle;
      angle += delta - 360 * Math.round(delta / 360);
      return angle;
    },
    motion(rate, now) {
      const {alpha, gamma} = rate ?? {};
      const axis = Math.abs(gamma ?? 0) > Math.abs(alpha ?? 0) ? gamma : alpha;
      const next = integrate(axis, now);
      if (now - changed > 90) angle += next - gyro;
      gyro = next;
      return angle;
    },
    source(now) { return now - changed <= 90 ? 'heading' : 'gyro'; },
  };
}
