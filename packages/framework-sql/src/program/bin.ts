#!/usr/bin/env node
/** The program itself. Everything it does is in `cli.ts`, where a test can call it. */
import { main } from "./cli.js";

process.exitCode = await main(
  process.argv.slice(2),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  },
  process.env,
);
