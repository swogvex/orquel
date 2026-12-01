# Security policy

## Supported versions
| version | security fixes |
|---|---|
| latest stable | ✓ |
| latest beta | ✓ |
| older | upgrade first |

## Reporting a vulnerability
Please **do not open a public issue**. Use GitHub's *Report a vulnerability* (private advisory) on this
repository, or email **git.swogvex+security@gmail.com**. Include steps to reproduce, affected version and impact.

- We acknowledge within **3 working days** and give a first assessment within **10 working days**.
- We fix, release a signed update and publish an advisory, crediting you if you wish.
- Please give us reasonable time before disclosure (coordinated disclosure, default 90 days).

## Scope
In scope: the Orquel desktop app, its update channel, licence activation, and the website.
Out of scope: third-party AI providers' services, MCP servers you install, social engineering.

## How Orquel is built to be safe
Sandboxed renderer without Node · validated IPC · API keys in the OS credential store · one permission
manager for every agent · untrusted web content can't widen permissions · deletes to the recycle bin ·
signed updates · no telemetry · dependency audit and SBOM in CI. Details: *security* page of the website.
This policy supports our obligations under the EU Cyber Resilience Act (vulnerability handling and
security updates).
