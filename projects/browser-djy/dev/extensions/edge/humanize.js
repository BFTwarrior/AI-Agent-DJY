const DEFAULTS = Object.freeze({ enabled: true, moveMinMs: 40, moveMaxMs: 180, clickHoldMs: 70, jitterPx: 1 });

function integer(value) {
  return Number.isInteger(value) ? value : Math.round(value);
}

function hashSeed(seed) {
  let hash = 2166136261;
  for (const character of String(seed)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function random(seed) {
  let value = hashSeed(seed);
  return () => {
    value = Math.imul(1664525, value) + 1013904223;
    return (value >>> 0) / 4294967296;
  };
}

export function normalizeHumanization(input = {}) {
  const options = { ...DEFAULTS, ...input };
  if (typeof options.enabled !== "boolean" ||
      !Number.isInteger(options.moveMinMs) || options.moveMinMs < 0 || options.moveMinMs > 2000 ||
      !Number.isInteger(options.moveMaxMs) || options.moveMaxMs < options.moveMinMs || options.moveMaxMs > 5000 ||
      !Number.isInteger(options.clickHoldMs) || options.clickHoldMs < 0 || options.clickHoldMs > 2000 ||
      !Number.isInteger(options.jitterPx) || options.jitterPx < 0 || options.jitterPx > 8) {
    throw new Error("invalid_humanization");
  }
  return options;
}

export function buildPointerPath(start, end, { seed = "djy", jitterPx = 1, steps } = {}) {
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  const count = steps ?? Math.min(24, Math.max(4, Math.ceil(distance / 18)));
  const nextRandom = random(seed);
  const path = [];
  for (let index = 0; index <= count; index += 1) {
    const progress = index / count;
    const eased = progress * progress * (3 - 2 * progress);
    const jitter = index === 0 || index === count ? 0 : (nextRandom() * 2 - 1) * jitterPx;
    path.push({
      x: integer(start.x + (end.x - start.x) * eased + jitter),
      y: integer(start.y + (end.y - start.y) * eased - jitter),
    });
  }
  return path;
}

export function movementDelay(pathLength, options) {
  const humanization = normalizeHumanization(options);
  if (!humanization.enabled || pathLength <= 1) return 0;
  const ratio = Math.min(1, Math.max(0, (pathLength - 4) / 20));
  return Math.round(humanization.moveMinMs + (humanization.moveMaxMs - humanization.moveMinMs) * ratio);
}

export function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
