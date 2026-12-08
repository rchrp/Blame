# Invocation-bound validation observations

Light separates process termination, reported test cases, admitted source verification and user acceptance. A successful shell exit does not establish that its subprocess tests passed.

For a catalogued Node/Vitest test task without another managed reporter, Light adds an invocation-local Node preload through the child environment. It observes the actual Vitest CLI, including a Node wrapper or the npm `vitest` executable symlink. Only the installed Vitest 3.2.4 CLI in explicit `run` mode is supported. The hook adds default and JSON reporters without changing file selection or editing the wrapper. Existing custom reporter/output options and explicit watch/browser/typecheck modes execute unchanged and remain outside this adapter.

Each invocation gets a fresh ignored `.blame/harness/test-results` directory. A complete start/end pair, runner identity, original argv hash, cwd, child exit, report hash and reporter-hook hash bind the report to that execution. Reported test files carry source hashes before and after the command. The parent command, source revisions and manifest/lock identities remain recorded. Reports, processes and returned file lists have explicit bounds; partial, absent, malformed or unsupported observations remain unknown. Installed dependencies and the complete environment are not attested by manifest hashes.

An actual failed case remains failed even when the wrapper exits zero. Collection/setup failure in a reported file also remains failed. Zero selected files remains unknown, with zero reported cases; it is neither a passed check nor an inferred code defect. Source mutation marks the invocation stale, and the file hashes expose that mismatch.

Counts follow the runner and may include repeated subprocess invocations. Vitest JSON can include configured typecheck cases: the adapter does not establish runtime-versus-typecheck mode from JSON, delivered-file typecheck membership, dependency coverage or full-project acceptance. Source verification stays unadmitted. The journal view `read_code @checks` exposes current-source observations; it launches no commands. A TypeScript compiler check of delivered tests is still separate.

Reproduction controls and adverse prototype findings are in `docs/experiments/light-harness-followup-f51-2026-10-18`. Configure `BLAME_TEST_VITEST_DEPENDENCIES` to an isolated dependency directory with Vitest 3.2.4 to run the optional real-runner integration tests. Ordinary unit controls need no Vitest installation.
# Repair order and final-source obligations

Failed project checks may include `validationRepair` advice in command/edit receipts and `read_code @checks`. Invocations are identified by working directory, catalog task and literal arguments. A passing filter of the same task does not clear a different failing filter. Earlier-source failures are explicitly repair leads, never current-source validation. Advice runs no commands and preserves environment/test-expectation distinctions.

Repair the failing selection first, then execute every required invocation after the final source/test edit. Automatic finish refreshes known failures first and stops on a refreshed code failure. It does not waive remaining requirements, delivered-test compilation, source-scope admission or user acceptance. Raw commands are not automatically proposed for replay. Missing/malformed catalog data may suppress advice; it cannot invalidate an already applied edit receipt.

# What verifies a change

A finish is verified when checks that passed on the final source cover every changed file:

- a build or a lint that passed;
- the project's whole test suite: no extra arguments, no filter, and either passing cases reported by the runner or the ecosystem's own tool run directly (`cargo test`, `go test ./...`). A package, composer or Makefile script that reports no case does not count, since it can hide a failure or run nothing.

A typecheck still covers its own invocation only.

Checks come from package scripts and from each ecosystem's manifests (`crates/blame-harness/src/run/native.rs`): Cargo, Go, pytest, Ruff, Django, Maven, Gradle, .NET, Swift, Mix, Ruby, Composer, Deno, Zig and Makefile targets. A literal command counts when it runs the whole check; flags that narrow nothing, reporting variables, `2>&1` and `| tail` are allowed. A workspace check (Cargo workspace, Maven modules, Gradle build, .NET solution, a root script that runs every package) covers the member packages it declares, and no other directory that has a manifest of its own. A build that leaves test files uncompiled is not catalogued. A native test suite that ran and failed keeps the work unverified, even if a build passes.

Commands also find the toolchains installed for the user (`~/.cargo/bin`, `~/go/bin`, `~/.local/bin` and others), after everything already on PATH.

