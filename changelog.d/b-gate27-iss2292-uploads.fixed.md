**The upload migration misses no write made while it copies.** It re-reads until nothing is new, and a `--check-retirement` dry run keeps old storage while any attachment is unreadable.
