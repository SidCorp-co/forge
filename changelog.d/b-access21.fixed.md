**A stored-where lookup over MCP names each secret.** Each hit's `ref` is `{ scheme, path }` and a project secret's name is its `scope/name`, so no entry reads `[Filtered]`.
**A JSON log line that only names a credential reads whole.** A server log read masks only the field that holds a value, nested ones included; a line that is not JSON is masked as before.
