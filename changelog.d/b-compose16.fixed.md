**Core's memory is capped in the dev compose file.** The old-space heap cap is 6144 MB with an 8 GB container limit, and both core services run under an init process that reaps orphaned git children.
