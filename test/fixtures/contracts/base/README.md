# The side already out

There is no version of either package on npm yet, so `scripts/check-contracts.mjs` compares
what is built now against the types written down here.

**These files are the `dist/*.d.ts` of `775ff4d273638e5438fd83fd2814a30a069e1318`**, which is `main` at the commit this folder
was written from, and the surface the first release goes out with. They are not taken from a
working tree: a base taken from the tree it is compared against is a guard that compares the
code with itself and never says a word.

Both packages are here, and both are read on each side even when only one is being compared:
the adapter names the types of the framework, and a copy that cannot find the copy beside it
reads nothing while answering that nothing broke.

When the first version is published, the script reads npm on its own and stops reading this
folder. Until then, a change that breaks the contract on purpose updates these files in the
same pull request as its entry in `UPGRADING.md`, and says here which commit they came from.
