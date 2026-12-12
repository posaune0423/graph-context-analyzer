# Security policy

## Supported versions

Security fixes go to `main` and ship in the latest stable release when one is available. Older releases do not receive
backports.

## Report a vulnerability

Open the repository's
[private vulnerability reporting page](https://github.com/posaune0423/graph-context-analyzer/security/advisories/new)
and submit a private report. If the form is unavailable, use the contact channels on the
[maintainer's GitHub profile](https://github.com/posaune0423) to arrange a private report. Keep vulnerability details
out of public issues and comments.

Include the gta version, operating system, affected command, steps to reproduce with synthetic data, and expected
impact. Keep real transcripts, board exports, and screenshots of real data out of reports.

## Local board

`gta serve` listens only on the IPv4 loopback address `127.0.0.1`. The board displays local transcript content. Treat
exported boards as sensitive because they can contain that content.
