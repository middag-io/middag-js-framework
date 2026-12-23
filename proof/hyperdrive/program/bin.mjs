#!/usr/bin/env node
/** The program itself. Everything it does is in `main.mjs`, where a test can call it. */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./main.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

process.exitCode = await main(
  process.argv.slice(2),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  },
  process.env,
  root,
);
