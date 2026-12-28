# Application TypeScript static quality gate (T5B)

## Command

```bash
npm run typecheck
```

Runs `tsc -p tsconfig.app.json --noEmit`.

## Required result

- Exit code `0`
- Zero TypeScript errors in the existing application typechecking scope

## Policy

Cursor rule: `.cursor/rules/convolve-typescript-quality.mdc`.

Subsequent TypeScript phases must preserve a clean typecheck. Newly introduced errors must be resolved before a phase is implementation-complete. Diagnostics must not be hidden through unjustified assertions or compiler configuration changes.

A clean typecheck does not replace runtime or browser verification, and does not establish scientific correctness.

## Release procedures (T5 / T9)

Before release readiness for frontend TypeScript changes, run `npm run typecheck` and require exit code `0`. Integrate this check into the T5/T9 release checklist. CI or production pipeline changes for this gate belong to those later phases when infrastructure work is in scope; T5B only establishes the local baseline and project policy.
