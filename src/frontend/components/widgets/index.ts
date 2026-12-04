/**
 * Widget components for plugin UI injection.
 *
 * Provides components and utilities for rendering plugin widgets in designated
 * zones throughout the application. Widgets allow plugins to extend existing
 * pages without modifying core page code.
 *
 * Widget components are loaded on demand through `next/dynamic` from the core
 * (widgets.core.ts) and generated plugin (widgets.generated.ts) registries, so
 * a page loads only the widgets it shows. They still render fully on the
 * server, with their stylesheets linked. After hydration, widget components
 * can subscribe to WebSocket for live data updates.
 *
 * The two registries are deliberately not exported here. Server components
 * import this barrel, and re-exporting the registries would pull every
 * widget's `import()` into the server component graph. Only
 * `WidgetWithContext`, a client component, reads them.
 */

export { WidgetZone } from './WidgetZone';
export { WidgetRenderer } from './WidgetRenderer';
export { EmbeddedWidgetContent } from './EmbeddedWidgetContent';
export type { IEmbeddedWidgetContentProps } from './EmbeddedWidgetContent';
export { MobileTabBarZone } from './MobileTabBarZone';
export { CorePageZones } from './CorePageZones';
export { fetchWidgetsForRoute } from './fetchWidgetsForRoute';
export { collectMenuNamespaces } from './collectMenuNamespaces';
export { collectWidgetIconNames } from './collectWidgetIconNames';
export type { IWidgetBundle } from './fetchWidgetsForRoute';
export type { WidgetData } from './types';
