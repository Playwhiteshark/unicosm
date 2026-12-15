/** Small question helpers for the guided setup. With --yes every default is taken. */
import { createInterface } from "node:readline/promises";

export class Prompter {
  private readonly rl;

  /** False with --yes: then nothing that downloads, signs in or changes other programs happens. */
  readonly interactive: boolean;

  constructor(assumeDefaults = false) {
    this.interactive = !assumeDefaults;
    this.rl = assumeDefaults ? undefined : createInterface({ input: process.stdin, output: process.stderr });
  }

  say(text = ""): void {
    process.stderr.write(`${text}\n`);
  }

  step(number: number, title: string): void {
    this.say(`\n== ${number}. ${title}`);
  }

  async ask(question: string, fallback = ""): Promise<string> {
    if (!this.rl) return fallback;
    const answer = (await this.rl.question(`${question}${fallback ? ` [${fallback}]` : ""}: `)).trim();
    return answer || fallback;
  }

  async yes(question: string, fallback: boolean): Promise<boolean> {
    if (!this.rl) return fallback;
    for (;;) {
      const answer = (await this.rl.question(`${question} ${fallback ? "[Y/n]" : "[y/N]"}: `)).trim().toLowerCase();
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
      const answer = (await this.rl.question("Choose a number: ")).trim();
      if (!answer) return fallback;
      const picked = options[Number(answer) - 1];
      if (picked) return picked.value;
    }
  }

  async pause(message: string): Promise<void> {
    if (!this.rl) return;
    await this.rl.question(`${message} Press Enter when ready. `);
  }

  close(): void {
    this.rl?.close();
  }
}
