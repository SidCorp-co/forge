**A master's owed read no longer hangs core.** It is bounded, stops when its caller drops, and a replayed room message keeps its own time and is not owed once the bot answered it (ISS-2207).
