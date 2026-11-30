import { Router } from 'express';
import type { PagesController } from './pages.controller.js';
import type { PageStructureController } from './page-structure.controller.js';

/**
 * Create the Pages admin router. Mounted at `/api/admin/pages` with
 * `requireAdmin` middleware. Static routes (`/preview`, `/settings`,
 * `/structure`) come before `/:id` so the dynamic page-id parameter does not
 * capture them. `:id` is the page's core content id.
 *
 * A page's translations are managed through the core content translation
 * routes at `/api/admin/content/core:page/:id/translations`, which serve every
 * translatable content type.
 *
 * @param controller - The pages controller the page routes bind to.
 * @param structure - The page structure controller the Structure tab's routes bind to.
 * @returns The admin router.
 */
export function createPagesRouter(controller: PagesController, structure: PageStructureController): Router {
    const router = Router();

    router.get('/', controller.listPages.bind(controller));
    router.post('/', controller.createPage.bind(controller));

    router.post('/preview', controller.previewMarkdown.bind(controller));
    router.get('/settings', controller.getSettings.bind(controller));
    router.patch('/settings', controller.updateSettings.bind(controller));

    router.get('/structure', structure.listRoots.bind(structure));
    router.post('/structure/roots', structure.createRoot.bind(structure));
    router.patch('/structure/roots/:rootId', structure.updateRoot.bind(structure));
    router.delete('/structure/roots/:rootId', structure.deleteRoot.bind(structure));
    router.put('/structure/roots/:rootId/pages', structure.setRootPages.bind(structure));

    router.get('/:id', controller.getPage.bind(controller));
    router.patch('/:id', controller.updatePage.bind(controller));
    router.delete('/:id', controller.deletePage.bind(controller));
    router.post('/:id/restore', controller.restorePage.bind(controller));

    return router;
}
