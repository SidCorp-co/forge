**Idle clients no longer poll dev core to a standstill.** The infra agent waits longer while idle or when core answers slowly, and the web app reads less often, not at all on a hidden tab (ISS-2162).
