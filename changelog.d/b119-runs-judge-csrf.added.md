A testing profile can declare its app's CSRF cookie and header (`csrf`); `forge-runner judge-login` then writes that header beside the session, so a protected write passes with no copying.
