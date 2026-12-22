# What is public, and what a change to it costs

## What is public

**What the `exports` of a package lists, and nothing else.** For `@middag-io/framework`
that is `@middag-io/framework` and `@middag-io/framework/testing`; for
`@middag-io/framework-hono`, `@middag-io/framework-hono`.

A file reached by a deep path, such as `@middag-io/framework/dist/log.js`, is not public,
even though `files` ships `dist` and `src`: those are there for a debugger and for a
source map, not for an import. A name that no entry of `exports` reaches may change or go
away in any release.

The two packages share one version. A release publishes both, at the same number, even
when only one of them changed.

## Until `1.0.0`

While the version starts with `0.`, **a break raises the MINOR**: `0.1.3` to `0.2.0`. The
notes of that release say what changed and what to write instead, one line for each break.
A release that only adds, or only fixes, raises the PATCH.

This is what `0.x` means in semantic versioning, and it is why `^0.1.0` does not take
`0.2.0`: a project that pins `^0.1.0` is not moved by a break.

## From `1.0.0`

**A break waits for a MAJOR.** Until then it lives behind a new name, and the old name
keeps working and says, in its own documentation, what replaces it.

## What counts as a break

- A name that `exports` reached and no longer does.
- A function that takes one more thing that it cannot do without.
- A type that accepts less than it did: a field that becomes required, a union that loses
  a value.
- A refusal where there was none: an input that used to be taken and now throws.
- An answer whose shape changed: a field of an envelope, the status of an error.

## What does not count

- **A new value in a list that may grow.** `ErrorKind`, `Outcome`, the change of an
  `Effect` and `Origin` may gain a value in a MINOR. A `switch` over one of them needs a
  default case, and the documentation of each says so.
- A new optional field of an object that is given to us.
- A new name, a new entry of `exports`, a new optional argument.
- Anything of `src/` that `exports` does not reach, and anything this document does not
  call public.
- The text of a `message`. A `code` is stable and may be read by a script; a `message` is
  for a person and may be rewritten.

## How a break is announced

In the notes of the release, written by release-please from the commits. A commit that
breaks something carries `!` after its type, or a `BREAKING CHANGE:` paragraph, and that
is what puts it at the top of the notes.
