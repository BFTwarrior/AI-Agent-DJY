// Render a copy. Never change the live pointer or the next capture's default.
export async function snapshot(pointer, hidePointer, paint, capture) {
  const original = { ...pointer };
  const visible = original.visible !== false && hidePointer !== true;
  try {
    const cursor = await paint({ ...original, visible });
    if (cursor?.shape) Object.assign(original, cursor);
    const image = await capture();
    return { pointer: original, pointerInImage: visible && original.shape !== "none", image };
  } finally {
    if (hidePointer === true) await paint(original);
  }
}
