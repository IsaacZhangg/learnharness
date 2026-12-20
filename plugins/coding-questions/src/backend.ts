import type { PluginBackendContext } from "learnharness-plugin-api";
import { createApprovalStore, readApprovalInput } from "./approvals.ts";
import { definition, instructions, practiceInstructions, problemDefinition, readTests } from "./contract.ts";
import { runTests } from "./runner.ts";
import type { CodingTests } from "./test-result.ts";

export const NOT_APPROVED = "Tests were not run: the learner has not approved this test command.";

export function activate(ctx: PluginBackendContext): () => void {
  const approvals = createApprovalStore(ctx.dataDirectory);
  /** Nothing is spawned for a recipe the learner has not approved in the card. */
  const approvedTests = async (payload: unknown): Promise<CodingTests> => {
    const tests = readTests(payload);
    if (!(await approvals.isApproved(tests))) throw new Error(NOT_APPROVED);
    return tests;
  };
  const unregisterApprove = ctx.handle("approve-tests", async (input) => {
    await approvals.approve(readApprovalInput(input));
    return true;
  });
  const unregisterApproved = ctx.handle("tests-approved", (input) => approvals.isApproved(readApprovalInput(input)));
  const unregisterQuestion = ctx.registerQuestionType({
    ...definition,
    async gradeAnswer(context) {
      if (typeof context.answer !== "string") throw new Error("Coding answers must be strings.");
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.questionId,
        answer: context.answer,
        tests: await approvedTests(context.input.payload),
        signal: context.signal,
      });
    },
  });
  const unregisterProblem = ctx.registerProblemType({
    ...problemDefinition,
    async processSubmission(context) {
      if (typeof context.submission !== "string") throw new Error("Coding submissions must be strings.");
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.problemId,
        answer: context.submission,
        tests: await approvedTests(context.input.payload),
        signal: context.signal,
      });
    },
  });
  const unregisterPracticeInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions });
  const unregisterInstructions = ctx.registerInstructions({ agents: ["teacher"], text: instructions });
  return () => {
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
    unregisterApproved();
    unregisterApprove();
  };
}
