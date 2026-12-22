# The side already out

There is no version of either package on npm yet, so `scripts/check-contracts.mjs` compares
what is built now against the types written down here.

**These files are the `dist/*.d.ts` of `1e6e97a1c0c58d23a8b20f9c6eef1f3675b75c6d`**, which is `main` at the commit this folder
was first written from. They are not taken from a working tree: a base taken from the tree it
is compared against is a guard that compares the code with itself and never says a word.

When the first version is published, the script reads npm on its own and stops reading this
folder. Until then, a change that breaks the contract on purpose updates these files in the
same pull request as its entry in `UPGRADING.md`, and says here which commit they came from.
