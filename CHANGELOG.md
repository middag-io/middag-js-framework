# Changelog

## 0.1.0 (2026-12-22)


### Features

* **contracts:** a break of the public types does not pass unnoticed ([c9a5ddb](https://github.com/middag-io/middag-js-framework/commit/c9a5ddba2cafc1b65bf56f3bf2293f09af03f549))
* **contracts:** reach the types the comparison was only naming ([8799eec](https://github.com/middag-io/middag-js-framework/commit/8799eec8ad829b613bcc8d175c11b915c47a38d6))
* **example:** a service of notes that answers the same in Workers and in Node.js ([9020bec](https://github.com/middag-io/middag-js-framework/commit/9020becd631b6b2560f45a9bc36a59feb480171d))
* **framework-hono:** the HTTP adapter, with closed routes, one envelope and a request id ([0814426](https://github.com/middag-io/middag-js-framework/commit/0814426b4222749b5b94d99f6e7845697aec68e7))
* **framework:** a structured log that never throws and hides what is sensitive ([3e89f25](https://github.com/middag-io/middag-js-framework/commit/3e89f25348a6368e521875732e3f17ac4ae2ee9d))
* **framework:** configuration that fails closed, and a secret with a type of its own ([1c40659](https://github.com/middag-io/middag-js-framework/commit/1c40659c9f0013f59c5ff1e8791bc24a5d2fda47))
* **framework:** context, modules, events and health, with test doubles ([352b1a6](https://github.com/middag-io/middag-js-framework/commit/352b1a6c1bca89f7b85cc04ddb6de20e2a4687e0))
* **framework:** errors with a cause and an outcome that is never invented ([43472f7](https://github.com/middag-io/middag-js-framework/commit/43472f7b1de6c5ff03ae2f216b42bbbb0de07293))
* **release:** pack, check and publish both packages at one version ([943a7cc](https://github.com/middag-io/middag-js-framework/commit/943a7ccf212f10db7cbcd9d454e2c171f1db875d))


### Bug Fixes

* **boundaries:** a list of workspaces that cannot be read is a finding ([fcefcec](https://github.com/middag-io/middag-js-framework/commit/fcefcec7820e9638713466d858ba00db3e5412fd))
* **boundaries:** refuse a workspace that the table of imports does not cover ([8551a98](https://github.com/middag-io/middag-js-framework/commit/8551a986765192ae972bb2f4c89e57aae8767109))
* **boundaries:** see the imports, the links and the workspaces it claims to see ([4cd38d0](https://github.com/middag-io/middag-js-framework/commit/4cd38d0a42b70bbbb047232faf3555e032fcf34a))
* **contracts:** a generic function is listed, not counted as checked ([cb7fe76](https://github.com/middag-io/middag-js-framework/commit/cb7fe76fb459ccbd178d97d810c942591dea3546))
* **contracts:** read the whole of each side, and never read nothing in silence ([1e3d6df](https://github.com/middag-io/middag-js-framework/commit/1e3d6dfbcb5b30d1f9bdddfa74489bbf393f4224))
* **framework:** freeze what a context and a module hold, not only their first level ([c680fee](https://github.com/middag-io/middag-js-framework/commit/c680fee0ba38cdb5e4043c507ed22c5fea2e4447))
* **framework:** keep the cause of an error out of a structured clone ([64fe1a7](https://github.com/middag-io/middag-js-framework/commit/64fe1a765f36abc2aab4a5aebe5be55751a1f6ee))
* **framework:** one depth of frozen, in the four places that promise it ([5233e50](https://github.com/middag-io/middag-js-framework/commit/5233e50e3bf75b2ec54b0bd4eb2154ae6c8a6a7f))
* **framework:** tell who reports in which phase, refuse an emit while building, and copy an answer that cannot be written ([4ce9032](https://github.com/middag-io/middag-js-framework/commit/4ce9032dbd36a4e7414fd486b34a4bbd281c7cbf))
* **packages:** read what the types of each package name, and give the script its tests ([9bbeb7e](https://github.com/middag-io/middag-js-framework/commit/9bbeb7e554a52fcca0ab06858f640aa5be9564d2))
* **packages:** the packed check proves the dependency, instead of saying it ([7c90dc9](https://github.com/middag-io/middag-js-framework/commit/7c90dc975832581705055245c67aba9bf67a09fa))
* **release:** ask a sibling workspace for `*`, so a version bump installs ([b197e82](https://github.com/middag-io/middag-js-framework/commit/b197e82317c60c096cf3f8938ce2a4c7cbfa2ce0))
