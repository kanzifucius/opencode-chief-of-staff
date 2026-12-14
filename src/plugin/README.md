# Server runtime ownership

Each `setup` creates one service object. Its callbacks retain the configuration,
startup diagnostics and session maps for that instance's lifetime. Home routing
queues pending jobs; the prompt hook binds them to child sessions. Each instance
caches jobs locally and can recover a binding from the shared home store (run
record first, then the legacy task snapshot). Narration, continuation counts and
live model observations are local and disappear on restart. The required-tool
warning set in `tools.ts` is module-wide to suppress duplicate diagnostics.

`index.ts` awaits commands before agent updates, then permission guards before
tools. Both instances need direct tools and execution guards. Only home installs
the prompt hook and supplies a router to the execution hook. Idle, context and
optional model capture follow on instances with a store.
