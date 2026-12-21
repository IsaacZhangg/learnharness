import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readTests, recipeHash } from "./contract.ts";
import type { CodingTests } from "./test-result.ts";

const FILE = "approved-tests.json";
const LIMIT = 2_000;
const HASH = /^[0-9a-f]{64}$/u;

/** Learner approvals of exact test recipes, keyed by a hash the backend computes
 * itself. Only the learner's own UI reaches the approve operation; the agent
 * can pose a recipe but never approve it. An unreadable record approves nothing. */
export function createApprovalStore(dataDirectory: string) {
  const file = path.join(dataDirectory, FILE);
  let approved: string[] | undefined;
  const load = (): string[] => {
    if (approved) return approved;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      approved = Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string" && HASH.test(value)) : [];
    } catch { approved = []; }
    return approved;
  };
  const save = (next: string[]) => {
    fs.mkdirSync(dataDirectory, { recursive: true });
    const temporary = path.join(dataDirectory, `.approved-tests-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(next) + "\n", { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    approved = next;
  };
  return {
    async isApproved(tests: CodingTests): Promise<boolean> {
      return load().includes(await recipeHash(tests));
    },
    async approve(tests: CodingTests): Promise<void> {
      const hash = await recipeHash(tests);
      const current = load();
      if (current.includes(hash)) return;
      save([...current, hash].slice(-LIMIT));
    },
  };
}

/** Bridge input is untrusted JSON: accept only `{ tests }` with a valid, permitted recipe. */
export function readApprovalInput(input: unknown): CodingTests {
  if (input === null || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 || !("tests" in input))
    throw new Error("Expected { tests }.");
  return readTests(input);
}
