/** Small question helpers for the guided setup. With --yes every default is taken. */
import { createInterface } from "node:readline/promises";

export class Prompter {
  private rl: ReturnType<typeof createInterface> | undefined;

  private readonly assumeDefaults: boolean;

  /**
   * False with --yes, or once the input has ended: then nothing that downloads, signs in or changes
   * other programs happens, whatever a question's default is.
   */
  get interactive(): boolean {
    return !this.assumeDefaults && !this.ended;
  }

  /** Set when the keyboard input ends (Ctrl-D, or piped input ran out): every question then takes its default. */
  private ended = false;

  constructor(assumeDefaults = false) {
    this.assumeDefaults = assumeDefaults;
    if (!assumeDefaults) this.open();
  }

  private open(): void {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.on("close", () => {
      if (this.rl === rl) {
        this.ended = true;
        this.rl = undefined;
      }
    });
    this.rl = rl;
  }

  /** One line of input; the empty string once the input has ended, so a question can't wait forever. */
  private async line(text: string): Promise<string> {
    const rl = this.rl;
    if (!rl || this.ended) return "";
    const closed = new Promise<string>((resolve) => rl.once("close", () => resolve("")));
    return (await Promise.race([rl.question(text), closed])).trim();
  }

  /**
   * Run a child process that reads the keyboard itself (a sign-in that asks for a link). Our own
   * reader is closed meanwhile, or both would read the same keystrokes and the child would see
   * stray or empty lines; it is opened again afterwards.
   */
  handOver<T>(work: () => T): T {
    const rl = this.rl;
    if (!rl) return work();
    this.rl = undefined;
    rl.close();
    try {
      return work();
    } finally {
      this.open();
    }
  }

  say(text = ""): void {
    process.stderr.write(`${text}\n`);
  }

  step(number: number, title: string): void {
    this.say(`\n== ${number}. ${title}`);
  }

  async ask(question: string, fallback = ""): Promise<string> {
    if (!this.rl) return fallback;
    const answer = await this.line(`${question}${fallback ? ` [${fallback}]` : ""}: `);
    return answer || fallback;
  }

  async yes(question: string, fallback: boolean): Promise<boolean> {
    if (!this.rl) return fallback;
    for (;;) {
      const answer = (await this.line(`${question} ${fallback ? "[Y/n]" : "[y/N]"}: `)).toLowerCase();
      if (!answer) return fallback;
      if (["y", "yes"].includes(answer)) return true;
      if (["n", "no"].includes(answer)) return false;
    }
  }

  async choose<T extends string>(question: string, options: Array<{ value: T; label: string }>, fallback: T): Promise<T> {
    if (!this.rl) return fallback;
    this.say(question);
    options.forEach((option, index) => this.say(`  ${index + 1}. ${option.label}${option.value === fallback ? " (default)" : ""}`));
    for (;;) {
      const answer = await this.line("Choose a number: ");
      if (!answer) return fallback;
      const picked = options[Number(answer) - 1];
      if (picked) return picked.value;
    }
  }

  async pause(message: string): Promise<void> {
    if (!this.rl) return;
    await this.line(`${message} Press Enter when ready. `);
  }

  close(): void {
    this.rl?.close();
  }
}
