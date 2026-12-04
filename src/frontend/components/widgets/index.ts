/**
 * Widget components for plugin UI injection.
 *
 * Provides components and utilities for rendering plugin widgets in designated
 * zones throughout the application. Widgets allow plugins to extend existing
 * pages without modifying core page code.
 *
 * Widget components are statically imported at build time via the generated
 * registry (widgets.generated.ts), enabling full SSR rendering. After hydration,
 * widget components can subscribe to WebSocket for live data updates.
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
export { getWidgetComponent } from './getWidgetComponent';
export { widgetComponentRegistry } from './widgets.generated';
export { coreWidgetComponents } from './widgets.core';
export type { WidgetData } from './types';
