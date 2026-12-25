**Core's image runs on Node 24.** Its AsyncLocalStorage installs no promise hook, and the image build refuses a Node that tags every promise (`RUNTIME_PROMISE_HOOK`).
