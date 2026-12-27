**A server rollback records the image it kept.** It fails by name when another image runs, and Kubernetes restores a tagged image by the digest its pods ran (ISS-2323).
