# Creating a Backend Module

Step-by-step guide for building a new TronRelic backend module with the standard directory structure, two-phase lifecycle, and dependency injection patterns.

## Why Follow This Guide

Modules are fail-fast infrastructure — deviations from the standard patterns cause initialization failures, race conditions, or untestable code. This guide codifies the patterns demonstrated by the pages module (`src/backend/modules/pages/`), which serves as the canonical reference implementation. See its [README.md](../../../src/backend/modules/pages/README.md) for complete architecture.

## Directory Structure

```bash
mkdir -p src/backend/modules/my-feature/{api,database,services,__tests__}
touch src/backend/modules/my-feature/{MyFeatureModule.ts,index.ts,README.md}
```

This creates the standard layout:

```
modules/my-feature/
├── api/              # Controllers and route factories
├── database/         # MongoDB schemas and document interfaces
├── services/         # Business logic layer
├── __tests__/        # Unit and integration tests
├── MyFeatureModule.ts # IModule implementation
├── index.ts          # Public API exports
└── README.md         # Module-specific documentation
```

## Implementation Walkthrough

### 1. Define Dependencies and Implement the Module Class

Define a typed dependencies interface specifying exactly what your module needs, then implement `IModule`. The module class is the central file — it stores dependencies in `init()` and activates in `run()`.

```typescript
import type { Express } from 'express';
import type { IDatabaseService, ICacheService, IModule, IModuleMetadata } from '@/types';
import { logger } from '../../lib/logger.js';
import { MyService } from './services/my.service.js';
import { MyController } from './api/my.controller.js';
import { createMyRouter } from './api/my.routes.js';

/**
 * What the bootstrap passes to `init()`. Every member is an interface, so a
 * test can pass mocks instead.
 */
export interface IMyFeatureDependencies {
    database: IDatabaseService;
    cacheService: ICacheService;
    app: Express;
}

/**
 * Serves the my-feature API. Nothing is mounted until `run()`, so no route
 * answers before every module has finished `init()`.
 */
export class MyFeatureModule implements IModule<IMyFeatureDependencies> {
    readonly metadata: IModuleMetadata = {
        id: 'my-feature',
        name: 'My Feature',
        version: '1.0.0',
        description: 'Brief description of module purpose'
    };

    private app!: Express;
    private controller!: MyController;
    private readonly logger = logger.child({ module: 'my-feature' });

    /**
     * Phase one: keeps the dependencies and builds the service and controller.
     *
     * @param deps - The collaborators the bootstrap built for this module
     */
    async init(deps: IMyFeatureDependencies): Promise<void> {
        this.app = deps.app;
        const service = new MyService(deps.database, deps.cacheService, this.logger);
        this.controller = new MyController(service);
    }

    /**
     * Phase two: mounts the module's own router. The module attaches itself to
     * the app, so the bootstrap never has to know its routes.
     */
    async run(): Promise<void> {
        this.app.use('/api/my-feature', createMyRouter(this.controller));
    }
}
```

Key rules: `init()` creates services but does NOT mount routes. `run()` mounts routes and completes integration. Errors thrown from either method stop the application from starting, which is the intended behaviour. Check that each required dependency was provided, throw an error that names what is missing, and never catch an initialization error and carry on. Create the logger with `logger.child({ module: '<id>' })`, because that is the name the module's Logs tab filters on.

### 2. Create Public API Exports

Export only what external consumers need from `index.ts`:

```typescript
export { MyFeatureModule } from './MyFeatureModule.js';
export type { IMyFeatureDependencies } from './MyFeatureModule.js';
export { MyService } from './services/my.service.js';
```

### 3. Implement Services, Controllers, and Database Schemas

Create services that handle business logic, controllers that handle HTTP request/response, and database interfaces that define your MongoDB document shapes. Collection names must follow the `module_{module-id}_{collection}` convention (see [system-database.md](../system-database.md#namespace-isolation) for details). Follow standard Express and MongoDB patterns — the pages module source files demonstrate all three:

- **Service:** `src/backend/modules/pages/services/page.service.ts`
- **Controller:** `src/backend/modules/pages/api/pages.controller.ts`
- **Schema:** `src/backend/modules/pages/database/IPageDocument.ts`

If your service implements an `IXxxService` interface, it must be a singleton. For the `setDependencies(...)` and `getInstance()` pattern that singletons follow, see [modules-architecture.md](./modules-architecture.md#service-types-and-singleton-usage).

If the module owns content the platform stores and publishes, it must be managed content: implement `IManagedContentType` and route every operation through `IContentService`. The pages module's `services/page-content-type.ts` is the reference. See [modules.md](./modules.md#owning-content).

### 4. Register in Bootstrap

Add the module to `src/backend/index.ts` in four places: the `modules` member of the `BootstrapContext` interface, the construct and `init()` calls in `bootstrapInit()`, the `modules` object that function returns, and the `run()` calls in `bootstrapRun()`. Initialize it after `MenuModule.init()` and after every module whose service it receives. Run it before `modules.scheduler.run()`, so any job it registers exists before the scheduler starts.

```typescript
import { MyFeatureModule } from './modules/my-feature/index.js';

// In bootstrapInit(), then add `myFeature: myFeatureModule` to the returned modules:
const myFeatureModule = new MyFeatureModule();
await myFeatureModule.init({ database: coreDatabase, cacheService, app });

// In bootstrapRun(), before modules.scheduler.run():
await modules.myFeature.run();
```

For the rules that decide where in each function a module belongs, see [modules-architecture.md](./modules-architecture.md#bootstrap-sequence).

### 5. Write Tests

Every module needs tests covering six things: the metadata, `init()` mounting no routes, `run()` mounting them, `run()` before `init()` throwing, the module using the dependencies it was passed, and an error from either phase reaching the caller. Use the pages module test suite as a template: `src/backend/modules/pages/__tests__/pages.module.test.ts`. For `createMockDatabaseService()` and the other shared mocks, see [system-testing.md](../system-testing.md).

### 6. Document the Module

Create `README.md` in the module directory. Lead with the surfaces a reader looks up, such as the module id, the service names it publishes, its admin page, and its routes, and then give the contract as tables. The [Identity README](../../../src/backend/modules/identity/README.md) is a good model. For the full rules on module READMEs, see [documentation.md](../../documentation.md#exception-module-and-plugin-readmes). Put a JSDoc block on every class, method, and interface, and write it to explain why the code exists.

## Pre-Implementation Decision Points

Before writing code, settle the questions that determine whether the rest of the work is correct:

- [ ] Feature is essential infrastructure (otherwise build a plugin instead).
- [ ] Dependencies are typed as interfaces, not concrete classes.
- [ ] Any `IXxxService` you create is a singleton (consumed by others, not customized per-call-site).
- [ ] Frontend code (if any) belongs in `src/frontend/modules/<name>/`, not `components/ui/`.

The mechanical steps (directory creation, `init`/`run` split, route mounting, tests, README) are the body of this guide above.

## Further Reading

- [modules.md](./modules.md) - Module system overview and decision matrix
- [modules-architecture.md](./modules-architecture.md) - IModule interface, bootstrap sequence, dependency injection
- [Pages Module README](../../../src/backend/modules/pages/README.md) - Pages module (canonical reference implementation)
- [system-testing.md](../system-testing.md) - Testing framework with Vitest and Mongoose mocking
- [frontend-architecture.md](../../frontend/frontend-architecture.md) - Frontend module structure and import patterns
- [documentation.md](../../documentation.md) - Documentation standards and writing conventions
