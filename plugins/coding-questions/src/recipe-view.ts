import type { PluginFrontendContext } from "learnharness-plugin-api";
import { readTests } from "./contract.ts";
import { mountDisclosure } from "./disclosure.ts";
import { createCodeView } from "./editor.ts";
import type { CodingTests } from "./test-result.ts";

export type BackendCall = PluginFrontendContext["call"];

const SAFE_ARGUMENT = /^[\w@%+=:,./-]+$/u;
/** Unambiguous display only: JSON quoting marks every argument boundary. */
export function commandLine(tests: Pick<CodingTests, "program" | "args">): string {
  return [tests.program, ...tests.args].map(part => SAFE_ARGUMENT.test(part) ? part : JSON.stringify(part)).join(" ");
}

/** Highlighting only: python3 → python, node → JavaScript. Unknown programs stay plain text. */
function testLanguage(program: string): string {
  const base = program.trim().split(/[\\/]/u).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|com)$/u, "");
  const name = base.replace(/[\d.]+$/u, "");
  return name === "node" ? "javascript" : name;
}

/** The exact program, arguments and stdin test code, read-only. */
function renderRecipe(body: HTMLElement, tests: CodingTests, note: string | undefined): () => void {
  const document = body.ownerDocument;
  const command = document.createElement("pre");
  command.className = "lh-coding-recipe__command";
  command.textContent = commandLine(tests);
  body.append(command);
  const code = createCodeView(body, testLanguage(tests.program), tests.code, false, undefined, {
    label: "Test code (stdin)", ariaLabel: "Test code", className: "lh-coding-recipe__code",
  });
  if (note) {
    const text = document.createElement("p");
    text.className = "lh-coding-recipe__note";
    text.textContent = note;
    body.append(text);
  }
  return () => { code.dispose(); command.remove(); };
}

const RUN_NOTE = "Runs on your computer with your permissions when you submit.";

/** Saved transcripts keep the command that ran auditable, collapsed by default. */
export function mountRecordedRecipe(container: HTMLElement, payload: unknown, signal: AbortSignal): () => void {
  let tests: CodingTests;
  try { tests = readTests(payload); } catch { return () => {}; }
  return mountDisclosure(container, "test-command", "Test command", signal, body => renderRecipe(body, tests, undefined));
}

/**
 * The learner approves the exact test recipe before Submit is enabled. The
 * backend recomputes and enforces the approval; this panel only asks for it.
 * Every failure leaves the recipe unapproved.
 */
export function mountRecipeApproval(container: HTMLElement, props: {
  readonly payload: unknown;
  readonly call: BackendCall;
  readonly signal: AbortSignal;
  readonly onApproved: () => void;
}): { contains(node: Node | null): boolean; dispose(): void } {
  const document = container.ownerDocument;
  const root = document.createElement("div");
  root.className = "lh-coding-recipe";
  container.append(root);
  let disposed = false;
  let contentCleanup: (() => void) | undefined;
  const clear = () => {
    const cleanup = contentCleanup;
    contentCleanup = undefined;
    try { cleanup?.(); } finally { root.replaceChildren(); }
  };
  const message = (text: string, role?: "alert") => {
    const node = document.createElement("p");
    node.className = role ? "lh-coding-recipe__error" : "lh-coding-recipe__status";
    if (role) node.setAttribute("role", role);
    node.textContent = text;
    return node;
  };
  const failure = (error: unknown) => error instanceof Error && error.message ? error.message : String(error);

  let tests: CodingTests | undefined;
  try { tests = readTests(props.payload); }
  catch (error) { root.append(message(`This question's test command cannot run, so it cannot be submitted: ${failure(error)}`, "alert")); }

  const showApproved = () => {
    clear();
    const local = new AbortController();
    const disposeDisclosure = mountDisclosure(root, "test-command", "Test command approved", local.signal, body => renderRecipe(body, tests!, RUN_NOTE), "Hide test command");
    contentCleanup = () => { local.abort(); disposeDisclosure(); };
  };

  const showPending = (error?: string) => {
    clear();
    root.classList.add("lh-coding-recipe--pending");
    const title = document.createElement("div");
    title.className = "lh-coding-recipe__title";
    title.textContent = "Test command";
    root.append(title);
    const body = document.createElement("div");
    body.className = "lh-coding-recipe__body";
    root.append(body);
    const disposeRecipe = renderRecipe(body, tests!, RUN_NOTE);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lh-coding-recipe__approve";
    button.textContent = "Approve and enable Submit";
    const errorNode = message(error ?? "", "alert");
    if (!error) errorNode.hidden = true;
    root.append(button, errorNode);
    const approve = () => {
      if (disposed || button.disabled) return;
      button.disabled = true;
      errorNode.hidden = true;
      props.call<unknown>("approve-tests", { tests }).then(result => {
        if (disposed) return;
        if (result !== true) throw new Error("The test command was not approved.");
        root.classList.remove("lh-coding-recipe--pending");
        showApproved();
        props.onApproved();
      }).catch((reason: unknown) => {
        if (disposed) return;
        button.disabled = false;
        errorNode.textContent = `Could not approve the test command: ${failure(reason)}`;
        errorNode.hidden = false;
      });
    };
    button.addEventListener("click", approve);
    contentCleanup = () => { button.removeEventListener("click", approve); disposeRecipe(); };
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    try { clear(); } finally { root.remove(); }
  };

  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    if (tests) {
      root.append(message("Checking test command approval…"));
      props.call<unknown>("tests-approved", { tests }).then(approved => {
        if (disposed) return;
        if (approved === true) { showApproved(); props.onApproved(); }
        else showPending();
      }, (reason: unknown) => {
        if (!disposed) showPending(`Could not check the test command approval: ${failure(reason)}`);
      });
    }
  }
  return { contains: node => root.contains(node), dispose };
}
