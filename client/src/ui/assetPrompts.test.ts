import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { promptOf, PROMPT_KINDS } from './assetPrompts';

describe('the prompts', () => {
  it('are written out in docs/CUSTOM_ASSETS.md as the app copies them', () => {
    // (a checkout on Windows may have the document's lines end in CR LF: the prompts are the same text)
    const doc = readFileSync(new URL('../../../docs/CUSTOM_ASSETS.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    for (const kind of PROMPT_KINDS) for (const language of ['ko', 'en'] as const) expect(doc, `${kind} ${language}`).toContain(promptOf(kind, language));
  });
});
