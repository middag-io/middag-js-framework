# Upgrading

Every break of the public contract has an entry here, and no break lands without one. The
job `contracts` of the CI refuses a pull request that breaks a type unless it carries the
label `breaking` **and** adds an entry below.

An entry says what broke, why it had to, and what to write instead. The code before and the
code after are both there, so that the change can be made by reading and not by guessing.

The shape of an entry:

- a heading, `## <version> — what the break was, in one line`;
- **What broke.** The name, and what a caller or an adapter sees;
- **Why.** What it buys, and why it could not be had without the break;
- **Before**, a block of the code as it was written;
- **After**, a block of the code that replaces it.

A change that only adds is not a break and has no entry: an optional member, a new value in
one of the lists that `contracts/values.json` marks as able to grow, a new export. Taking a
value out of one of those lists is a break like any other.

---

<!-- Nothing has broken yet. The first entry goes above this line, newest first. -->
