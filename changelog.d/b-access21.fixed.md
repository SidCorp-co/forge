**A stored-where lookup over MCP names each secret.** Each hit's `ref` is `{ scheme, path }` and a project secret's name is its `scope/name`, so no entry reads `[Filtered]`.
**A JSON log line that only names a credential reads whole.** A server log read masks only the field that holds a value, nested ones included; a line that is not JSON is masked as before.
**A re-enabled connection reads its breaker closed.** Re-enabling a connection clears its breaker stamp, and so does the next successful deploy on one that still carries it.
**A k8s exec runs in the container it names.** On a pod with several containers, an exec that names none is refused, listing them, instead of running in the pod's default container.
