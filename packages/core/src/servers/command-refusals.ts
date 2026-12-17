// The refusals for a command in a state that does not take the act (BC-15).

import type { Refusal } from '../lib/refusal.js';

export function notWaitingRefusal(id: string, state: string): Refusal {
  return {
    code: 'SERVER_COMMAND_NOT_WAITING',
    path: '/command',
    detail: `command ${id} is ${state}, not waiting_approval, so it cannot be approved or rejected`,
  };
}

export function notReadyRefusal(id: string, state: string): Refusal {
  return {
    code: 'SERVER_COMMAND_NOT_READY',
    path: '/command',
    detail: `command ${id} is ${state}; only an approved command is claimed to run, once`,
  };
}

export function notRunningRefusal(id: string, state: string): Refusal {
  return {
    code: 'SERVER_COMMAND_NOT_RUNNING',
    path: '/command',
    detail: `command ${id} is ${state}; a result is reported once, for a command that was claimed`,
  };
}
