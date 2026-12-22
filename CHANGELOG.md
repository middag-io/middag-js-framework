# Changelog

## 0.1.0 (2026-12-22)


### Features

* **contracts:** a break of the public types does not pass unnoticed ([34cf1c6](https://github.com/middag-io/middag-js-framework/commit/34cf1c69970f7c2e09aa1a96fbe08f1b0181eacb))
* **contracts:** a break of the public types does not pass unnoticed ([6b65adf](https://github.com/middag-io/middag-js-framework/commit/6b65adfb569b2de4e443fd74d803d83fcdbd3fea))
* **contracts:** reach the types the comparison was only naming ([f9a1a90](https://github.com/middag-io/middag-js-framework/commit/f9a1a90d746f8976541cf158ea99813e7f36f979))
* **example:** a service of notes that answers the same in Workers and in Node.js ([701dadd](https://github.com/middag-io/middag-js-framework/commit/701dadd3dc8937b819840e7e5757c3cfbf9f8fb8))
* **example:** a service of notes that answers the same in Workers and in Node.js ([a069ee7](https://github.com/middag-io/middag-js-framework/commit/a069ee7933bc5ef070f5a1b8bbeaf54329a2d5b4))
* **framework-hono:** the HTTP adapter, with closed routes, one envelope and a request id ([29f65fa](https://github.com/middag-io/middag-js-framework/commit/29f65fa07d3e49cf70a3019a81353b95754e1479))
* **framework-hono:** the HTTP adapter, with closed routes, one envelope and a request id ([430ac60](https://github.com/middag-io/middag-js-framework/commit/430ac60a6e7335de6dda8328b5dd8b47290606ec))
* **framework:** a structured log that never throws and hides what is sensitive ([5d01678](https://github.com/middag-io/middag-js-framework/commit/5d01678e9ad50cf1196f9d7f92c3e6138d92ca4e))
* **framework:** a structured log that never throws and hides what is sensitive ([d42cb96](https://github.com/middag-io/middag-js-framework/commit/d42cb965da095f761c679e9cc1aee5714b8db1b1))
* **framework:** configuration that fails closed, and a secret with a type of its own ([4d5c14b](https://github.com/middag-io/middag-js-framework/commit/4d5c14b28892720c744657514cad3ba3bebeb857))
* **framework:** configuration that fails closed, and a secret with a type of its own ([907cc32](https://github.com/middag-io/middag-js-framework/commit/907cc32bb81e1a3ceadf0462152011784e8d7206))
* **framework:** context, modules, events and health, with test doubles ([f8160e7](https://github.com/middag-io/middag-js-framework/commit/f8160e7b722fab5bb368f3320128e1e0e136778a))
* **framework:** context, modules, events and health, with test doubles ([16288c1](https://github.com/middag-io/middag-js-framework/commit/16288c118463f9e2235d3647f6258201128605e0))
* **framework:** errors with a cause and an outcome that is never invented ([fc2ae7a](https://github.com/middag-io/middag-js-framework/commit/fc2ae7a7e94ff634e6f1ce4b91dc8d858dbc57d9))
* **framework:** errors with a cause and an outcome that is never invented ([c9c592e](https://github.com/middag-io/middag-js-framework/commit/c9c592e3c413070e4651035d815b5b86c44c06ec))
* **release:** pack, check and publish both packages at one version ([7ae647e](https://github.com/middag-io/middag-js-framework/commit/7ae647e3e45a0ccec9d356ea0791c8c9cd4ac55b))
* **release:** pack, check and publish both packages at one version ([b0d09dd](https://github.com/middag-io/middag-js-framework/commit/b0d09dd0e52a54bd79a158af36b70fafe8b940d4))


### Bug Fixes

* **boundaries:** a list of workspaces that cannot be read is a finding ([3cc42f0](https://github.com/middag-io/middag-js-framework/commit/3cc42f03d95f9daf10e27d27d83e30ac4887c2b2))
* **boundaries:** refuse a workspace that the table of imports does not cover ([99ca22f](https://github.com/middag-io/middag-js-framework/commit/99ca22f530a4c6cd7fd65ca0260629393341bda4))
* **boundaries:** see the imports, the links and the workspaces it claims to see ([a89da30](https://github.com/middag-io/middag-js-framework/commit/a89da30547316574b9447a17fbb9ad62256eb7b0))
* **boundaries:** see the imports, the links and the workspaces it claims to see ([3d1ea35](https://github.com/middag-io/middag-js-framework/commit/3d1ea3599d7a8df089ae90c6af0195e17bf03751))
* **contracts:** a generic function is listed, not counted as checked ([398c6ed](https://github.com/middag-io/middag-js-framework/commit/398c6edb167a64fc5123079f44f799ef1de7b435))
* **contracts:** read the whole of each side, and never read nothing in silence ([64314c6](https://github.com/middag-io/middag-js-framework/commit/64314c6b750080a4a9b54556fb4ce930bf56f137))
* **framework:** freeze what a context and a module hold, not only their first level ([ab2e967](https://github.com/middag-io/middag-js-framework/commit/ab2e9678bc08979e52f9902a4372715a06dd1148))
* **framework:** keep the cause of an error out of a structured clone ([6b59315](https://github.com/middag-io/middag-js-framework/commit/6b59315cfff82d08994fa7fb6a7afece99952623))
* **framework:** keep the cause of an error out of a structured clone ([009787e](https://github.com/middag-io/middag-js-framework/commit/009787e96c9d5cc1457d8402fd9a5faa194e4c66))
* **framework:** one depth of frozen, in the four places that promise it ([514632e](https://github.com/middag-io/middag-js-framework/commit/514632e30b19db065d614eefcf683b7508524b3b))
* **framework:** tell who reports in which phase, refuse an emit while building, and copy an answer that cannot be written ([b9ad9fa](https://github.com/middag-io/middag-js-framework/commit/b9ad9fa6fd360e04ec8b9db1a5714fd1fce76f68))
* **packages:** read what the types of each package name, and give the script its tests ([c1a2873](https://github.com/middag-io/middag-js-framework/commit/c1a2873153754e951d2b13e1bc432169b30cb02f))
* **packages:** the packed check proves the dependency, instead of saying it ([7c8a64c](https://github.com/middag-io/middag-js-framework/commit/7c8a64ca789f489d53d8e45baa7aa669cf96d67e))
* **packages:** the packed check proves the dependency, instead of saying it ([168d459](https://github.com/middag-io/middag-js-framework/commit/168d459232a9b99912e817b3b4e56a663519b03a))
* **release:** ask a sibling workspace for `*`, so a version bump installs ([e212189](https://github.com/middag-io/middag-js-framework/commit/e212189779b6c358efce42f9b7449c1a245703e4))
* **release:** leave the files release-please writes out of the format check ([e321d82](https://github.com/middag-io/middag-js-framework/commit/e321d82db7ad12293b726deaac4f66d35ed7cde0))
