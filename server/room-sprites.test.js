import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { roomSprite } from "./room-sprites.js";

test("room preview retains visible poses and fills an empty assigned walking frame", async () => {
  const sheet = createCanvas(1200, 400);
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "red";
  ctx.fillRect(100, 100, 200, 200);
  ctx.fillStyle = "blue";
  ctx.fillRect(500, 100, 200, 200);
  const image = await loadImage(await roomSprite(sheet.toBuffer("image/png"), {
    columns: 3, rows: 1, animations: { idle: [0], walking: [1, 2] },
  }));
  assert.equal(image.width, 504);
  const view = createCanvas(image.width, image.height).getContext("2d");
  view.drawImage(image, 0, 0);
  for (const x of [84, 252, 420]) assert.equal(view.getImageData(x, 84, 1, 1).data[3], 255);
  assert.equal(view.getImageData(1, 1, 1, 1).data[3], 0);
  assert.ok(view.getImageData(252, 84, 1, 1).data[2] > 220);
});
