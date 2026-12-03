# Security policy

## Reporting a vulnerability

Use the private GitHub Security Advisory form at [Report a vulnerability](https://github.com/draarivpatel-ui/relayroom/security/advisories/new). Do not open a public issue, pull request or discussion with exploit details.

Use synthetic room codes, device names and message contents in reports. Do not include personal contact details, real chat logs or private network information.

## Supported versions

| Version | Status |
| --- | --- |
| Latest `main` | Supported |
| Older snapshots | Unsupported |

RelayRoom is a local browser simulation. Security fixes are applied to the latest public source snapshot.

## Scope

In scope:

- DOM cross-site scripting through room names, device labels, message text, exports or bookmark fragments.
- Formula injection or delimiter confusion in JSON, CSV or Markdown exports.
- Replay, sequence, checksum or eviction logic that accepts spoofed messages outside the documented simulation rules.
- Service-worker or browser-storage behavior that causes data to leave the local tab or cross an origin boundary.
- Prototype pollution, object-key injection or unbounded input handling in the relay engine or protocol labs.

Out of scope:

- The documented absence of a live backend or real multi-device transport.
- Browser vulnerabilities outside this repository.
- Denial of service caused only by a user choosing impractically large local test parameters.
- Content intentionally typed into the local simulation by the user.

## Coordinated disclosure

- Acknowledgment target: within 3 business days.
- Initial triage target: within 14 calendar days.
- Fix or mitigation target: within 90 calendar days for confirmed reports, adjusted by mutual agreement when exploitation or user risk requires a different date.

Please allow coordinated disclosure before publishing exploit details. Fixed versions will be listed here with their advisory links.
