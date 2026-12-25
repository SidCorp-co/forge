**The GitHub compare cache no longer holds file patches.** It keeps only the fields its readers use and is capped at 8 MB by size, so compare answers stop piling up in core's heap.
