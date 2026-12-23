import type { Clock } from "../clock.ts";
import type { CallParty } from "./calls.ts";
import type { CompletionItem } from "./commands.ts";

/** Someone is typing, so what comes later is of no use. */
export const completionMilliseconds = 300;

export interface CompletionRequest {
  readonly caller: CallParty;
  readonly provider: CallParty;
  readonly command: string;
  readonly parameter: string;
  readonly text: string;
  /** Called once, with nothing if there is no answer in time. */
  readonly answer: (items: readonly CompletionItem[]) => void;
}

/**
 * Questions about how an argument could go on. They are not recorded, and each
 * client has only its latest one open.
 */
export class Completions {
  readonly #open = new Map<
    number,
    CompletionRequest & { readonly stopTimer: () => void }
  >();
  readonly #clock: Clock;
  #last = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  ask(request: CompletionRequest): void {
    for (const [number, { caller }] of [...this.#open])
      if (caller === request.caller) this.#end(number);
    const completion = ++this.#last;
    const stopTimer = this.#clock.schedule(completionMilliseconds, () => {
      this.#end(completion);
    });
    this.#open.set(completion, { ...request, stopTimer });
    const { provider, command, parameter, text } = request;
    provider.notify({ type: "complete", completion, command, parameter, text });
  }

  /** Returns false if the provider has no such question open. */
  answer(
    provider: CallParty,
    completion: number,
    items: readonly CompletionItem[],
  ): boolean {
    if (this.#open.get(completion)?.provider !== provider) return false;
    this.#end(completion, items);
    return true;
  }

  leave(party: CallParty): void {
    for (const [number, { caller, provider }] of [...this.#open])
      if (caller === party || provider === party) this.#end(number);
  }

  #end(completion: number, items: readonly CompletionItem[] = []): void {
    const open = this.#open.get(completion);
    if (open === undefined) return;
    this.#open.delete(completion);
    open.stopTimer();
    open.answer(items);
  }
}
