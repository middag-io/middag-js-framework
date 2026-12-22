# The side already out

There is no version of either package on npm yet, so `scripts/check-contracts.mjs` compares
what is built now against the types written down here.

**These files are the `dist/*.d.ts` of `0e21adbe2f77678a34dc9018fc97687f4d3c2880`**, which is
`main` at the commit this folder was written from. They are not taken from a working tree: a
base taken from the tree it is compared against is a guard that compares the code with itself
and never says a word.

**This base is provisional.** The public surface is not settled: `report` is to be fixed
before `0.1.0`, which changes a public type, and a new error code may arrive with it. The
base is regenerated from `main` once that lands, in a pull request of its own, and only then
does it describe what was published. Until that day this folder says what the comparison
starts from, not what the release is.

When the first version is published, the script reads npm on its own and stops reading this
folder. Until then, a change that breaks the contract on purpose updates these files in the
same pull request as its entry in `UPGRADING.md`, and says here which commit they came from.
