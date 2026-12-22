# @middag-io/framework

The base of the MIDDAG Framework for TypeScript: errors, configuration, log, modules and
events. The domain of an application imports this package and nothing else of ours.

## It does not

- Know a provider, a web framework, a database or a runtime.
- Offer a container, a decorator or discovery: a dependency is a parameter.

Apache-2.0. Today the package only exports `VERSION`; the parts arrive one issue at a time,
from middag-io/middag-js-framework#3.
