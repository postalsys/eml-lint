# Security policy

## Supported versions

Fixes are released for the latest version only.

## Reporting a vulnerability

Please use [private vulnerability reporting](https://github.com/postalsys/eml-lint/security/advisories/new) and not a public issue.

The linter reads messages from strangers, so these are vulnerabilities:

- a message that makes the linter run code, read or write files, or connect to a server
- a message that makes it use far more time or memory than its size explains
- a message that controls the terminal through the output of the command line tool
- a message that runs code in the web page, or makes the page send anything anywhere
- a DKIM or ARC signature that is reported as valid but is not

A problem that is not reported, or a finding that is wrong, is an ordinary bug. Please open an issue for it, with the message if you can share it.
