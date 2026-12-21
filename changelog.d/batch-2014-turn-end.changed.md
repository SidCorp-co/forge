**Turn-end recovery has its own module.** A retry or turn-end fix now opens `turn-end.ts` instead of `dispatch.ts`, which keeps handing turns on; behaviour is unchanged and the old exports are gone.
