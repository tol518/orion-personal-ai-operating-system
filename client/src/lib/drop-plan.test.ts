import { describe, expect, it } from "vitest";
import { pickedPlan, settingsFile } from "./drop-plan";

const picked = (path: string) =>
  ({ name: path.split("/").at(-1), webkitRelativePath: path.includes("/") ? path : "" }) as unknown as File;

describe("drop plans", () => {
  it("send a folder's .env files and keep other hidden files on this computer", () => {
    const plan = pickedPlan(
      ["app/.env", "app/.env.local", "app/src/index.ts", "app/.git/config", "app/.envrc", "app/.env/pyvenv.cfg"].map(picked),
    );
    expect(plan.files.map((entry) => entry.path)).toEqual(["app/.env", "app/.env.local", "app/src/index.ts"]);
    expect(plan.folders).toEqual(["app", "app/src"]);
    expect(plan.skipped).toBe(3);
  });

  it("send a chosen .env file and keep two with one name apart", () => {
    const plan = pickedPlan([".env", ".env", ".DS_Store"].map(picked));
    expect(plan.files.map((entry) => entry.path)).toEqual([".env", ".env (2)"]);
    expect(plan.skipped).toBe(1);
  });

  it("recognise settings file names only", () => {
    for (const name of [".env", ".env.local", ".env.production", ".env (2)"]) expect(settingsFile(name)).toBe(true);
    for (const name of [".envrc", ".environment", "env", ".git"]) expect(settingsFile(name)).toBe(false);
  });
});
