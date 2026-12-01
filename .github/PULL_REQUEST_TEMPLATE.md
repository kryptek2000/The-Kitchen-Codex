# Pull Request

## Objective and scope

What does this change accomplish, and what is intentionally out of scope?

## Changed functionality

Describe the behavior added, changed or removed.

## Behavior preservation

What existing behavior, data, security boundaries or public contracts does this
change need to preserve? How was that verified?

## Verification performed

List the exact commands, suites and manual checks run.

- [ ] TypeScript (`bun run lint`)
- [ ] Focused tests for the affected area
- [ ] Relevant regression group
- [ ] Production build
- [ ] `git diff --check`
- [ ] Documentation links/paths verified (docs-only changes)
- [ ] Runtime checks marked not applicable for documentation-only changes
- [ ] Independent audit evidence attached or linked, where required

Documentation-only changes may mark runtime verification as not applicable; they
should still validate links, commands, metadata and factual claims.

## Security and data-integrity impact

Describe any effect on authentication, authorization, credentials, SSRF,
content security, Vault writes, nutrition provenance, paid operations or user
data. Write “none” only after checking.

Do not report security vulnerabilities in this pull request or any public issue.
Use the private repository advisory process in [SECURITY.md](../SECURITY.md).

## Screenshots

Add current screenshots or recordings for UI changes. Do not include personal
Vault data, conversations, credentials or account information.

## Remaining limitations

List known limitations, follow-up work or unverified environments. Do not
describe an unverified behavior as shipped.

## Related issue

Closes #
