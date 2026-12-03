# Sanctions Module

Decides whether a request comes from a country or region under US sanctions, using the location headers Cloudflare adds to every request. It owns the main switch, the lists of sanctioned countries and regions, and the one rule that applies them. Managed at `/system/sanctions`.

The US Treasury's Office of Foreign Assets Control (OFAC) penalizes US businesses that provide services to people in comprehensively sanctioned places, and its enforcement cases against BitPay and Kraken rested on the companies holding IP-address location data that showed such customers and not acting on it. This module gives every component one answer to "is this visitor in a sanctioned place?" without storing anything about the visitor. It does not block anything itself: a component that offers a service, such as a referral link, asks the `'sanctions'` service and decides what to withhold. With the main switch off, the module restricts nothing, which is how it ships. "Restrict unknown locations" also ships off, because a request with no country is far more often Tor, a crawler, or a request that bypassed Cloudflare than a visitor in a sanctioned place.

## Quick Reference

| | |
|---|---|
| Module id | `sanctions` |
| Module class | `src/backend/modules/sanctions/SanctionsModule.ts` |
| Admin page | `/system/sanctions` (menu item `Sanctions`, order 44), tabs Settings, Database, Logs (Submenu Pattern, namespace `sanctions`) |
| Service registry | Publishes `'sanctions'` (`ISanctionsService` from `@/types`, constant `SANCTIONS_SERVICE_NAME`) in `run()` |
| Admin API (`requireAdmin`, rate limited) | `GET`/`PATCH /api/admin/system/sanctions/settings`, `GET /api/admin/system/sanctions/check` |
| Public API | None |
| Storage | `module_sanctions_settings` (one document keyed `settings`) |
| Shared rules | `@/types` `sanctions/`: `resolveSanctionsState`, `DEFAULT_SANCTIONED_COUNTRIES`, `DEFAULT_SANCTIONED_REGIONS`; `@/types` `geo/`: `normalizeCountryCode`, `normalizeRegionCode`, `REGION_HEADER`, `REGION_CODE_PATTERN` |
| Frontend module | `src/frontend/modules/sanctions/` (admin Settings tab, API client) |
| Log service | `tronrelic:sanctions` |
| Request monitor | Middleware in front of the `/api` router, mounted by bootstrap; logs list matches as warnings, de-duplicated in Redis under `sanctions:monitor:*` |
| Scheduler jobs | None |

## The Rule

`resolveSanctionsState(config, country, region)` in `@/types` is the only place the decision is made. The service and the admin page's location tester both call it, so they cannot disagree about one request. It reads only its arguments and stores nothing.

| Situation | `restricted` | `reason` |
|---|---|---|
| Main switch off | false | null |
| No usable country (header missing, `XX`, or `T1` for Tor), "Restrict unknown locations" on | true | `unknown-location` |
| No usable country, "Restrict unknown locations" off | false | null |
| Country on the country list | true | `country` |
| Region on the region list | true | `region` |
| Anything else | false | null |

A missing region never restricts a request on its own. Without the Cloudflare Transform Rule described below the region list matches nothing, and the "This request" panel on the Settings tab shows that the header did not arrive.

The answer also carries the normalized `country` and `region` and the `matched` code, so a caller can log or count why it withheld something.

## Location Headers

| Header | Set by | Value |
|---|---|---|
| `cf-ipcountry` | Cloudflare, on every proxied request | Two-letter country code, or `XX` (unknown) or `T1` (Tor) |
| `x-client-region` | A zone Transform Rule you create (see below) | `ip.src.region_code`, the bare ISO 3166-2 subdivision code, such as `43` or `TX` |

`normalizeRegionCode(country, region)` prefixes a bare region with the country, giving `UA-43`, and accepts a value that already has a prefix only when it matches the country. The lists store full codes. The header name must not start with `cf-` or `x-cf-`, because Cloudflare reserves those prefixes for its own headers.

The Next.js middleware forwards `x-client-region` to the backend bootstrap call alongside `cf-ipcountry`, and the traffic module records it in the `cf_region` column. See the [Traffic README](../traffic/README.md).

### Cloudflare Setup

Create the rule after migration `026_traffic_events_region_column` has run, so traffic rows carrying a region can be stored.

1. In the Cloudflare dashboard for the zone, open **Rules → Overview**.
2. Select **Create rule → Request Header Transform Rule**.
3. Enter a **Rule name**, such as `Client region header`.
4. Under **When incoming requests match**, choose the option that applies the rule to all incoming requests.
5. Under **Modify request header**, choose **Set dynamic**, set **Header name** to `x-client-region`, and set **Value** to `ip.src.region_code`.
6. Select **Deploy**.

Then open `/system/sanctions` and confirm the Region row of "This request" shows your region.

The "Add visitor location headers" managed transform would also send the region, but it sends city, postal code, latitude, and longitude too, which the platform has no use for and should not receive.

## Default Lists

| List | Codes | Why |
|---|---|---|
| Countries | `CU`, `IR`, `KP` | The countries under comprehensive OFAC programs. Syria is not listed, because OFAC ended the Syria sanctions program on 1 July 2025 (Executive Order 14312); add it from the admin page if the deployment's own legal advice says to. |
| Regions | `UA-09`, `UA-14`, `UA-40`, `UA-43` | Luhansk, Donetsk, Sevastopol, and Crimea, the occupied regions of Ukraine under comprehensive sanctions. |

The lists are settings, not code, because sanctions programs change by executive order. "Restore default lists" on the Settings tab puts these back in the form.

A geolocation database may place Crimea or Sevastopol under `RU` rather than `UA`. Such a visitor then matches neither list. Add the matching `RU-` codes if the "This request" panel or the traffic module's `cf_region` column shows it happening.

## Request Logging

The request monitor logs a warning when a backend request comes from a listed country or region, so an operator can see that sanctioned visitors are arriving and where. It sees every request under `/api`. That covers browser API calls and the page-view beacon each page load sends, so it covers page loads too.

Bootstrap mounts its middleware, `SanctionsModule.requestMonitor()`, in front of the `/api` router before the module initializes. A middleware added in `run()` would sit behind that router and never see its requests. The middleware passes every request on at once and does nothing until `run()`. It starts the check without waiting for it, so it never delays or breaks a request.

| Rule | Why |
|---|---|
| Only `country` and `region` matches are logged, never `unknown-location` | Every server-to-server call from the frontend arrives without location headers, so unknown locations would be logged constantly |
| Nothing is logged while the main switch is off | The match comes from the same `resolveRequest` every component uses |
| One warning per source and matched code per quiet window (default 60 minutes) | One page load sends many API requests |
| At most a set number of warnings per clock hour (default 50), then one line saying the rest are suppressed | Many addresses at once cannot fill the log |
| The source is a salted hash of the visitor's network range (/24 for IPv4, /64 for IPv6), never the address | The salt is `TRAFFIC_IP_HASH_SALT`, falling back to `SESSION_SECRET`, and the range rule is the MCP module's `networkOf` |

Each warning carries the reason, matched code, country, region, source, HTTP method, API path, the page path from `referer`, and the account id when signed in. Query strings are dropped. The switch, window, and ceiling are on the Settings tab, with ranges in `SANCTIONS_LOG_LIMITS` from `@/types`. When Redis fails, de-duplication continues in memory and the outage is logged once an hour.

Logging that a sanctioned visitor arrived is only useful together with a component that withholds something from them. A record of known sanctioned visitors with no action taken was part of the evidence in the BitPay and Kraken cases.

## Admin REST

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/admin/system/sanctions/settings` | — | `{ settings: ISanctionsSettings }` |
| PATCH | `/api/admin/system/sanctions/settings` | `{ enabled?, restrictUnknownLocation?, countries?, regions?, logRestrictedRequests?, logWindowMinutes?, logMaxPerHour? }` | `{ settings }`; 400 for a non-boolean switch, a malformed code, a list over 300 codes, or a logging number that is not a whole number in its range |
| GET | `/api/admin/system/sanctions/check` | — | `{ state: ISanctionsState }` for the admin's own request |

Lists are upper-cased, de-duplicated, and sorted before they are stored. Country codes must be two letters and not `XX` or `T1`; region codes must match `REGION_CODE_PATTERN`. Every save is logged as a warning naming the actor and the codes added to and removed from each list.

## Consuming the Service

Look the service up by name when handling a request, so the caller does not depend on this module's classes:

```typescript
const sanctions = serviceRegistry.get<ISanctionsService>('sanctions');
const state = sanctions ? await sanctions.resolveRequest(req) : null;
if (state?.restricted) {
    // Withhold the service this component offers.
}
```

The settings are cached in memory and cleared on every save, so a change applies to the next request.

The location headers reach every backend path that renders for a visitor. A browser request arrives with them through nginx. A plugin page's server data fetcher gets them through `ctx.fetchBackend`, and a widget type registered with `perVisitor: true` receives them as its fourth argument, which can be passed straight to `resolveRequest`. See the [Widgets README](../widgets/README.md#per-visitor-types). An ordinary widget fetcher and an embedded widget receive no visitor, because their results are shared, so they cannot use this service.

## Source Map

| Path | Responsibility |
|---|---|
| `SanctionsModule.ts` | Two-phase lifecycle; publishes `'sanctions'`, switches the request monitor on, mounts the admin router, registers the menu entry and tabs; `requestMonitor()` is the middleware bootstrap mounts |
| `services/sanctions.service.ts` | `SanctionsService` singleton (`ISanctionsService`): settings storage and validation, the cached settings, `resolveLocation`, `resolveRequest`, `getLogSettings` |
| `services/sanctions-request-monitor.ts` | `SanctionsRequestMonitor`: decides whether one request is logged, and hashes its source |
| `services/sanctions-monitor-store.ts` | `SanctionsMonitorStore`: Redis markers and the hourly counter, with an in-memory fallback |
| `services/sanctions-errors.ts` | `SanctionsValidationError`, which the controller maps to 400 |
| `api/sanctions-admin.controller.ts`, `api/sanctions.routes.ts` | Admin handlers and router |
| `database/` | Collection names, document shape, and index |
| `__tests__/` | Module lifecycle, settings service, and the shared rules in `@/types` |

## Related

- [Traffic README](../traffic/README.md) — records the `cf_region` column from the same header
- [Consent README](../consent/README.md) — the other module that decides per request from `cf-ipcountry`
- [modules.md](../../../../docs/system/modules/modules.md) — the module lifecycle
