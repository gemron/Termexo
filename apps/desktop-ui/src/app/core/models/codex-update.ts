import { stripTerminalControl } from './terminal-output';

export type CodexUpdatePhase = 'installing' | 'restarting' | 'failed';

// Match Codex's own messages. In particular, npm's EPERM cleanup warnings about
// the still-running codex.exe are not a failed install or evidence of success.
const START = /updatingcodexvia[\x60'"]?(?:(?:npmi(?:nstall)?-g|(?:pnpm|bun)(?:add|install)(?:-g|--global)?|yarnglobaladd)@openai\/codex(?:@latest)?|brewupgrade(?:--cask)?codex)[\x60'"]?(?:\.{3}|…)/i;
const SUCCESS = /updateransuccessfully!pleaserestartcodex\./i;
const FAILURE = /(?:updatefailed|failedtoupdatecodex|exitedwithstatus|npmerr!|npmerrorcode)/i;
const SHELL = /(?:^|\n)PS\s+[^\r\n>]{1,500}>\s*$/i;
const IDLE_TAIL_LIMIT = 192;
const INSTALLING_TAIL_LIMIT = 768;

/** ConPTY can paint the numbered choices without the spaces between words. */
export function isCodexUpdatePicker(frame: string): boolean {
  if (!/update/i.test(frame)) return false;
  const compact = frame.replace(/\s/g, '').toLowerCase();
  return compact.includes('1.updatenow') &&
    (compact.includes('@openai/codex') || (compact.includes('codex') && compact.includes('skip')));
}

/** One live launch. Keep split control sequences until the next read, never scan replayed history. */
export class CodexUpdateDetector {
  private tail = '';
  private installing = false;

  ingest(data: string): CodexUpdatePhase | undefined {
    // Skip the ANSI parser on the normal, very hot terminal output path.
    const raw = this.tail + data;
    if (!this.installing && !/updat|@openai\/codex/i.test(raw)) {
      this.tail = raw.slice(-IDLE_TAIL_LIMIT);
      return;
    }
    this.tail = raw.slice(-INSTALLING_TAIL_LIMIT);
    const plain = stripTerminalControl(raw, raw.length);
    const compact = plain.replace(/\s/g, '');
    const start = START.exec(compact);
    if (!this.installing && !start) return;
    const started = !this.installing;
    this.installing = true;
    const remaining = start ? compact.slice(start.index + start[0].length) : compact;
    const result = SUCCESS.test(remaining)
      ? 'restarting'
      : FAILURE.test(remaining) || SHELL.test(plain) ? 'failed' : undefined;
    if (result) {
      this.tail = '';
      this.installing = false;
      return result;
    }
    return started ? 'installing' : undefined;
  }
}
