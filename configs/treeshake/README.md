# Tree-Shake Lists

A tree-shake list tells the build which parts of a library to bundle. It exists for libraries the code looks up by a name chosen at runtime, such as the flag an administrator picks for a language on `/system/localization`. Code like that has to import the whole library, so the bundler cannot drop anything from it, and every visitor downloads all of it. A list names the parts this deployment uses, and `scripts/generate-treeshake-registries.mjs` writes registry modules that import only those.

## Quick Reference

| Item | Value |
|------|-------|
| Lists | `configs/treeshake/<library>.json`, one per library, named after its npm package |
| Format | `{ "include": "*" }` or `{ "include": ["ES", "BR"] }`, checked by `treeshake.schema.json` |
| Generator | `npm run generate:treeshake` (`scripts/generate-treeshake-registries.mjs`) |
| Check another folder | `node scripts/generate-treeshake-registries.mjs --check <dir>`, which writes nothing. Where a library is not installed, as in a fresh clone, it checks only each list's shape and says so |
| Committed here | `treeshake.schema.json` and `*.example.json` samples; every other `*.json` here is gitignored |
| Production lists | `configs/treeshake/` in the ops repository, copied here by its CI before the image build |

## How It Works

The generator runs before every type check, test run, build, and development start, and in the Docker image build beside the plugin registry generators. It reads each list, checks every name against what the installed library really exports, and writes the registries. When a library has no list, or its list says `"*"`, the registries import the whole library, which is why core's own CI and anyone building the public repository need no configuration.

A problem in any list stops the generator before it writes anything: a name the library does not export, a key other than `include` and `$schema`, or a file for a library the generator has no adapter for. That makes a typo such as `"UK"` fail the build instead of silently leaving a flag out. Names are case-sensitive, and the error suggests the right case when that is the only difference.

The generated files end in `.generated.ts`, which `.gitignore` already excludes, and sit beside the code that reads them.

## Libraries

| Library | Names | Registries written | Always included |
|---------|-------|--------------------|-----------------|
| `country-flag-icons` | Country codes such as `ES`, or subdivision codes such as `GB-WLS`, exactly as administrators type them | `src/frontend/components/ui/CountryFlag/countryFlagSvgs.generated.ts` (each flag's SVG markup) and `src/backend/lib/supportedCountryFlags.generated.ts` (the codes) | `GB`, which the language switcher shows for English |

For `country-flag-icons`, the backend receives the same codes as the frontend. The localization module refuses a language flag outside them, and the admin form names the flags available, so an administrator cannot save a flag the build left out. A world clocks widget zone whose country is not listed shows no flag. When a deployment adds a language or a clock, add its flag to the list in the same change.

## Adding a Library

Add an adapter to `ADAPTERS` in `scripts/generate-treeshake-registries.mjs`. An adapter names the library, lists every name it exports, names any the core code needs whatever the list says, and renders the registry files from a list of names or from `null`, which means everything. Then point the code that uses the library at the generated registry instead of importing the library directly. A registry built from a list should import each name from its own file where the library provides one, so the bundle holds exactly those names without relying on the minifier. Add an `*.example.json` here, a row to the table above, and tests in `scripts/__tests__/generate-treeshake-registries.test.mjs`.
