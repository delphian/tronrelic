/**
 * @fileoverview Core (non-plugin) widget components, each loaded on demand.
 *
 * `widgets.generated.ts` is rewritten by the plugin registry generator
 * and only ever holds plugin widgets, so core-owned widget types need a
 * stable, hand-written home that the generator never clobbers. This module
 * is that home: it maps each core widget type id to its React component,
 * keyed by the exact `typeId` the backend registers (the resolver sets
 * `IWidgetData.id` to the placement's `typeId`, which is what the renderer
 * looks up).
 *
 * Each entry is a `next/dynamic` component around an `import()`, so webpack
 * puts every widget in its own chunk and a page loads only the widgets it
 * shows. The site layout reaches this file on every page, so a static import
 * here would put every widget's code into every page's first scripts.
 * `next/dynamic` rather than `React.lazy` is required: only `next/dynamic`
 * makes the server send the `<link>` for a lazily loaded chunk's stylesheet,
 * so a widget with its own CSS module paints styled from the first byte.
 * Its compiler transform finds the chunk from the literal `import()` inside
 * the `dynamic()` call, so each entry must keep that shape rather than go
 * through a shared helper.
 *
 * `WidgetWithContext` consults this map before the generated plugin map, so a
 * core type resolves without depending on the generated file.
 *
 * @module frontend/components/widgets/widgets.core
 */

import dynamic from 'next/dynamic';
import {
    ADDRESS_CONVERTER_WIDGET_TYPE_ID,
    ADDRESS_GENERATOR_WIDGET_TYPE_ID,
    ADDRESS_ORIGINS_WIDGET_TYPE_ID,
    APPROVAL_CHECKER_WIDGET_TYPE_ID,
    COUNTERPARTY_CHECK_WIDGET_TYPE_ID,
    ENERGY_ESTIMATOR_WIDGET_TYPE_ID,
    FEES_PAID_WIDGET_TYPE_ID,
    SIGNATURE_VERIFIER_WIDGET_TYPE_ID,
    STAKE_CALCULATOR_WIDGET_TYPE_ID,
    STAKING_REWARDS_WIDGET_TYPE_ID,
    TIMESTAMP_CONVERTER_WIDGET_TYPE_ID,
    type WidgetComponent
} from '@/types';
import { handleWidgetLoadFailure } from './handleWidgetLoadFailure';

/**
 * Core widget components keyed by backend widget-type id. Mirrors the
 * `CORE_WIDGET_TYPE_DESCRIPTORS` registered in
 * `backend/modules/widgets/widget-types/core-widget-types.ts` — every id
 * registered there must have a matching entry here. Types a core module
 * registers for itself, such as the tools module's stake calculator, belong
 * here too, because the generated file only ever holds plugin widgets.
 *
 * Tool widgets are imported by path rather than through the tools barrel,
 * which would pull every tool's components and styles into each chunk.
 */
export const coreWidgetComponents: Record<string, WidgetComponent> = {
    'core:raw-html': dynamic(() =>
        import('./RawHtmlWidget').then((mod) => mod.RawHtmlWidget)
            .catch(handleWidgetLoadFailure('core:raw-html'))),
    'core:world-clocks': dynamic(() =>
        import('./WorldClocksWidget').then((mod) => mod.WorldClocksWidget)
            .catch(handleWidgetLoadFailure('core:world-clocks'))),
    'core:block-ticker': dynamic(() =>
        import('./BlockTickerWidget').then((mod) => mod.BlockTickerWidget)
            .catch(handleWidgetLoadFailure('core:block-ticker'))),
    'core:network-activity': dynamic(() =>
        import('./NetworkActivityWidget').then((mod) => mod.NetworkActivityWidget)
            .catch(handleWidgetLoadFailure('core:network-activity'))),
    'core:auth-button': dynamic(() =>
        import('./AuthButtonWidget').then((mod) => mod.AuthButtonWidget)
            .catch(handleWidgetLoadFailure('core:auth-button'))),
    'core:site-logo': dynamic(() =>
        import('./SiteLogoWidget').then((mod) => mod.SiteLogoWidget)
            .catch(handleWidgetLoadFailure('core:site-logo'))),
    // The menu widget; the id predates its namespace setting and is kept so
    // existing placements keep rendering.
    'core:main-menu': dynamic(() =>
        import('./MenuWidget').then((mod) => mod.MenuWidget)
            .catch(handleWidgetLoadFailure('core:main-menu'))),
    'core:language-switcher': dynamic(() =>
        import('./LanguageSwitcherWidget').then((mod) => mod.LanguageSwitcherWidget)
            .catch(handleWidgetLoadFailure('core:language-switcher'))),
    'core:tab-bar': dynamic(() =>
        import('./TabBarWidget').then((mod) => mod.TabBarWidget)
            .catch(handleWidgetLoadFailure('core:tab-bar'))),
    [STAKE_CALCULATOR_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/StakeCalculator/StakeCalculatorWidget').then((mod) => mod.StakeCalculatorWidget)
            .catch(handleWidgetLoadFailure(STAKE_CALCULATOR_WIDGET_TYPE_ID))),
    [STAKING_REWARDS_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/StakingRewards/StakingRewardsWidget').then((mod) => mod.StakingRewardsWidget)
            .catch(handleWidgetLoadFailure(STAKING_REWARDS_WIDGET_TYPE_ID))),
    [ENERGY_ESTIMATOR_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/EnergyEstimator/EnergyEstimatorWidget').then((mod) => mod.EnergyEstimatorWidget)
            .catch(handleWidgetLoadFailure(ENERGY_ESTIMATOR_WIDGET_TYPE_ID))),
    [TIMESTAMP_CONVERTER_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/TimestampConverter/TimestampConverterWidget').then((mod) => mod.TimestampConverterWidget)
            .catch(handleWidgetLoadFailure(TIMESTAMP_CONVERTER_WIDGET_TYPE_ID))),
    [ADDRESS_CONVERTER_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/AddressConverter/AddressConverterWidget').then((mod) => mod.AddressConverterWidget)
            .catch(handleWidgetLoadFailure(ADDRESS_CONVERTER_WIDGET_TYPE_ID))),
    [ADDRESS_GENERATOR_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/AddressGenerator/AddressGeneratorWidget').then((mod) => mod.AddressGeneratorWidget)
            .catch(handleWidgetLoadFailure(ADDRESS_GENERATOR_WIDGET_TYPE_ID))),
    [SIGNATURE_VERIFIER_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/SignatureVerifier/SignatureVerifierWidget').then((mod) => mod.SignatureVerifierWidget)
            .catch(handleWidgetLoadFailure(SIGNATURE_VERIFIER_WIDGET_TYPE_ID))),
    [APPROVAL_CHECKER_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/ApprovalChecker/ApprovalCheckerWidget').then((mod) => mod.ApprovalCheckerWidget)
            .catch(handleWidgetLoadFailure(APPROVAL_CHECKER_WIDGET_TYPE_ID))),
    [ADDRESS_ORIGINS_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/AddressOrigins/AddressOriginsWidget').then((mod) => mod.AddressOriginsWidget)
            .catch(handleWidgetLoadFailure(ADDRESS_ORIGINS_WIDGET_TYPE_ID))),
    [COUNTERPARTY_CHECK_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/CounterpartyCheck/CounterpartyCheckWidget').then((mod) => mod.CounterpartyCheckWidget)
            .catch(handleWidgetLoadFailure(COUNTERPARTY_CHECK_WIDGET_TYPE_ID))),
    [FEES_PAID_WIDGET_TYPE_ID]: dynamic(() =>
        import('../../modules/tools/components/FeesPaid/FeesPaidWidget').then((mod) => mod.FeesPaidWidget)
            .catch(handleWidgetLoadFailure(FEES_PAID_WIDGET_TYPE_ID)))
};
