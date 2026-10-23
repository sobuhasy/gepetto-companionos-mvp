\# Dependency Security Record — December 5, 2026



\## Validated dependency baseline



\- Electron: 42.11.18

\- Electron Builder: 26.18.0

\- cross-spawn: 7.1.2

\- tar: 7.5.24

\- Automated regression tests: 129 passed, 0 failed

\- Production-only npm audit: 0 reported vulnerabilities

\- Full npm audit: 12 findings — 11 moderate, 1 high, 0 critical



\## Completed remediation



Compatible dependency updates eliminated the reported critical cross-spawn vulnerability without requiring an Electron Builder downgrade.



\## Outstanding remediation



Investigate remaining tar, glob and minimatch advisories and their associated packaging dependencies.



Do not force dependency downgrades or incompatible transitive dependency overrides without validation.



\## Release restriction



Local source development may continue. External installer distribution remains blocked pending dependency remediation, packaged-runtime security review and installer smoke testing.



A passing production-only npm audit does not establish that the packaged Electron application is vulnerability-free.

