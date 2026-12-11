# Definition of done

A change is done when every item below is true. It applies to every change, whoever or whatever wrote it. Review and merging of the pull request follow the pull request process and are not part of this list.

0. **Designed.** Features with significant architecture impact have a design plan, and the plan is reviewed.
1. **User interface designed.** Features with significant end user or visual impact have a UX/UI design, and the design is reviewed.
2. **Tested.** New behaviour and fixed bugs have automated tests at the level where they would break (unit, integration or e2e). Changes that cannot be meaningfully tested, such as pure styling, documentation or configuration, say in the pull request how they were checked by hand.
3. **CI is green.** `pnpm build`, `pnpm test`, `pnpm lint` and `pnpm prettier-check` pass.
4. **AI review done.** An AI code review has been run on the change and its findings handled.
5. **Findings recorded.** Bugs and security issues found along the way, by review or otherwise, are either fixed in the change or reported as issues. None are left only in a review comment or someone's head.
6. **Secure development guideline followed.** The change meets [SECURE_DEVELOPMENT.md](SECURE_DEVELOPMENT.md), and the pull request's security considerations section is filled in. Deviations are recorded as that guideline describes.
7. **Documentation updated.** User-facing changes are reflected in the docs, and a package's `ARCHITECTURE.md` is updated if its structure, dependencies or invariants changed.
8. **Migration provided.** A change to the project schema comes with a migration in `tools/migrations`.
