#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dieAs, ROOT, stripComments, walkFiles } from './lib/gate.mjs';

const die = dieAs('check-single-agent-loop');

// ISS-2027: a turn reaches a box as agent:start or agent:send, and only dispatchChatTurn builds either.
const OWNER = 'packages/core/src/agent-sessions/chat-turn.ts';
const ROOTS = ['packages/core/src'];
const SKIP_DIRS = ['node_modules', 'dist', 'coverage', '.turbo', 'drizzle'];
const FRAME = /\bevent\s*:\s*['"`]agent:(start|send)['"`]/g;

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

export function faultsIn(rel, source) {
  if (rel === OWNER) return [];
  const text = stripComments(source);
  return [...text.matchAll(FRAME)].map((hit) => ({
    rel,
    line: lineOf(text, hit.index),
    how: `emits the box frame agent:${hit[1]}`,
  }));
}

export function ownerFrames(source) {
  return new Set([...stripComments(source).matchAll(FRAME)].map((hit) => hit[1]));
}

const keep = (_path, name) => /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name);

function main() {
  if (process.argv[2] !== '--all')
    die('the only mode is --all — a staged subset reports clean on a tree that is not');
  if (!existsSync(join(ROOT, OWNER))) {
    die(`${OWNER} is not there, so nothing owns the turn loop and this rule cannot be checked`);
  }
  const frames = ownerFrames(readFileSync(join(ROOT, OWNER), 'utf8'));
  if (!frames.has('start') || !frames.has('send')) {
    die(
      `${OWNER} no longer emits both agent:start and agent:send, so the loop moved: update OWNER`,
    );
  }
  const files = ROOTS.flatMap((rel) => walkFiles(rel, { skipDirs: SKIP_DIRS, keep }));
  if (files.length === 0) die(`no source files found under ${ROOTS.join(', ')}`);
  const faults = files.flatMap((rel) => faultsIn(rel, readFileSync(join(ROOT, rel), 'utf8')));
  if (faults.length > 0) {
    console.error(
      `check-single-agent-loop: ${faults.length} box frame(s) emitted outside ${OWNER}:\n`,
    );
    for (const f of faults) console.error(`  ${f.rel}:${f.line} — ${f.how}`);
    console.error(
      '\nAn agent turn has one loop, `dispatchChatTurn`: a second emitter is a second loop (ISS-2027).\n' +
        'Hand the turn to `dispatchChatTurn` instead of building the frame.',
    );
    process.exit(1);
  }
  console.log(`single-agent-loop: ${files.length} file(s) scanned, one loop`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
