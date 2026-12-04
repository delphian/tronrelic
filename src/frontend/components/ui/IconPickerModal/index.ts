/**
 * Icon Picker Modal Component
 *
 * Provides a searchable grid interface for selecting Lucide React icons.
 * Displays icon previews with names, supports filtering by name, and
 * handles selection with visual feedback for the currently selected icon.
 *
 * Only `LazyIconPickerModal` is exported. `IconPickerModal` imports the whole
 * `lucide-react` namespace, and re-exporting it from this file made webpack
 * keep that module in every bundle that imported anything from here,
 * including the plugin context loaded on every page. The lazy wrapper's
 * dynamic import then resolved to code that was already loaded, so the full
 * icon library (over 500 KB) ran on every page load. Keep the full component
 * out of this file so the icon library loads only when the modal opens.
 */

export type { IconPickerModalProps } from './IconPickerModal';
export { LazyIconPickerModal } from './LazyIconPickerModal';
