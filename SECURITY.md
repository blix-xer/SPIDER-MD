# Security Policy

## Supported versions

Security fixes are prioritized for the latest maintained version of SPIDER-MD. Older versions may not receive security updates.

## Reporting a vulnerability

Please use GitHub's **Report a vulnerability** option on the SPIDER-MD repository to send a private report when that feature is available.

Do not disclose vulnerabilities, access tokens, WhatsApp Session IDs, pairing codes, database credentials, or private user data in public issues, discussions, screenshots, or logs.

A useful report includes:
- A short description of the issue and its potential impact.
- The affected version, commit, hosting environment, and relevant component.
- Reproduction steps that do not expose real accounts, credentials, or private data.
- A suggested mitigation, if known.

Please allow the maintainer reasonable time to investigate and prepare a fix before public disclosure.

## If a secret is exposed

Immediately revoke or rotate the affected credential with its provider. Removing a secret from the latest commit is not sufficient because it may remain in Git history, forks, caches, or logs. Review affected deployments and sessions as well.
