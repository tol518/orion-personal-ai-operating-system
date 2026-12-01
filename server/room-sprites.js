import { createCanvas, loadImage } from "@napi-rs/canvas";

export async function roomSprite(file, { columns, rows, animations }) {
  const source = await loadImage(file);
  const scale = Math.min(1, 168 * columns / source.width, 252 * rows / source.height);
  const width = Math.max(1, Math.round(source.width * scale / columns));
  const height = Math.max(1, Math.round(source.height * scale / rows));
  const canvas = createCanvas(width * columns, height * rows);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  // Some uploaded sheets have an unused transparent cell assigned to a pose.
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const occupied = new Array(rows * columns).fill(false);
  for (let y = 0; y < canvas.height; y += 2) {
    for (let x = 0; x < canvas.width; x += 2) {
      if (pixels[(y * canvas.width + x) * 4 + 3] > 32)
        occupied[Math.floor(y / height) * columns + Math.floor(x / width)] = true;
    }
  }
  const fallback = occupied[animations.idle[0]] ? animations.idle[0] : occupied.indexOf(true);
  if (fallback < 0) throw new Error("No visible character in the sprite sheet");
  for (const frame of new Set(Object.values(animations).flat())) {
    if (!occupied[frame]) ctx.drawImage(canvas, fallback % columns * width, Math.floor(fallback / columns) * height,
      width, height, frame % columns * width, Math.floor(frame / columns) * height, width, height);
  }
  return canvas.encode("webp", 85);
}

export function registerRoomSprites(app, profiles, attachments) {
  const cache = new Map();
  app.get("/api/agents/:id/room-sprite/:version", async (req, res) => {
    const profile = profiles.get(req.params.id);
    if (!profile || profile.updatedAt !== req.params.version) return res.sendStatus(404);
    const key = JSON.stringify([profile.appearanceAttachmentId, profile.animationSpec]);
    let pending = cache.get(key);
    if (!pending) {
      const file = attachments.file(profile.appearanceAttachmentId);
      if (!file) return res.sendStatus(404);
      pending = roomSprite(file.path, profile.animationSpec);
      if (cache.size >= 32) cache.delete(cache.keys().next().value);
      cache.set(key, pending);
    }
    try {
      res.set("Cache-Control", "private, max-age=86400").type("image/webp").send(await pending);
    } catch {
      if (cache.get(key) === pending) cache.delete(key);
      res.sendStatus(422);
    }
  });
}
