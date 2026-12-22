import { VERSION } from "@middag-io/framework";

/** The domain knows the framework, and nothing else. */
export function greeting(): string {
  return `MIDDAG Framework ${VERSION}`;
}
