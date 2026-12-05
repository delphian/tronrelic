/**
 * The page declarations a plugin exports from `src/frontend/pages.ts`.
 *
 * Core's server-side plugin page registry imports this export, not the
 * plugin's `frontend.ts`, so the frontend server learns every page's path,
 * search-engine fields, and fetchers without importing a single page
 * component. See `IPluginPageDeclaration` for why that separation matters.
 *
 * A plugin annotates its export with this type through an `import type`, so
 * `pages.ts` takes no runtime dependency on the types package.
 */
import type { IPluginManifest } from './IPluginManifest.js';
import type { IPluginPageDeclaration } from './IPluginPageDeclaration.js';

/**
 * Every routable page one plugin declares, without components.
 *
 * The shape mirrors the page fields of `IPlugin` so a plugin's `frontend.ts`
 * can attach a component to each declaration and pass the result to
 * `definePlugin`.
 */
export interface IPluginPages {
    /**
     * The plugin's shared manifest. The registry reads the plugin id from it
     * to scope each page's translation keys and to drop the pages of a plugin
     * that is currently disabled.
     */
    manifest: IPluginManifest;

    /** Public pages, matched against the request path by the catch-all route. */
    pages?: IPluginPageDeclaration[];

    /** Admin pages registered under /system/plugins/{plugin-id}/** */
    adminPages?: IPluginPageDeclaration[];
}
