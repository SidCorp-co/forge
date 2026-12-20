**A re-embed to a new model no longer takes the API down.** It runs as a resumable background job in the serving core, skips a row the model refuses by name on health, and needs no shared memory.
